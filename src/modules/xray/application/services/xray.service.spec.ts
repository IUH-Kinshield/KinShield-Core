import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import {
    parseVietQrPayload,
    Tier1XRayPrescreenService,
} from '@/modules/xray/application/services/tier1-xray-prescreen.service.js';
import { XRayService } from '@/modules/xray/application/services/xray.service.js';
import type { KinShieldAiXRayClient } from '@/modules/xray/infrastructure/clients/kinshield-ai-xray.client.js';

describe('XRayService & Tier1XRayPrescreenService', () => {
    const prescreen = new Tier1XRayPrescreenService();
    const ownerUserId = 'owner-user';
    const noRisk = { record: vi.fn().mockResolvedValue(null) };

    it('rejects requests when all X-Ray inputs are empty', async () => {
        const aiClient = {
            analyze: vi.fn(),
        } as unknown as KinShieldAiXRayClient;
        const service = new XRayService(prescreen, aiClient, noRisk);

        await expect(service.analyze({}, ownerUserId)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });

    it('decodes EMVCo VietQR payload and verifies CRC-16', () => {
        // Payload chuẩn Vietcombank (970436), STK 0123456789, 5.000.000₫, CRC hợp lệ
        const validQr =
            '00020101021238540010A00000072701240006970436011001234567890208QRIBFTTA5303704540750000005802VN62150811COC PHONG 16304B7E0';
        const decoded = parseVietQrPayload(validQr);

        expect(decoded).not.toBeNull();
        expect(decoded?.bankBin).toBe('970436');
        expect(decoded?.bankName).toBe('Vietcombank');
        expect(decoded?.accountNumber).toBe('0123456789');
        expect(decoded?.amountVnd).toBe(5000000);
        expect(decoded?.purpose).toBe('COC PHONG 1');
        expect(decoded?.crcValid).toBe(true);
    });

    it('forwards Tier-1 signals to KinShield-AI and returns its verdict', async () => {
        const analyzeMock = vi.fn().mockResolvedValue({
            riskScore: 95,
            level: 'LOCKDOWN',
            scamCategory: 'Giả mạo Công an / Dịch vụ công VNeID',
            verdict: 'Phát hiện nguy cơ cao',
            elderlyVoiceScript: 'Cô chú dừng lại ngay!',
            recommendedActions: ['Không cài tệp .apk'],
            findings: [],
            tier1Signals: { riskScore: 92, flags: [], vietQr: null },
            forensics: { combinedScore: 95 },
            matchedPatterns: [],
            engine: 'heuristic-fallback',
            analyzedAt: '2026-11-28T02:40:00.000Z',
        });
        const aiClient = {
            analyze: analyzeMock,
        } as unknown as KinShieldAiXRayClient;
        const record = vi.fn().mockResolvedValue('assessment-id');
        const service = new XRayService(prescreen, aiClient, { record });

        const result = await service.analyze(
            {
                text: 'Cài ngay tệp VNeID-update.apk để đồng bộ hồ sơ',
                url: 'https://dichvucong-vneid.top/VNeID-update.apk',
            },
            ownerUserId,
        );

        expect(analyzeMock).toHaveBeenCalledTimes(1);
        expect(record).toHaveBeenCalledWith({
            source: 'XRAY',
            ownerUserId,
            score: 95,
        });
        expect(result.riskAssessmentId).toBe('assessment-id');
        expect(result.riskScore).toBe(95);
        expect(result.level).toBe('LOCKDOWN');
    });

    it('falls back gracefully to Core Tier-1 verdict when KinShield-AI is unavailable', async () => {
        const aiClient = {
            analyze: vi.fn().mockResolvedValue(null),
        } as unknown as KinShieldAiXRayClient;
        const service = new XRayService(prescreen, aiClient, noRisk);

        const result = await service.analyze(
            {
                text: 'Bác đọc ngay 6 số OTP để hoàn tiền MoMo, tuyệt đối không được kể với con cái',
            },
            ownerUserId,
        );

        expect(result.engine).toBe('core-tier1-fallback');
        expect(result.riskScore).toBeGreaterThanOrEqual(85);
        expect(result.level).toBe('BLOCK');
        expect(result.findings.length).toBe(1);
    });
});
