import type { ConfigService } from '@nestjs/config';
import type { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import { RedisEmailVerificationOtpStore } from './redis-email-verification-otp.store.js';

describe('RedisEmailVerificationOtpStore', () => {
    it('should store a digest and attempt counter with the configured TTL', async () => {
        // GIVEN: MULTI trả thành công cho cả HSET và EXPIRE.
        const transaction = {
            hset: vi.fn().mockReturnThis(),
            expire: vi.fn().mockReturnThis(),
            exec: vi.fn().mockResolvedValue([
                [null, 1],
                [null, 1],
            ]),
        };
        const client = { multi: vi.fn(() => transaction) };
        const target = createStore(client);

        // WHEN: Lưu digest đã HMAC cho một chủ thể.
        await target.issue('subject-digest', 'code-digest', 600);

        // THEN: Chỉ digest vào key Redis scoped và TTL bắt buộc được gắn trong cùng transaction.
        expect(transaction.hset).toHaveBeenCalledWith(
            'kinshield:core:auth:email-verification-otp:subject-digest',
            'digest',
            'code-digest',
            'attempts',
            '0',
        );
        expect(transaction.expire).toHaveBeenCalledWith(
            'kinshield:core:auth:email-verification-otp:subject-digest',
            600,
        );
    });

    it('should fail closed when Redis cannot apply the OTP TTL', async () => {
        // GIVEN: Redis báo lệnh EXPIRE lỗi trong EXEC.
        const transaction = {
            hset: vi.fn().mockReturnThis(),
            expire: vi.fn().mockReturnThis(),
            exec: vi.fn().mockResolvedValue([
                [null, 1],
                [new Error('expire failed'), null],
            ]),
        };
        const target = createStore({ multi: vi.fn(() => transaction) });

        // WHEN: Application cố ghi OTP.
        const operation = target.issue('subject-digest', 'code-digest', 600);

        // THEN: Không coi mã lưu thiếu TTL là hợp lệ để gửi email.
        await expect(operation).rejects.toThrow(
            'Could not store email verification OTP',
        );
    });

    it('should map atomic consumption outcomes to stable application results', async () => {
        // GIVEN: Redis Lua trả success, invalid/expired và locked result lần lượt.
        const client = {
            eval: vi
                .fn()
                .mockResolvedValueOnce(1)
                .mockResolvedValueOnce(0)
                .mockResolvedValueOnce(-1),
        };
        const target = createStore(client);

        // WHEN: Tiêu thụ ba OTP state khác nhau.
        const results = await Promise.all([
            target.consume('subject-digest', 'digest-1', 5),
            target.consume('subject-digest', 'digest-2', 5),
            target.consume('subject-digest', 'digest-3', 5),
        ]);

        // THEN: Caller chỉ nhận trạng thái nghiệp vụ, không nhận dữ liệu nội bộ Redis.
        expect(results).toEqual(['verified', 'invalid', 'locked']);
        expect(client.eval).toHaveBeenCalledTimes(3);
        expect(client.eval).toHaveBeenCalledWith(
            expect.stringContaining("redis.call('DEL', KEYS[1])"),
            1,
            'kinshield:core:auth:email-verification-otp:subject-digest',
            'digest-1',
            5,
        );
    });
});

// Tạo Redis/config stub để kiểm tra lệnh adapter mà không cần kết nối hạ tầng thật.
function createStore(client: object): RedisEmailVerificationOtpStore {
    const redisConnection = { client } as unknown as RedisConnection;
    const configService = {
        getOrThrow: () => 'kinshield:core',
    } as unknown as ConfigService;
    return new RedisEmailVerificationOtpStore(redisConnection, configService);
}
