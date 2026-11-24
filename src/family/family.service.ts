import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AiClientService } from '../ai-client/ai-client.service.js';
import type {
  FamilyRole,
  FamilyRoomState,
  PendingTransfer,
} from './family.types.js';

const DEFAULT_THRESHOLD_VND = 5_000_000;
const COOL_OFF_SECONDS = 180;

@Injectable()
export class FamilyService {
  private readonly rooms = new Map<string, FamilyRoomState>();

  constructor(private readonly aiClient: AiClientService) {}

  getOrCreateRoom(roomId: string): FamilyRoomState {
    const normalized = roomId.trim().toUpperCase() || 'FAM-2026';
    const existing = this.rooms.get(normalized);
    if (existing) return existing;

    const fresh = this.createInitialState(normalized);
    this.rooms.set(normalized, fresh);
    return fresh;
  }

  registerMember(
    roomId: string,
    socketId: string,
    role: FamilyRole,
    name?: string,
  ): FamilyRoomState {
    const room = this.getOrCreateRoom(roomId);
    room.members = room.members.filter((m) => m.socketId !== socketId);
    room.members.push({
      socketId,
      role,
      name: name?.trim() || (role === 'parent' ? 'Mẹ (Người dùng)' : 'Con (Người bảo hộ)'),
      joinedAt: new Date().toISOString(),
    });
    room.updatedAt = new Date().toISOString();
    return room;
  }

  unregisterSocket(socketId: string): FamilyRoomState[] {
    const affected: FamilyRoomState[] = [];
    for (const room of this.rooms.values()) {
      const before = room.members.length;
      room.members = room.members.filter((m) => m.socketId !== socketId);
      if (room.members.length !== before) {
        room.updatedAt = new Date().toISOString();
        affected.push(room);
      }
    }
    return affected;
  }

  async processCallChunk(params: {
    roomId: string;
    speaker: 'caller' | 'parent';
    text: string;
    amountVnd?: number;
    targetAccount?: string;
    recipientName?: string;
  }): Promise<{ state: FamilyRoomState; emergencyTriggered: boolean }> {
    const room = this.getOrCreateRoom(params.roomId);
    const history = room.transcript.map(
      (entry) => `${entry.speaker === 'caller' ? 'Người gọi' : 'Người dùng'}: ${entry.text}`,
    );

    const analysis = await this.aiClient.analyzeCallChunk(
      room.roomId,
      `${params.speaker === 'caller' ? 'Người gọi' : 'Người dùng'}: ${params.text}`,
      history,
    );

    room.riskScore = Math.max(room.riskScore, analysis.risk_score);
    room.level =
      room.riskScore >= 90
        ? 'LOCKDOWN'
        : room.riskScore >= 75
          ? 'BLOCK'
          : room.riskScore >= 55
            ? 'WARN'
            : 'SAFE';
    room.killChainStage = Math.max(room.killChainStage, analysis.kill_chain_stage);
    room.killChainLabel = analysis.kill_chain_label;
    room.psychVectors = analysis.psych_vectors;
    room.detectedTactics = analysis.detected_tactics;
    room.counterQuestion = analysis.counter_question ?? room.counterQuestion;
    room.voiceWarningScript = analysis.voice_warning_script ?? room.voiceWarningScript;
    room.engine = analysis.engine;

    room.transcript.push({
      id: randomUUID(),
      speaker: params.speaker,
      text: params.text,
      timestamp: new Date().toISOString(),
      riskScore: room.riskScore,
      level: room.level,
    });

    let emergencyTriggered = false;
    if (room.riskScore >= 75 && room.status === 'MONITORING') {
      room.status = 'LOCKDOWN';
      room.pendingTransfer = this.buildPendingTransfer({
        amountVnd: params.amountVnd ?? 50_000_000,
        targetAccount: params.targetAccount ?? '190388xxxx · tài khoản chưa chuyển bao giờ',
        recipientName: params.recipientName ?? 'Người nhận chưa rõ',
        reason:
          room.detectedTactics.slice(0, 2).join('; ') ||
          'Cuộc gọi có nhiều dấu hiệu lừa đảo',
      });
      emergencyTriggered = true;
    }

    room.updatedAt = new Date().toISOString();
    return { state: room, emergencyTriggered };
  }

  evaluateTransfer(params: {
    roomId: string;
    amountVnd: number;
    targetAccount: string;
    recipientName: string;
    isNewRecipient?: boolean;
  }): { state: FamilyRoomState; requiresCoSign: boolean } {
    const room = this.getOrCreateRoom(params.roomId);
    const isNew = params.isNewRecipient ?? true;
    const exceedsThreshold = params.amountVnd >= room.thresholdVnd && isNew;
    const highRiskContext = room.riskScore >= 55;

    if (exceedsThreshold || highRiskContext) {
      room.status = 'LOCKDOWN';
      room.riskScore = Math.max(room.riskScore, highRiskContext ? 92 : 78);
      room.level = room.riskScore >= 90 ? 'LOCKDOWN' : 'BLOCK';
      room.voiceWarningScript =
        room.voiceWarningScript ??
        `Cô chú ơi, khoản chuyển ${params.amountVnd.toLocaleString('vi-VN')} đồng tới tài khoản lạ này đang được giữ lại 3 phút. Con của cô chú đã được nhắn để xem giúp, cô chú chờ một chút nhé.`;
      room.pendingTransfer = this.buildPendingTransfer({
        amountVnd: params.amountVnd,
        targetAccount: params.targetAccount,
        recipientName: params.recipientName,
        reason: highRiskContext
          ? 'Chuyển tới tài khoản lạ ngay sau một cuộc gọi đáng ngờ'
          : `Chuyển từ ${room.thresholdVnd.toLocaleString('vi-VN')}₫ trở lên tới tài khoản chưa chuyển bao giờ`,
      });
      room.updatedAt = new Date().toISOString();
      return { state: room, requiresCoSign: true };
    }

    room.status = 'APPROVED';
    room.resolutionMessage = `Khoản chuyển ${params.amountVnd.toLocaleString('vi-VN')}₫ không cần hỏi ý con nên đã được chuyển.`;
    room.updatedAt = new Date().toISOString();
    return { state: room, requiresCoSign: false };
  }

  applyGuardianDecision(
    roomId: string,
    decision: 'block' | 'approve',
    note?: string,
  ): FamilyRoomState {
    const room = this.getOrCreateRoom(roomId);
    const transferText = this.describeTransfer(room);

    if (decision === 'block') {
      room.status = 'BLOCKED_SAFE';
      room.resolutionMessage =
        note?.trim() || `Con đã chặn ${transferText} và sẽ gọi điện hỏi thăm ngay.`;
    } else {
      room.status = 'APPROVED';
      room.resolutionMessage =
        note?.trim() || `Con đã gọi hỏi và đồng ý cho ${transferText} đi tiếp.`;
    }
    room.updatedAt = new Date().toISOString();
    return room;
  }

  applyParentSafeExit(roomId: string): FamilyRoomState {
    const room = this.getOrCreateRoom(roomId);
    room.status = 'BLOCKED_SAFE';
    room.resolutionMessage = `Đã cúp máy và hủy ${this.describeTransfer(room)}. Con cũng đã được báo.`;
    room.updatedAt = new Date().toISOString();
    return room;
  }

  escalateFromXRay(params: {
    roomId: string;
    scamCategory: string;
    riskScore: number;
    verdict: string;
    voiceWarningScript?: string;
    targetAccount?: string;
    amountVnd?: number;
  }): FamilyRoomState {
    const room = this.getOrCreateRoom(params.roomId);
    room.status = 'LOCKDOWN';
    room.riskScore = Math.max(room.riskScore, Math.min(99, params.riskScore));
    room.level = room.riskScore >= 90 ? 'LOCKDOWN' : 'BLOCK';
    room.killChainStage = 4;
    room.killChainLabel = `Cảnh báo từ Máy Soi X-Ray: ${params.scamCategory}`;
    room.detectedTactics = Array.from(
      new Set([...room.detectedTactics, params.verdict]),
    );
    room.voiceWarningScript =
      params.voiceWarningScript ??
      'Cô chú dừng lại ngay! Máy soi X-Ray phát hiện đường link hoặc mã QR lừa đảo. Giao dịch đã tạm khóa chờ con xác nhận!';
    room.pendingTransfer = this.buildPendingTransfer({
      amountVnd: params.amountVnd ?? 10_000_000,
      targetAccount: params.targetAccount ?? 'Link / Mã QR nghi vấn từ X-Ray',
      recipientName: params.scamCategory,
      reason: params.verdict,
    });
    room.updatedAt = new Date().toISOString();
    return room;
  }

  /**
   * Hết thời gian giữ tiền mà chưa ai quyết định: hủy khoản chuyển cho an toàn.
   * `frozenAt` phải khớp lần giữ tiền đang chạy, để hẹn giờ cũ (sau khi làm lại
   * hoặc bị giữ lần nữa) không đụng vào trạng thái mới. Trả về null nếu không có gì để làm.
   */
  expireCoolOff(roomId: string, frozenAt: string): FamilyRoomState | null {
    const room = this.getOrCreateRoom(roomId);
    if (room.status !== 'LOCKDOWN' || room.pendingTransfer?.frozenAt !== frozenAt) {
      return null;
    }
    room.status = 'BLOCKED_SAFE';
    room.resolutionMessage = `Hết 3 phút mà chưa ai xác nhận nên ${this.describeTransfer(room)} đã được hủy để giữ an toàn. Nếu đây là khoản chuyển thật, hãy gọi hỏi con rồi chuyển lại.`;
    room.updatedAt = new Date().toISOString();
    return room;
  }

  /**
   * Bản trạng thái gửi cho máy con: bỏ lời thoại cuộc gọi. Con chỉ cần biết mức
   * nguy hiểm, thủ đoạn bị phát hiện và khoản chuyển đang giữ.
   */
  toGuardianView(state: FamilyRoomState): FamilyRoomState {
    return { ...state, transcript: [] };
  }

  private describeTransfer(room: FamilyRoomState): string {
    return room.pendingTransfer
      ? `khoản chuyển ${room.pendingTransfer.amountVnd.toLocaleString('vi-VN')}₫`
      : 'khoản chuyển này';
  }

  updateThreshold(roomId: string, thresholdVnd: number): FamilyRoomState {
    const room = this.getOrCreateRoom(roomId);
    room.thresholdVnd = Math.max(500_000, Math.min(500_000_000, thresholdVnd));
    room.updatedAt = new Date().toISOString();
    return room;
  }

  resetRoom(roomId: string): FamilyRoomState {
    const existing = this.getOrCreateRoom(roomId);
    const fresh = this.createInitialState(existing.roomId);
    fresh.members = existing.members;
    fresh.thresholdVnd = existing.thresholdVnd;
    this.rooms.set(existing.roomId, fresh);
    return fresh;
  }

  private buildPendingTransfer(input: {
    amountVnd: number;
    targetAccount: string;
    recipientName: string;
    reason: string;
  }): PendingTransfer {
    const now = Date.now();
    return {
      amountVnd: input.amountVnd,
      targetAccount: input.targetAccount,
      recipientName: input.recipientName,
      isNewRecipient: true,
      frozenAt: new Date(now).toISOString(),
      coolOffEndsAt: new Date(now + COOL_OFF_SECONDS * 1000).toISOString(),
      reason: input.reason,
    };
  }

  private createInitialState(roomId: string): FamilyRoomState {
    return {
      roomId,
      status: 'MONITORING',
      thresholdVnd: DEFAULT_THRESHOLD_VND,
      riskScore: 0,
      level: 'SAFE',
      killChainStage: 0,
      killChainLabel: 'Hội thoại bình thường',
      psychVectors: {
        authority: 0,
        urgency: 0,
        fear: 0,
        isolation: 0,
        greed: 0,
        financial: 0,
      },
      detectedTactics: [],
      counterQuestion: null,
      voiceWarningScript: null,
      engine: 'standby',
      transcript: [],
      pendingTransfer: null,
      members: [],
      resolutionMessage: null,
      updatedAt: new Date().toISOString(),
    };
  }
}
