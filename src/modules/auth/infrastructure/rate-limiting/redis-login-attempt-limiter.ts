// Giới hạn số lần đoán password theo email chuẩn hóa giữa các API replica mà không lưu PII thô trong key Redis.
import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { LoginAttemptLimiter } from '@/modules/auth/application/ports/login-attempt-limiter.port.js';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';

const MAX_LOGIN_ATTEMPTS = 10;
const LOGIN_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;

const CONSUME_LOGIN_ATTEMPT_SCRIPT = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current >= tonumber(ARGV[1]) then
    return current
end
local next = redis.call('INCR', KEYS[1])
if next == 1 then
    redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return next
`;

// Áp giới hạn password theo tài khoản ngoài giới hạn HTTP theo IP.
@Injectable()
export class RedisLoginAttemptLimiter implements LoginAttemptLimiter {
    private readonly keySecret: string;
    private readonly keyPrefix: string;

    constructor(
        private readonly redisConnection: RedisConnection,
        configService: ConfigService,
    ) {
        this.keySecret = configService.getOrThrow<string>('AUTH_JWT_SECRET');
        this.keyPrefix = configService.getOrThrow<string>('REDIS_KEY_PREFIX');
    }

    // Tăng bộ đếm mỗi lần thử; chỉ lần xác thực thành công sau đó mới xóa bộ đếm.
    async consume(email: string): Promise<boolean> {
        const key = this.keyFor(email);
        const attempts = await this.redisConnection.client.eval(
            CONSUME_LOGIN_ATTEMPT_SCRIPT,
            1,
            key,
            MAX_LOGIN_ATTEMPTS,
            LOGIN_ATTEMPT_WINDOW_MS,
        );
        return Number(attempts) <= MAX_LOGIN_ATTEMPTS;
    }

    // Xóa bộ đếm sau khi password được xác thực đúng.
    async reset(email: string): Promise<void> {
        await this.redisConnection.client.del(this.keyFor(email));
    }

    // HMAC không cho lộ email hoặc dò ngược email từ tên key Redis.
    private keyFor(email: string): string {
        const digest = createHmac('sha256', this.keySecret)
            .update(email)
            .digest('hex');
        return `${this.keyPrefix}:auth:login-attempts:${digest}`;
    }
}
