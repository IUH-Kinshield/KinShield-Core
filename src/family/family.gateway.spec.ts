import type { Server, Socket } from 'socket.io';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiClientService } from '../ai-client/ai-client.service.js';
import { FamilyGateway, guardianChannel, parentChannel } from './family.gateway.js';
import { FamilyService } from './family.service.js';
import type { FamilyRoomState } from './family.types.js';

const ROOM = 'FAM-GW';

interface Emitted {
  channel: string;
  event: string;
  data: unknown;
}

function scamAnalysis() {
  return {
    risk_score: 94,
    level: 'LOCKDOWN' as const,
    kill_chain_stage: 4,
    kill_chain_label: 'Bước 4: Đòi tiền hoặc mã OTP',
    psych_vectors: { authority: 86, urgency: 92, fear: 90, isolation: 96, greed: 0, financial: 98 },
    detected_tactics: ['Dặn giữ bí mật, không cho kể với con cái'],
    counter_question: null,
    voice_warning_script: 'Cô chú dừng lại một chút nhé.',
    engine: 'test',
  };
}

function setup() {
  const aiClient = {
    analyzeCallChunk: vi.fn().mockResolvedValue(scamAnalysis()),
  } as unknown as AiClientService;
  const service = new FamilyService(aiClient);
  const gateway = new FamilyGateway(service);
  const emitted: Emitted[] = [];
  gateway.server = {
    to: (channel: string) => ({
      emit: (event: string, data: unknown) => {
        emitted.push({ channel, event, data });
        return true;
      },
    }),
  } as unknown as Server;

  const joinAs = (id: string, role: 'parent' | 'guardian') => {
    const client = { id, join: vi.fn().mockResolvedValue(undefined) } as unknown as Socket;
    return gateway.handleJoinRoom(client, { roomId: ROOM, role });
  };

  const lastState = (channel: string) =>
    emitted.filter((e) => e.channel === channel && e.event === 'room_state').at(-1)
      ?.data as FamilyRoomState | undefined;

  return { service, gateway, emitted, joinAs, lastState };
}

describe('FamilyGateway', () => {
  describe('máy con không nhận lời thoại', () => {
    it('gửi bản đủ cho máy mẹ và bản không có transcript cho máy con', async () => {
      const { gateway, joinAs, lastState } = setup();
      await joinAs('mom', 'parent');
      const guardianAck = await joinAs('kid', 'guardian');
      expect(guardianAck.transcript).toEqual([]);

      await gateway.handleCallChunk({
        roomId: ROOM,
        speaker: 'caller',
        text: 'Cô không được kể cho con, chuyển tiền xác minh ngay.',
      });

      const parentState = lastState(parentChannel(ROOM));
      const guardianState = lastState(guardianChannel(ROOM));
      expect(parentState?.transcript).toHaveLength(1);
      expect(guardianState?.transcript).toEqual([]);
      // Máy con vẫn thấy đủ để quyết định
      expect(guardianState?.status).toBe('LOCKDOWN');
      expect(guardianState?.pendingTransfer?.amountVnd).toBe(50_000_000);
      expect(guardianState?.detectedTactics).toHaveLength(1);
    });

    it('không phát room_state ra kênh chung của phòng', async () => {
      const { gateway, emitted, joinAs } = setup();
      await joinAs('mom', 'parent');
      await gateway.handleCallChunk({ roomId: ROOM, speaker: 'caller', text: 'Alo' });
      expect(emitted.some((e) => e.channel === ROOM && e.event === 'room_state')).toBe(false);
    });

    it('coi vai trò lạ là máy con', async () => {
      const { gateway } = setup();
      const client = { id: 'x', join: vi.fn().mockResolvedValue(undefined) } as unknown as Socket;
      await gateway.handleJoinRoom(client, {
        roomId: ROOM,
        role: 'admin' as unknown as 'parent',
      });
      expect(client.join).toHaveBeenCalledWith([ROOM, guardianChannel(ROOM)]);
    });
  });

  describe('hết 3 phút giữ tiền', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const transfer = { roomId: ROOM, amountVnd: 20_000_000, targetAccount: 'TK lạ', recipientName: 'Y' };

    it('tự hủy khoản chuyển khi không ai quyết định', async () => {
      const { gateway, emitted, joinAs, lastState } = setup();
      await joinAs('mom', 'parent');
      gateway.handleSimulateTransfer(transfer);
      expect(lastState(parentChannel(ROOM))?.status).toBe('LOCKDOWN');

      vi.advanceTimersByTime(179_000);
      expect(lastState(parentChannel(ROOM))?.status).toBe('LOCKDOWN');

      vi.advanceTimersByTime(1_000);
      const state = lastState(parentChannel(ROOM));
      expect(state?.status).toBe('BLOCKED_SAFE');
      expect(state?.resolutionMessage).toContain('Hết 3 phút');
      expect(emitted.filter((e) => e.event === 'protection_resolved')).toHaveLength(1);
      gateway.onModuleDestroy();
    });

    it('không đè lên quyết định của con', async () => {
      const { gateway, emitted, joinAs, lastState } = setup();
      await joinAs('mom', 'parent');
      gateway.handleSimulateTransfer(transfer);
      vi.advanceTimersByTime(60_000);
      gateway.handleGuardianDecision({ roomId: ROOM, decision: 'approve' });

      vi.advanceTimersByTime(300_000);
      const state = lastState(parentChannel(ROOM));
      expect(state?.status).toBe('APPROVED');
      expect(state?.resolutionMessage).not.toContain('Hết 3 phút');
      expect(emitted.filter((e) => e.event === 'protection_resolved')).toHaveLength(1);
    });

    it('hẹn giờ cũ không hủy lần giữ tiền mới sau khi làm lại', async () => {
      const { gateway, joinAs, lastState } = setup();
      await joinAs('mom', 'parent');
      gateway.handleSimulateTransfer(transfer);
      vi.advanceTimersByTime(120_000);
      gateway.handleResetRoom({ roomId: ROOM });
      gateway.handleSimulateTransfer(transfer);

      // 180 giây tính từ lần giữ đầu: lần giữ mới vẫn phải còn
      vi.advanceTimersByTime(60_000);
      expect(lastState(parentChannel(ROOM))?.status).toBe('LOCKDOWN');

      vi.advanceTimersByTime(120_000);
      expect(lastState(parentChannel(ROOM))?.status).toBe('BLOCKED_SAFE');
      gateway.onModuleDestroy();
    });
  });
});
