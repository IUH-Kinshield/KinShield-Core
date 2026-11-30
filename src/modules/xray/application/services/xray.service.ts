// Điều phối Lớp 1 X-Ray: lọc nhanh Tầng 1 ở Core → gọi KinShield-AI → hạ cánh an toàn khi AI bận.
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
    CO_SIGN_RISK_RECORDER,
    type CoSignRiskRecorder,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';
import { Tier1XRayPrescreenService } from '@/modules/xray/application/services/tier1-xray-prescreen.service.js';
import { KinShieldAiXRayClient } from '@/modules/xray/infrastructure/clients/kinshield-ai-xray.client.js';
import type { AnalyzeXRayDto } from '@/modules/xray/presentation/dto/requests/analyze-xray.dto.js';
import type { XRayAnalysisResponseDto } from '@/modules/xray/presentation/dto/responses/xray-response.dto.js';

// Điều phối hai tầng phân tích và chỉ cấp mã tham chiếu từ kết quả Core đã chấp nhận.
@Injectable()
export class XRayService {
    constructor(
        private readonly prescreen: Tier1XRayPrescreenService,
        private readonly aiClient: KinShieldAiXRayClient,
        @Inject(CO_SIGN_RISK_RECORDER)
        private readonly risks: CoSignRiskRecorder,
    ) {}

    // Gắn chủ sở hữu từ JWT để chỉ tài khoản đang phân tích mới dùng được mã.
    // Điểm có thể đến từ AI hoặc luật dự phòng Core, cùng dùng kết quả cuối để nối Co-Sign.
    async analyze(
        input: AnalyzeXRayDto,
        ownerUserId: string,
    ): Promise<XRayAnalysisResponseDto> {
        const text = input.text?.trim() || undefined;
        const url = input.url?.trim() || undefined;
        const vietQrPayload = input.vietQrPayload?.trim() || undefined;
        const imageBase64 = input.imageBase64?.trim() || undefined;

        if (!text && !url && !vietQrPayload && !imageBase64) {
            throw new BadRequestException(
                'Vui lòng nhập nội dung tin nhắn, đường dẫn, mã VietQR hoặc ảnh cần soi.',
            );
        }

        const combinedText =
            [text, vietQrPayload].filter(Boolean).join('\n') || undefined;
        const tier1Signals = this.prescreen.inspect({
            text,
            url,
            vietQrPayload,
        });

        const aiResult = await this.aiClient.analyze({
            text: combinedText,
            url,
            image_base64: imageBase64,
            image_mime: input.imageMime,
            tier1_signals: tier1Signals,
        });

        // Khi AI gián đoạn, Tier-1 vẫn đưa ra kết quả theo bằng chứng Core đã kiểm tra.
        const result =
            aiResult ??
            this.prescreen.buildFallbackVerdict(tier1Signals, {
                hasImage: Boolean(imageBase64),
                hasTextOrUrl: Boolean(text || url || vietQrPayload),
            });
        // Chỉ bộ đọc VietQR của Core cấp ngữ cảnh cố định, không dùng thông tin người nhận do AI suy ra.
        const qr = tier1Signals.vietQr;
        const recipientRef =
            qr?.crcValid === true &&
            qr.aid === 'A000000727' &&
            /^\d{6}$/.test(qr.bankBin) &&
            /^\d+$/.test(qr.accountNumber)
                ? randomUUID()
                : undefined;
        const assessmentId = await this.risks.record({
            source: 'XRAY',
            ownerUserId,
            score: result.riskScore,
            ...(recipientRef ? { recipientRef } : {}),
        });
        // Chỉ công bố các tham chiếu đã lưu để Mobile có thể đưa vào giao dịch.
        if (!assessmentId) return result;
        return Object.assign({}, result, {
            riskAssessmentId: assessmentId,
            ...(recipientRef ? { riskRecipientRef: recipientRef } : {}),
        });
    }
}
