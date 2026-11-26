// Kiểm tra cách Core xác nhận nguồn, ngữ cảnh và cửa sổ hiệu lực trước khi dùng điểm.
import {
    coSignRiskScoreAt,
    readCoSignRisk,
} from '@/modules/co-sign/application/risk/co-sign-risk.js';
import type {
    CoSignRiskAssessment,
    CoSignRiskReference,
    CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';

const reference: CoSignRiskReference = {
    assessmentId: 'assessment',
    ownerUserId: 'owner',
    familyId: 'family',
    transactionId: 'transaction',
    recipientRef: 'recipient',
};
const ready: CoSignRiskAssessment = {
    ...reference,
    source: 'XRAY',
    reasonCode: 'XRAY_SUSPICIOUS_CONTENT',
    score: 75,
    issuedAt: new Date(1_000),
    validUntil: new Date(5_000),
};

describe('Co-Sign risk verification', () => {
    const target = readCoSignRisk;

    // Hủy đồng hồ giả sau từng ca, kể cả khi assertion timeout thất bại.
    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    // Chỉ xuất dữ liệu tối thiểu cho kho quyết định, riêng tư kể cả adapter có metadata dư.
    it('returns only a verified score and its validity window', async () => {
        // Arrange
        const withPrivateText = { ...ready, rawText: 'Nội dung fixture riêng' };
        const find = vi
            .fn<CoSignRiskSource['find']>()
            .mockResolvedValue(withPrivateText);

        // Act
        const verified = await target({ find }, reference);

        // Assert
        expect(verified).toEqual({
            score: 75,
            issuedAtMs: 1_000,
            validUntilMs: 5_000,
        });
        expect(find).toHaveBeenCalledExactlyOnceWith(
            reference,
            expect.any(AbortSignal),
        );
    });

    // Mỗi sai lệch đều vô hiệu hóa tín hiệu, ngay cả khi điểm cao và ID tra cứu có tồn tại.
    it.each([
        ['assessment ID', { assessmentId: 'another' }],
        ['owner', { ownerUserId: 'another' }],
        ['family', { familyId: 'another' }],
        ['transaction', { transactionId: 'another' }],
        ['recipient', { recipientRef: 'another' }],
        ['source/reason pair', { source: 'CALL' }],
        ['unlisted source', { source: 'unknown' }],
        ['unlisted reason', { reasonCode: 'Nội dung tự do' }],
        ['fractional score', { score: 74.5 }],
        ['out-of-range score', { score: 101 }],
        ['invalid date', { issuedAt: new Date(NaN) }],
        ['reversed window', { validUntil: new Date(999) }],
    ])('discards a mismatched or invalid %s', async (_, change) => {
        // Arrange
        const find = vi.fn<CoSignRiskSource['find']>().mockResolvedValue({
            ...ready,
            ...change,
        } as CoSignRiskAssessment);

        // Act & Assert
        await expect(target({ find }, reference)).resolves.toBeNull();
    });

    // Khi CALL chưa biết người nhận, giao dịch vẫn phải khớp ID và giữ được điểm 0 hợp lệ.
    it('accepts a bound CALL assessment without a recipient', async () => {
        // Arrange
        const find = vi.fn<CoSignRiskSource['find']>().mockResolvedValue({
            ...ready,
            source: 'CALL',
            reasonCode: 'CALL_SOCIAL_ENGINEERING',
            recipientRef: undefined,
            score: 0,
        });

        // Act & Assert
        await expect(target({ find }, reference)).resolves.toEqual({
            score: 0,
            issuedAtMs: 1_000,
            validUntilMs: 5_000,
        });
    });

    // Provider lỗi vẫn trả fallback, không đưa thông tin lỗi nguồn vào nghiệp vụ giao dịch.
    it('returns no risk evidence when the source rejects', async () => {
        // Arrange
        const find = vi
            .fn<CoSignRiskSource['find']>()
            .mockRejectedValue(new Error('provider unavailable'));

        // Act & Assert
        await expect(target({ find }, reference)).resolves.toBeNull();
    });

    // Provider phớt lờ abort cũng không trì hoãn việc nhả khóa family quá giới hạn tra cứu.
    it('returns no evidence and aborts an indefinitely slow lookup', async () => {
        // Arrange
        vi.useFakeTimers();
        const find = vi
            .fn<CoSignRiskSource['find']>()
            .mockImplementation(() => new Promise(() => undefined));

        // Act
        const result = target({ find }, reference);
        await vi.advanceTimersByTimeAsync(150);

        // Assert
        await expect(result).resolves.toBeNull();
        expect(find.mock.calls[0][1].aborted).toBe(true);
        expect(vi.getTimerCount()).toBe(0);
    });

    // Khi event loop trễ, kiểm tra giờ đơn điệu phải loại kết quả đã quá hạn dù timer chưa chạy.
    it.each([
        [149, 75],
        [150, null],
        [151, null],
    ] as const)(
        'applies the lookup budget at %i ms even before the timeout callback runs',
        async (elapsed, score) => {
            // Arrange
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
            vi.spyOn(performance, 'now')
                .mockReturnValueOnce(1_000)
                .mockReturnValueOnce(1_000 + elapsed);
            const find = vi
                .fn<CoSignRiskSource['find']>()
                .mockResolvedValue(ready);

            // Act
            const result = await target({ find }, reference);

            // Assert
            expect(result?.score ?? null).toBe(score);
            expect(find.mock.calls[0][1].aborted).toBe(score === null);
            expect(vi.getTimerCount()).toBe(0);
        },
    );

    // Đối chiếu phạm vi với dữ liệu của Core, kể cả khi adapter tái sử dụng đối số để dựng kết quả.
    it('rejects a foreign assessment when the adapter rewrites its lookup scope', async () => {
        // Arrange
        const ownedReference = { ...reference };
        const foreignScope = {
            ownerUserId: 'other-owner',
            familyId: 'other-family',
        };
        const find = vi
            .fn<CoSignRiskSource['find']>()
            .mockImplementation(async (lookup) => {
                // Mô phỏng adapter trộn nhầm kết quả đọc được vào tham số tra cứu.
                Object.assign(lookup, foreignScope);
                return { ...ready, ...foreignScope };
            });

        // Act & Assert
        await expect(target({ find }, ownedReference)).resolves.toBeNull();
        expect(ownedReference).toEqual(reference);
    });
});

// Ngay mốc hiệu lực được dùng; chính mốc hết hiệu lực trở đi trả null thay vì điểm 0.
it.each([
    [999, null],
    [1_000, 75],
    [4_999, 75],
    [5_000, null],
    [5_001, null],
] as const)(
    'uses database time %i to select the active score',
    (now, score) => {
        // Arrange
        const target = coSignRiskScoreAt;
        const verified = { score: 75, issuedAtMs: 1_000, validUntilMs: 5_000 };

        // Act & Assert
        expect(target(verified, new Date(now))).toBe(score);
    },
);
