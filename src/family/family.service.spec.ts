import { describe, expect, it } from 'vitest';
import { AiClientService } from '../ai-client/ai-client.service.js';
import { FamilyService } from './family.service.js';

describe('FamilyService (KinShield Co-Sign)', () => {
  it('escalates to LOCKDOWN and freezes transfer on Vietnamese police scam call', async () => {
    const aiClient = new AiClientService();
    const service = new FamilyService(aiClient);

    const step1 = await service.processCallChunk({
      roomId: 'FAM-TEST',
      speaker: 'caller',
      text: 'Chào cô, tôi là cán bộ Công an, CCCD của cô dính đường dây rửa tiền.',
    });
    expect(step1.state.killChainStage).toBeGreaterThanOrEqual(1);

    const step2 = await service.processCallChunk({
      roomId: 'FAM-TEST',
      speaker: 'caller',
      text: 'Cô tuyệt đối không được kể cho con cái, mở MoMo chuyển tiền xác minh 50 triệu trong 15 phút!',
      amountVnd: 50_000_000,
    });

    expect(step2.emergencyTriggered).toBe(true);
    expect(step2.state.status).toBe('LOCKDOWN');
    expect(step2.state.riskScore).toBeGreaterThanOrEqual(90);
    expect(step2.state.pendingTransfer?.amountVnd).toBe(50_000_000);

    const resolved = service.applyGuardianDecision('FAM-TEST', 'block');
    expect(resolved.status).toBe('BLOCKED_SAFE');
    expect(resolved.resolutionMessage).toContain('đã chặn');
  });

  it('triggers Family Co-Sign when transfer exceeds threshold to new account', () => {
    const service = new FamilyService(new AiClientService());
    const res = service.evaluateTransfer({
      roomId: 'FAM-LIMIT',
      amountVnd: 15_000_000,
      targetAccount: '1903888888',
      recipientName: 'Nguyen Van A',
      isNewRecipient: true,
    });
    expect(res.requiresCoSign).toBe(true);
    expect(res.state.status).toBe('LOCKDOWN');
  });

  it('cancels the held transfer only for the matching cool-off', () => {
    const service = new FamilyService(new AiClientService());
    const { state } = service.evaluateTransfer({
      roomId: 'FAM-EXPIRE',
      amountVnd: 15_000_000,
      targetAccount: '1903888888',
      recipientName: 'Nguyen Van A',
    });
    const frozenAt = state.pendingTransfer!.frozenAt;

    expect(service.expireCoolOff('FAM-EXPIRE', 'stale-timestamp')).toBeNull();

    const expired = service.expireCoolOff('FAM-EXPIRE', frozenAt);
    expect(expired?.status).toBe('BLOCKED_SAFE');
    expect(expired?.resolutionMessage).toContain('15.000.000₫');

    // Đã xử lý xong thì gọi lại không làm gì
    expect(service.expireCoolOff('FAM-EXPIRE', frozenAt)).toBeNull();
  });

  it('guardian view drops the transcript without touching the room', () => {
    const service = new FamilyService(new AiClientService());
    const room = service.getOrCreateRoom('FAM-VIEW');
    room.transcript.push({
      id: '1',
      speaker: 'caller',
      text: 'Lời thoại riêng tư',
      timestamp: new Date().toISOString(),
      riskScore: 10,
      level: 'SAFE',
    });

    const view = service.toGuardianView(room);
    expect(view.transcript).toEqual([]);
    expect(room.transcript).toHaveLength(1);
  });
});
