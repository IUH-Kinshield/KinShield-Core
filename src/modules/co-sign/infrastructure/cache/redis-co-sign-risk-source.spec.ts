// Kiểm tra quy tắc phát một mã cho mỗi phiên gọi và giữ nguyên hạn đánh giá.
import { ConfigService } from '@nestjs/config';
import type { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import type { CoSignRiskSignal } from '@/modules/co-sign/application/ports/co-sign-risk-source.js';
import { RedisCoSignRiskSource } from '@/modules/co-sign/infrastructure/cache/redis-co-sign-risk-source.js';

const issuedAtMs = 1_800_000_000_000;
const signal = {
    source: 'CALL',
    ownerUserId: 'parent-id',
    familyId: '559b5295-385f-4f2c-aac7-0c85fcee9bd3',
    sessionId: '1f2b1581-2517-4f20-a8c4-64ef25477151',
    sessionExpiresAtMs: issuedAtMs + 900_000,
    score: 90,
} satisfies CoSignRiskSignal;
const key = `test:co-sign:risk:${signal.sessionId}`;

describe('RedisCoSignRiskSource', () => {
    const mockSet = vi.fn();
    const mockGet = vi.fn();
    let target: RedisCoSignRiskSource;

    // Dùng đồng hồ xác định và Redis client giả để quan sát chính xác khóa và điều kiện ghi.
    beforeEach(() => {
        vi.spyOn(Date, 'now').mockReturnValue(issuedAtMs);
        mockSet.mockReset().mockResolvedValue('OK');
        mockGet.mockReset();
        const redis = {
            client: { duplicate: () => ({ set: mockSet, get: mockGet }) },
        } as unknown as RedisConnection;
        target = new RedisCoSignRiskSource(
            redis,
            new ConfigService({ REDIS_KEY_PREFIX: 'test' }),
        );
    });

    // Hoàn trả đồng hồ thật để các bộ test khác không dùng mốc thời gian của adapter.
    afterEach(() => vi.restoreAllMocks());

    // Tín hiệu lặp có điểm khác vẫn trả mã đầu và không ghi đè bản đã lưu.
    it('reuses the original reference without refreshing its five-minute window', async () => {
        mockSet.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);

        const originalId = await target.record(signal);
        const [, serialized] = mockSet.mock.calls[0]!;
        mockGet.mockResolvedValueOnce(serialized);
        vi.mocked(Date.now).mockReturnValue(issuedAtMs + 100_000);
        const repeatedId = await target.record({ ...signal, score: 98 });

        expect(originalId).toBe(signal.sessionId);
        expect(repeatedId).toBe(originalId);
        expect(JSON.parse(serialized)).toEqual({
            source: 'CALL',
            ownerUserId: signal.ownerUserId,
            familyId: signal.familyId,
            score: 90,
            issuedAtMs,
            validUntilMs: issuedAtMs + 300_000,
        });
        expect(mockSet).toHaveBeenNthCalledWith(
            1,
            key,
            serialized,
            'PX',
            900_000,
            'NX',
        );
        expect(mockSet).toHaveBeenNthCalledWith(
            2,
            key,
            expect.any(String),
            'PX',
            800_000,
            'NX',
        );
        expect(mockGet).toHaveBeenCalledExactlyOnceWith(key);
    });

    // Sau đúng 5 phút, phiên gọi còn hoạt động cũng không được phát lại mã.
    it('does not renew an expired assessment in an active call', async () => {
        await target.record(signal);
        mockGet.mockResolvedValueOnce(mockSet.mock.calls[0]![1]);
        mockSet.mockResolvedValueOnce(null);
        vi.mocked(Date.now).mockReturnValue(issuedAtMs + 300_000);

        const result = await target.record({ ...signal, score: 99 });

        expect(result).toBeNull();
        expect(mockSet).toHaveBeenNthCalledWith(
            2,
            key,
            expect.any(String),
            'PX',
            600_000,
            'NX',
        );
    });

    // Điểm chưa đạt hoặc phiên hết hạn phải dừng trước khi ghi Redis.
    it.each([
        { ...signal, score: 89 },
        { ...signal, sessionExpiresAtMs: issuedAtMs },
    ])('ignores an ineligible call assessment', async (candidate) => {
        const result = await target.record(candidate);

        expect(result).toBeNull();
        expect(mockSet).not.toHaveBeenCalled();
    });
});
