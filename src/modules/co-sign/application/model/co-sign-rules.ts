// Luật độc lập thời gian thực và database để cùng một đầu vào cho cùng một quyết định.
import type {
    CoSignAction,
    CoSignReason,
    CoSignResolution,
    CoSignStatus,
} from '@/modules/co-sign/application/model/co-sign.types.js';

export const MAX_CO_SIGN_AMOUNT_VND = 2_147_483_647;
export const CO_SIGN_DEADLINE_MS = 180_000;
export const HIGH_CO_SIGN_RISK_SCORE = 75;
export const CO_SIGN_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

const ACTION_RESOLUTION = {
    APPROVE: 'APPROVED',
    BLOCK: 'BLOCKED',
    CANCEL: 'CANCELLED',
} as const satisfies Record<CoSignAction, CoSignResolution>;

type CoSignDecision =
    | { kind: 'transition'; status: CoSignResolution }
    | { kind: 'replay' }
    | { kind: 'expired' }
    | { kind: 'already-resolved' };

// Chỉ nhận số nguyên dương trong phạm vi cột integer PostgreSQL, kể cả khi gọi từ use case nội bộ.
export function isValidCoSignAmount(amountVnd: unknown): amountVnd is number {
    return (
        typeof amountVnd === 'number' &&
        Number.isInteger(amountVnd) &&
        amountVnd > 0 &&
        amountVnd <= MAX_CO_SIGN_AMOUNT_VND
    );
}

// Nguồn nội bộ chỉ có hiệu lực với điểm nguyên 0–100; dữ liệu ngoài khoảng không thành bằng chứng.
export function normalizeCoSignRiskScore(score: number | null): number | null {
    return score !== null &&
        Number.isInteger(score) &&
        score >= 0 &&
        score <= 100
        ? score
        : null;
}

// Cộng từng lý do theo luật OR; thông tin người nhận quen không miễn ngưỡng tiền.
export function evaluateCoSignReasons(
    amountVnd: number,
    thresholdVnd: number,
    riskScore: number | null,
): CoSignReason[] {
    const reasons: CoSignReason[] = [];
    if (amountVnd >= thresholdVnd) reasons.push('AMOUNT_THRESHOLD');
    if (riskScore !== null && riskScore >= HIGH_CO_SIGN_RISK_SCORE)
        reasons.push('HIGH_RISK');
    return reasons;
}

// Tính trạng thái hiệu lực theo thời gian DB; giao dịch đã kết thúc giữ kết quả gốc.
export function effectiveCoSignStatus(
    status: CoSignStatus,
    expiresAt: Date | null,
    now: Date,
): CoSignStatus {
    return status === 'PENDING_REVIEW' && expiresAt !== null && now >= expiresAt
        ? 'EXPIRED'
        : status;
}

// Gọi sau khi quyền hiện tại đã được xác nhận và khóa đã được lấy.
// Hết hạn thắng mọi quyết định đến muộn, còn kết quả cuối chỉ cho phát lại cùng quyết định.
export function resolveCoSignDecision(
    status: CoSignStatus,
    expiresAt: Date | null,
    now: Date,
    action: CoSignAction,
): CoSignDecision {
    const target = ACTION_RESOLUTION[action];
    const effectiveStatus = effectiveCoSignStatus(status, expiresAt, now);
    if (effectiveStatus === 'EXPIRED') {
        return status === 'PENDING_REVIEW'
            ? { kind: 'transition', status: 'EXPIRED' }
            : { kind: 'expired' };
    }
    if (effectiveStatus === 'PENDING_REVIEW')
        return { kind: 'transition', status: target };
    return effectiveStatus === target
        ? { kind: 'replay' }
        : { kind: 'already-resolved' };
}
