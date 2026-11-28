// Điều phối Lớp 1 X-Ray: lọc nhanh Tầng 1 ở Core → gọi KinShield-AI → hạ cánh an toàn khi AI bận.
import { BadRequestException, Injectable } from '@nestjs/common';
import { Tier1XRayPrescreenService } from '@/modules/xray/application/services/tier1-xray-prescreen.service.js';
import { KinShieldAiXRayClient } from '@/modules/xray/infrastructure/clients/kinshield-ai-xray.client.js';
import type { AnalyzeXRayDto } from '@/modules/xray/presentation/dto/requests/analyze-xray.dto.js';
import type { XRayAnalysisResponseDto } from '@/modules/xray/presentation/dto/responses/xray-response.dto.js';

@Injectable()
export class XRayService {
    constructor(
        private readonly prescreen: Tier1XRayPrescreenService,
        private readonly aiClient: KinShieldAiXRayClient,
    ) {}

    async analyze(input: AnalyzeXRayDto): Promise<XRayAnalysisResponseDto> {
        const text = input.text?.trim() || undefined;
        const url = input.url?.trim() || undefined;
        const vietQrPayload = input.vietQrPayload?.trim() || undefined;
        const imageBase64 = input.imageBase64?.trim() || undefined;

        if (!text && !url && !vietQrPayload && !imageBase64) {
            throw new BadRequestException(
                'Vui lòng nhập nội dung tin nhắn, đường dẫn, mã VietQR hoặc ảnh cần soi.',
            );
        }

        const combinedText = [text, vietQrPayload].filter(Boolean).join('\n') || undefined;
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

        if (aiResult) {
            return aiResult;
        }

        return this.prescreen.buildFallbackVerdict(tier1Signals, {
            hasImage: Boolean(imageBase64),
            hasTextOrUrl: Boolean(text || url || vietQrPayload),
        });
    }
}
