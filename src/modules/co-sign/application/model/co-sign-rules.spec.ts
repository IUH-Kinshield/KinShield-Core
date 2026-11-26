// Kiểm tra luật quyết định, giới hạn VND và ranh giới thời gian bằng đồng hồ cố định.
import {
    evaluateCoSignReasons,
    isValidCoSignAmount,
    MAX_CO_SIGN_AMOUNT_VND,
    normalizeCoSignRiskScore,
    resolveCoSignDecision,
} from '@/modules/co-sign/application/model/co-sign-rules.js';

const threshold = 5_000_000;
const expires = new Date('2026-11-26T10:03:00.000Z');
const before = new Date(expires.getTime() - 1);
const after = new Date(expires.getTime() + 1);

// P03-01: Ranh giới tiền và điểm độc lập; hai điều kiện đúng giữ cả hai lý do.
it.each([
    [threshold - 1, null, []],
    [threshold, null, ['AMOUNT_THRESHOLD']],
    [threshold + 1, 74, ['AMOUNT_THRESHOLD']],
    [threshold - 1, 74, []],
    [threshold - 1, 75, ['HIGH_RISK']],
    [threshold, 75, ['AMOUNT_THRESHOLD', 'HIGH_RISK']],
] as const)(
    'uses VND and risk boundaries for %i VND, risk %s',
    (amount, score, reasons) => {
        expect(evaluateCoSignReasons(amount, threshold, score)).toEqual(
            reasons,
        );
    },
);

// P03-02: Từ chối cả giá trị nội bộ sai kiểu hoặc vượt giới hạn integer của PostgreSQL.
it.each([
    undefined,
    null,
    0,
    -1,
    0.5,
    '1000',
    MAX_CO_SIGN_AMOUNT_VND + 1,
    NaN,
    Infinity,
])('rejects invalid VND input %s', (amount) =>
    expect(isValidCoSignAmount(amount)).toBe(false),
);

// Chấp nhận cả số nguyên dương nhỏ nhất và lớn nhất đã công bố trong Swagger.
it.each([1, MAX_CO_SIGN_AMOUNT_VND])(
    'accepts supported VND integer %i',
    (amount) => {
        expect(isValidCoSignAmount(amount)).toBe(true);
    },
);

// Điểm nội bộ lỗi không thể tạo lý do HIGH_RISK.
it.each([null, -1, 74.5, 101, NaN])(
    'ignores invalid internal risk score %s',
    (score) => {
        expect(normalizeCoSignRiskScore(score)).toBeNull();
    },
);

// Bảo toàn hai biên rủi ro để snapshot không mất giá trị 0.
it.each([0, 75, 100])('keeps valid internal risk score %i', (score) => {
    expect(normalizeCoSignRiskScore(score)).toBe(score);
});

// P03-03 và P03-08: Ba quyết định có hiệu lực trước hạn nếu quyền đã được kho xác nhận.
it.each([
    ['APPROVE', 'APPROVED'],
    ['BLOCK', 'BLOCKED'],
    ['CANCEL', 'CANCELLED'],
] as const)('transitions %s to %s before the deadline', (action, status) => {
    expect(
        resolveCoSignDecision('PENDING_REVIEW', expires, before, action),
    ).toEqual({ kind: 'transition', status });
});

// P03-08: Đúng mốc hết hạn hoặc muộn hơn chỉ được chuyển EXPIRED.
it.each([expires, after])('expires a still-pending request at %s', (now) => {
    expect(
        resolveCoSignDecision('PENDING_REVIEW', expires, now, 'APPROVE'),
    ).toEqual({
        kind: 'transition',
        status: 'EXPIRED',
    });
});

// P03-05: Tính bất biến của kết quả cuối áp dụng cả khi client gửi lại sau deadline.
it.each([
    ['APPROVED', 'APPROVE', 'replay'],
    ['BLOCKED', 'BLOCK', 'replay'],
    ['CANCELLED', 'CANCEL', 'replay'],
    ['APPROVED', 'BLOCK', 'already-resolved'],
    ['BLOCKED', 'APPROVE', 'already-resolved'],
    ['NOT_REQUIRED', 'CANCEL', 'already-resolved'],
    ['EXPIRED', 'APPROVE', 'expired'],
] as const)('keeps existing %s when receiving %s', (status, action, kind) => {
    expect(resolveCoSignDecision(status, expires, after, action)).toEqual({
        kind,
    });
});
