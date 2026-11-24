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
import type { FamilyRole } from './family.types.js';

@WebSocketGateway({
  namespace: '/family',
  cors: {
    origin: '*',
    credentials: true,
  },
})
export class FamilyGateway implements OnGatewayDisconnect {
  @WebSocketServer()
  server!: Server;

  constructor(private readonly familyService: FamilyService) {}

  handleDisconnect(client: Socket) {
    const affected = this.familyService.unregisterSocket(client.id);
    for (const room of affected) {
      this.server.to(room.roomId).emit('room_state', room);
    }
  }

  @SubscribeMessage('join_room')
  async handleJoinRoom(
    @ConnectedSocket() client: Socket,
    @MessageBody()
    payload: { roomId: string; role: FamilyRole; memberName?: string },
  ) {
    const roomId = (payload.roomId || 'FAM-2026').trim().toUpperCase();
    await client.join(roomId);
    const state = this.familyService.registerMember(
      roomId,
      client.id,
      payload.role,
      payload.memberName,
    );
    this.server.to(roomId).emit('room_state', state);
    return state;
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
    this.server.to(state.roomId).emit('room_state', state);

    if (emergencyTriggered) {
      this.server.to(state.roomId).emit('guardian_emergency', {
        roomId: state.roomId,
        riskScore: state.riskScore,
        level: state.level,
        pendingTransfer: state.pendingTransfer,
        detectedTactics: state.detectedTactics,
        voiceWarningScript: state.voiceWarningScript,
      });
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
    this.server.to(state.roomId).emit('room_state', state);
    if (requiresCoSign) {
      this.server.to(state.roomId).emit('guardian_emergency', {
        roomId: state.roomId,
        riskScore: state.riskScore,
        level: state.level,
        pendingTransfer: state.pendingTransfer,
        detectedTactics: state.detectedTactics,
        voiceWarningScript: state.voiceWarningScript,
      });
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
    this.server.to(state.roomId).emit('room_state', state);
    this.server.to(state.roomId).emit('protection_resolved', {
      roomId: state.roomId,
      status: state.status,
      message: state.resolutionMessage,
    });
    return state;
  }

  @SubscribeMessage('parent_safe_exit')
  handleParentSafeExit(@MessageBody() payload: { roomId: string }) {
    const state = this.familyService.applyParentSafeExit(payload.roomId);
    this.server.to(state.roomId).emit('room_state', state);
    this.server.to(state.roomId).emit('protection_resolved', {
      roomId: state.roomId,
      status: state.status,
      message: state.resolutionMessage,
    });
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
    this.server.to(state.roomId).emit('room_state', state);
    return state;
  }

  @SubscribeMessage('reset_room')
  handleResetRoom(@MessageBody() payload: { roomId: string }) {
    const state = this.familyService.resetRoom(payload.roomId);
    this.server.to(state.roomId).emit('room_state', state);
    return state;
  }

  broadcastEmergency(state: import('./family.types.js').FamilyRoomState) {
    this.server?.to(state.roomId).emit('room_state', state);
    this.server?.to(state.roomId).emit('guardian_emergency', {
      roomId: state.roomId,
      riskScore: state.riskScore,
      level: state.level,
      pendingTransfer: state.pendingTransfer,
      detectedTactics: state.detectedTactics,
      voiceWarningScript: state.voiceWarningScript,
    });
  }
}
