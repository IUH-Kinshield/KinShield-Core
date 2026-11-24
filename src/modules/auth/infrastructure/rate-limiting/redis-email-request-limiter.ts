// Giới hạn gửi link theo user/email nhưng giữ định danh riêng tư trong Redis.
import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
    EmailLinkPurpose,
    EmailRequestLimiter,
} from '@/modules/auth/application/ports/email-request-limiter.port.js';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';

const EMAIL_LINK_LIMITS: Record<EmailLinkPurpose, number> = {
    'email-verification': 3,
    'password-reset': 5,
};
const EMAIL_LINK_WINDOW_MS = 60 * 60 * 1000;

const ALLOW_EMAIL_LINK_SCRIPT = `
local current = tonumber(redis.call('GET', KEYS[1]) or '0')
if current >= tonumber(ARGV[2]) then
    return current
end
local count = redis.call('INCR', KEYS[1])
if count == 1 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
return count
`;

// Áp ngân sách theo giờ của tài khoản bên cạnh giới hạn HTTP theo IP.
@Injectable()
export class RedisEmailRequestLimiter implements EmailRequestLimiter {
    private readonly keySecret: string;
    private readonly keyPrefix: string;

    constructor(
        private readonly redisConnection: RedisConnection,
        configService: ConfigService,
    ) {
        this.keySecret = configService.getOrThrow<string>('AUTH_JWT_SECRET');
        this.keyPrefix = configService.getOrThrow<string>('REDIS_KEY_PREFIX');
    }

    // Dùng HMAC của chủ thể để key Redis không làm lộ email hoặc account id.
    async allow(purpose: EmailLinkPurpose, subject: string): Promise<boolean> {
        const digest = createHmac('sha256', this.keySecret)
            .update(`${purpose}:${subject}`)
            .digest('hex');
        const count = await this.redisConnection.client.eval(
            ALLOW_EMAIL_LINK_SCRIPT,
            1,
            `${this.keyPrefix}:auth:email-request:${digest}`,
            EMAIL_LINK_WINDOW_MS,
            EMAIL_LINK_LIMITS[purpose],
        );
        return Number(count) <= EMAIL_LINK_LIMITS[purpose];
    }
}
