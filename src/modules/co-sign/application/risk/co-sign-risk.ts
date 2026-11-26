// Xác nhận phạm vi, danh mục và hiệu lực để chỉ đưa điểm đã kiểm tra vào snapshot.
import { normalizeCoSignRiskScore } from '@/modules/co-sign/application/model/co-sign-rules.js';
import {
    CO_SIGN_RISK_REASON_BY_SOURCE,
    type CoSignRiskReference,
    type CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';

const RISK_LOOKUP_TIMEOUT_MS = 150;

export type VerifiedCoSignRisk = {
    score: number;
    issuedAtMs: number;
    validUntilMs: number;
};

// Chỉ đợi trong giới hạn ngắn vì lời gọi chạy sau khóa family và kiểm tra retry.
// Core kiểm tra lại các khóa ngữ cảnh dù adapter đã dùng chúng để tra cứu.
// Bằng chứng sai, nguồn lỗi hoặc quá hạn tra cứu đều trở về luật VND với điểm null.
export async function readCoSignRisk(
    source: CoSignRiskSource,
    reference: CoSignRiskReference,
): Promise<VerifiedCoSignRisk | null> {
    const deadline = performance.now() + RISK_LOOKUP_TIMEOUT_MS;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        // Promise bảo đảm trả về cả khi adapter chưa xử lý abort.
        const timeout = new Promise<null>((resolve) => {
            timer = setTimeout(() => {
                resolve(null);
                controller.abort();
            }, RISK_LOOKUP_TIMEOUT_MS);
        });
        const assessment = await Promise.race([
            // Adapter nhận bản sao. Phạm vi gốc từ Core vẫn dùng để đối chiếu kết quả.
            source.find({ ...reference }, controller.signal),
            timeout,
        ]);

        // Event loop bận có thể chạy callback timeout sau khi provider đã trả kết quả.
        // Chốt theo giờ đơn điệu để kết quả đến từ mốc 150 ms trở đi luôn bị bỏ qua.
        if (performance.now() >= deadline) {
            controller.abort();
            return null;
        }

        // ID đánh giá riêng lẻ chưa đủ. Tài khoản, family và giao dịch phải khớp đồng thời.
        if (
            !assessment ||
            assessment.assessmentId !== reference.assessmentId ||
            assessment.ownerUserId !== reference.ownerUserId ||
            assessment.familyId !== reference.familyId ||
            assessment.transactionId !== reference.transactionId ||
            (assessment.recipientRef !== undefined &&
                assessment.recipientRef !== reference.recipientRef)
        )
            return null;

        // Loại mã ngoài danh mục, kể cả khi nội dung tự nhận thuộc một nguồn được hỗ trợ.
        const { source: kind, reasonCode, issuedAt, validUntil } = assessment;
        if (
            !Object.hasOwn(CO_SIGN_RISK_REASON_BY_SOURCE, kind) ||
            CO_SIGN_RISK_REASON_BY_SOURCE[kind] !== reasonCode ||
            !(issuedAt instanceof Date) ||
            !(validUntil instanceof Date)
        )
            return null;

        const score = normalizeCoSignRiskScore(assessment.score);
        const issuedAtMs = issuedAt.getTime();
        const validUntilMs = validUntil.getTime();
        // Chỉ giữ dữ liệu tối thiểu cho lần tạo, với cửa sổ hữu hạn và có độ dài dương.
        if (
            score === null ||
            !Number.isFinite(issuedAtMs) ||
            !Number.isFinite(validUntilMs) ||
            issuedAtMs >= validUntilMs
        )
            return null;

        return { score, issuedAtMs, validUntilMs };
    } catch {
        // Nguồn phân tích là bổ sung. Không trả lỗi hoặc tải phân tích ra API giao dịch.
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// So ở mốc giờ DB dùng để chụp snapshot. Mốc kết thúc là độc quyền.
export function coSignRiskScoreAt(
    risk: VerifiedCoSignRisk | null,
    now: Date,
): number | null {
    const nowMs = now.getTime();
    return risk && risk.issuedAtMs <= nowMs && nowMs < risk.validUntilMs
        ? risk.score
        : null;
}
