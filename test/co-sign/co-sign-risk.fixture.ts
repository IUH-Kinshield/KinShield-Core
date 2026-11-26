// Tạo đánh giá nguồn đã hoàn tất từ dữ liệu tổng hợp, chỉ dùng trong các suite Co-Sign.
import { randomUUID } from 'node:crypto';
import type {
    CoSignRiskAssessment,
    CoSignRiskReference,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';

// Gắn fixture vào đúng ngữ cảnh thử. Mọi deadline nguồn tính tương đối theo giờ local.
export function createCoSignRiskFixture(
    context: Omit<CoSignRiskReference, 'assessmentId'>,
    source: CoSignRiskAssessment['source'],
    score: number,
): CoSignRiskAssessment {
    const now = Date.now();
    return {
        ...context,
        assessmentId: randomUUID(),
        source,
        score,
        reasonCode:
            source === 'XRAY'
                ? 'XRAY_SUSPICIOUS_CONTENT'
                : 'CALL_SOCIAL_ENGINEERING',
        issuedAt: new Date(now - 60_000),
        validUntil: new Date(now + 60_000),
    };
}
