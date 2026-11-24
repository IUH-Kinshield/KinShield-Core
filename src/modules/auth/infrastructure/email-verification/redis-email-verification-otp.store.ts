// Lưu digest OTP trong Redis, áp TTL và giới hạn thử mã bằng một Lua operation nguyên tử.
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import type {
    EmailVerificationOtpResult,
    EmailVerificationOtpStore,
} from '@/modules/auth/application/ports/email-verification-otp.store.js';

const CONSUME_OTP_SCRIPT = `
local storedDigest = redis.call('HGET', KEYS[1], 'digest')
if not storedDigest then
    return 0
end

local attempts = tonumber(redis.call('HGET', KEYS[1], 'attempts') or '0')
if attempts >= tonumber(ARGV[2]) then
    redis.call('DEL', KEYS[1])
    return -1
end

if storedDigest == ARGV[1] then
    redis.call('DEL', KEYS[1])
    return 1
end

attempts = attempts + 1
if attempts >= tonumber(ARGV[2]) then
    redis.call('DEL', KEYS[1])
    return -1
end

redis.call('HSET', KEYS[1], 'attempts', attempts)
return 0
`;

// Tách key OTP theo prefix Core để không đụng cache hay phiên của service khác.
@Injectable()
export class RedisEmailVerificationOtpStore implements EmailVerificationOtpStore {
    private readonly keyPrefix: string;

    constructor(
        private readonly redisConnection: RedisConnection,
        configService: ConfigService,
    ) {
        this.keyPrefix = configService.getOrThrow<string>('REDIS_KEY_PREFIX');
    }

    // Ghi digest cùng bộ đếm sai trong một hash; ghi lại hash sẽ làm mới TTL của mã vừa gửi.
    async issue(
        subjectDigest: string,
        codeDigest: string,
        ttlSeconds: number,
    ): Promise<void> {
        const key = this.key(subjectDigest);
        const result = await this.redisConnection.client
            .multi()
            .hset(key, 'digest', codeDigest, 'attempts', '0')
            .expire(key, ttlSeconds)
            .exec();
        // MULTI có thể trả lỗi từng lệnh dù EXEC đã chạy; không gửi mã nếu TTL chưa được áp dụng.
        if (!result || result.some(([error]) => error !== null)) {
            throw new Error('Could not store email verification OTP');
        }
    }

    // Lua bảo đảm mã chỉ được nhận một lần và các lần đoán sai không vượt ngân sách đồng thời.
    async consume(
        subjectDigest: string,
        codeDigest: string,
        maxAttempts: number,
    ): Promise<EmailVerificationOtpResult> {
        const result = Number(
            await this.redisConnection.client.eval(
                CONSUME_OTP_SCRIPT,
                1,
                this.key(subjectDigest),
                codeDigest,
                maxAttempts,
            ),
        );

        if (result === 1) {
            return 'verified';
        }
        if (result === -1) {
            return 'locked';
        }
        return 'invalid';
    }

    // HMAC subject đã được application tạo; email và user id không xuất hiện trong tên key.
    private key(subjectDigest: string): string {
        return `${this.keyPrefix}:auth:email-verification-otp:${subjectDigest}`;
    }
}
