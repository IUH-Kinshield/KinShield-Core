// Nối Nest throttle với Redis bằng bộ đếm fixed-window và marker chặn nguyên tử.
import { Injectable } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';

type ThrottlerStorageRecord = {
    totalHits: number;
    timeToExpire: number;
    isBlocked: boolean;
    timeToBlockExpire: number;
};

const INCREMENT_THROTTLE_SCRIPT = `
local blockedFor = redis.call('PTTL', KEYS[2])
if blockedFor > 0 then
    local hits = tonumber(redis.call('GET', KEYS[1]) or '0')
    local windowFor = math.max(redis.call('PTTL', KEYS[1]), 0)
    return { hits, windowFor, 1, blockedFor }
end

local hits = redis.call('INCR', KEYS[1])
if hits == 1 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local windowFor = math.max(redis.call('PTTL', KEYS[1]), 0)
if hits > tonumber(ARGV[2]) then
    redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
    return { hits, windowFor, 1, tonumber(ARGV[3]) }
end
return { hits, windowFor, 0, 0 }
`;

// Lưu giới hạn theo route/IP trong Redis để mọi API replica dùng chung bộ đếm.
@Injectable()
export class RedisThrottlerStorage implements ThrottlerStorage {
    constructor(
        private readonly redisConnection: RedisConnection,
        private readonly keyPrefix: string,
    ) {}

    // Lua chạy tăng đếm, đặt hạn và chặn tạm thời trong cùng một thao tác Redis.
    async increment(
        key: string,
        ttl: number,
        limit: number,
        blockDuration: number,
        throttlerName: string,
    ): Promise<ThrottlerStorageRecord> {
        const counterKey = `${this.keyPrefix}:throttle:${throttlerName}:${key}:hits`;
        const blockedKey = `${this.keyPrefix}:throttle:${throttlerName}:${key}:blocked`;
        const values = (await this.redisConnection.client.eval(
            INCREMENT_THROTTLE_SCRIPT,
            2,
            counterKey,
            blockedKey,
            ttl,
            limit,
            blockDuration,
        )) as Array<number | string>;

        // Redis dùng mili giây cho TTL. Nest đưa hai thời gian còn lại vào header HTTP theo giây.
        // Làm tròn lên để client không thử lại khi cửa sổ chặn còn một phần giây.
        return {
            totalHits: Number(values[0]),
            timeToExpire: Math.max(0, Math.ceil(Number(values[1]) / 1000)),
            isBlocked: Number(values[2]) === 1,
            timeToBlockExpire: Math.max(0, Math.ceil(Number(values[3]) / 1000)),
        };
    }
}
