import type { OnModuleDestroy } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { FamilyService } from './family.service.js';
import type { FamilyRole, FamilyRoomState } from './family.types.js';

/** Kênh riêng theo vai trò trong một phòng: máy mẹ nhận đủ, máy con nhận bản đã bỏ lời thoại. */
export const parentChannel = (roomId: string) => `${roomId}#parent`;
export const guardianChannel = (roomId: string) => `${roomId}#guardian`;

@WebSocketGateway({
  namespace: '/family',
  cors: {
    origin: '*',
    credentials: true,
  },
})
export class FamilyGateway implements OnGatewayDisconnect, OnModuleDestroy {
  @WebSocketServer()
  server!: Server;

  private readonly coolOffTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly familyService: FamilyService) {}

  onModuleDestroy() {
    for (const timer of this.coolOffTimers.values()) clearTimeout(timer);
    this.coolOffTimers.clear();
  }

  handleDisconnect(client: Socket) {
    const affected = this.familyService.unregisterSocket(client.id);
    for (const room of affected) {
      this.emitRoomState(room);
    }
  }

  @SubscribeMessage('join_room')
  async handleJoinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: { roomId: string; role: FamilyRole; memberName?: string },
  ) {
    const roomId = (payload.roomId || 'FAM-2026').trim().toUpperCase();
    // Vai trò lạ hoặc thiếu thì coi như máy con: chỉ nhận bản không có lời thoại.
    const role: FamilyRole = payload.role === 'parent' ? 'parent' : 'guardian';
    await client.join([
      roomId,
      role === 'parent' ? parentChannel(roomId) : guardianChannel(roomId),
    ]);
    const state = this.familyService.registerMember(
      roomId,
      client.id,
      role,
      payload.memberName,
    );
    this.emitRoomState(state);
    return role === 'parent' ? state : this.familyService.toGuardianView(state);
  }

  @SubscribeMessage('send_call_chunk')
  async handleCallChunk(
    @MessageBody()
    payload: {
      roomId: string;
      speaker: 'caller' | 'parent';
      text: string;
      amountVnd?: number;
      targetAccount?: string;
      recipientName?: string;
    },
  ) {
    const { state, emergencyTriggered } =
      await this.familyService.processCallChunk(payload);
    this.emitRoomState(state);
    if (emergencyTriggered) {
      this.emitEmergency(state);
    }
    return state;
  }

  @SubscribeMessage('simulate_transfer')
  handleSimulateTransfer(
    @MessageBody()
    payload: {
      roomId: string;
      amountVnd: number;
      targetAccount: string;
      recipientName: string;
      isNewRecipient?: boolean;
    },
  ) {
    const { state, requiresCoSign } = this.familyService.evaluateTransfer(payload);
    this.emitRoomState(state);
    if (requiresCoSign) {
      this.emitEmergency(state);
    }
    return state;
  }

  @SubscribeMessage('guardian_decision')
  handleGuardianDecision(
    @MessageBody()
    payload: { roomId: string; decision: 'block' | 'approve'; note?: string },
  ) {
    const state = this.familyService.applyGuardianDecision(
      payload.roomId,
      payload.decision,
      payload.note,
    );
    this.clearCoolOff(state.roomId);
    this.emitRoomState(state);
    this.emitResolved(state);
    return state;
  }

  @SubscribeMessage('parent_safe_exit')
  handleParentSafeExit(@MessageBody() payload: { roomId: string }) {
    const state = this.familyService.applyParentSafeExit(payload.roomId);
    this.clearCoolOff(state.roomId);
    this.emitRoomState(state);
    this.emitResolved(state);
    return state;
  }

  @SubscribeMessage('update_threshold')
  handleUpdateThreshold(
    @MessageBody() payload: { roomId: string; thresholdVnd: number },
  ) {
    const state = this.familyService.updateThreshold(
      payload.roomId,
      payload.thresholdVnd,
    );
    this.emitRoomState(state);
    return state;
  }

  @SubscribeMessage('reset_room')
  handleResetRoom(@MessageBody() payload: { roomId: string }) {
    const state = this.familyService.resetRoom(payload.roomId);
    this.clearCoolOff(state.roomId);
    this.emitRoomState(state);
    return state;
  }

  broadcastEmergency(state: FamilyRoomState) {
    this.emitRoomState(state);
    this.emitEmergency(state);
  }

  private emitRoomState(state: FamilyRoomState) {
    this.server?.to(parentChannel(state.roomId)).emit('room_state', state);
    this.server
      ?.to(guardianChannel(state.roomId))
      .emit('room_state', this.familyService.toGuardianView(state));
  }

  private emitEmergency(state: FamilyRoomState) {
    this.server?.to(state.roomId).emit('guardian_emergency', {
      roomId: state.roomId,
      riskScore: state.riskScore,
      level: state.level,
      pendingTransfer: state.pendingTransfer,
      detectedTactics: state.detectedTactics,
      voiceWarningScript: state.voiceWarningScript,
    });
    this.scheduleCoolOff(state);
  }

  private emitResolved(state: FamilyRoomState) {
    this.server?.to(state.roomId).emit('protection_resolved', {
      roomId: state.roomId,
      status: state.status,
      message: state.resolutionMessage,
    });
  }

  /** Hẹn giờ hết thời gian giữ tiền; mỗi phòng chỉ có một hẹn giờ đang chạy. */
  private scheduleCoolOff(state: FamilyRoomState) {
    this.clearCoolOff(state.roomId);
    const pending = state.pendingTransfer;
    if (state.status !== 'LOCKDOWN' || !pending) return;

    const roomId = state.roomId;
    const frozenAt = pending.frozenAt;
    const delayMs = Math.max(0, Date.parse(pending.coolOffEndsAt) - Date.now());
    const timer = setTimeout(() => {
      this.coolOffTimers.delete(roomId);
      const expired = this.familyService.expireCoolOff(roomId, frozenAt);
      if (!expired) return;
      this.emitRoomState(expired);
      this.emitResolved(expired);
    }, delayMs);
    timer.unref?.();
    this.coolOffTimers.set(roomId, timer);
  }

  private clearCoolOff(roomId: string) {
    const timer = this.coolOffTimers.get(roomId);
    if (timer) {
      clearTimeout(timer);
      this.coolOffTimers.delete(roomId);
    }
  }
}
