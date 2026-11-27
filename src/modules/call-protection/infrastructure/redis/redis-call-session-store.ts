import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import {
    CallSessionAlreadyExistsError,
    CallSessionExpiredError,
    CallSessionNotFoundError,
    CallSessionRateLimitError,
    CallSessionSequenceError,
    CallSessionStateError,
} from '@/modules/call-protection/application/errors/call-session.errors.js';
import type {
    AppendedCallChunk,
    CallSession,
} from '@/modules/call-protection/application/model/call-protection.types.js';
import type { CallSessionStore } from '@/modules/call-protection/application/ports/call-session-store.js';

const SESSION_TTL_SECONDS = 900;
const MAX_CHUNKS_PER_MINUTE = 30;
const MAX_HISTORY_SEGMENTS = 8;

const CREATE_SESSION_SCRIPT = `
if redis.call('EXISTS', KEYS[1]) == 1 then
    return 0
end

local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local expiresAtMs = tonumber(ARGV[7])
local ttl = math.min(
    ${SESSION_TTL_SECONDS},
    math.floor((expiresAtMs - now) / 1000)
)
if not ttl or ttl < 1 then
    return -1
end

redis.call(
    'HSET',
    KEYS[1],
    'id', ARGV[1],
    'familyId', ARGV[2],
    'parentUserId', ARGV[3],
    'parentMembershipId', ARGV[4],
    'nextSequence', ARGV[5],
    'history', ARGV[6],
    'hardExpiresAtMs', ARGV[7]
)
redis.call('EXPIRE', KEYS[1], ttl)
return 1
`;

const APPEND_CHUNK_SCRIPT = `
if not redis.call('HGET', KEYS[1], 'id') then
    return {-1}
end

local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local expiresAtMs = tonumber(redis.call('HGET', KEYS[1], 'hardExpiresAtMs'))
if not expiresAtMs or expiresAtMs <= now then
    redis.call('DEL', KEYS[1], KEYS[2])
    return {-1}
end

local expectedSequence = tonumber(redis.call('HGET', KEYS[1], 'nextSequence'))
if tonumber(ARGV[1]) ~= expectedSequence then
    return {-2}
end

redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now - 60000)
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[3]) then
    return {-3}
end

local historyBefore = redis.call('HGET', KEYS[1], 'history') or '[]'
local history = cjson.decode(historyBefore)
table.insert(history, ARGV[2])
while #history > tonumber(ARGV[4]) do
    table.remove(history, 1)
end

local nextSequence = expectedSequence + 1
local remainingSeconds = math.floor((expiresAtMs - now) / 1000)
if remainingSeconds < 1 then
    redis.call('DEL', KEYS[1], KEYS[2])
    return {-1}
end

redis.call(
    'HSET',
    KEYS[1],
    'nextSequence', nextSequence,
    'history', cjson.encode(history)
)
redis.call('EXPIRE', KEYS[1], remainingSeconds)
redis.call('ZADD', KEYS[2], now, ARGV[1])
redis.call('EXPIRE', KEYS[2], remainingSeconds)

return {
    1,
    historyBefore,
    cjson.encode(history),
    tostring(nextSequence),
    tostring(expiresAtMs),
    redis.call('HGET', KEYS[1], 'id'),
    redis.call('HGET', KEYS[1], 'familyId'),
    redis.call('HGET', KEYS[1], 'parentUserId'),
    redis.call('HGET', KEYS[1], 'parentMembershipId')
}
`;

@Injectable()
export class RedisCallSessionStore
    implements CallSessionStore, OnModuleInit, OnModuleDestroy
{
    private readonly client: Redis;
    private readonly keyPrefix: string;

    constructor(
        redisConnection: RedisConnection,
        configService: ConfigService,
    ) {
        this.client = redisConnection.client.duplicate();
        this.keyPrefix = `${configService.getOrThrow<string>('REDIS_KEY_PREFIX')}:call-protection:session`;
    }

    async onModuleInit(): Promise<void> {
        await this.client.ping();
    }

    async onModuleDestroy(): Promise<void> {
        this.client.disconnect();
    }

    async create(session: CallSession): Promise<void> {
        const now = Date.now();
        const hardExpiresAtMs = Math.min(
            session.hardExpiresAtMs,
            now + SESSION_TTL_SECONDS * 1000,
        );
        if (
            !Number.isInteger(session.nextSequence) ||
            session.nextSequence < 0 ||
            session.history.length > MAX_HISTORY_SEGMENTS ||
            session.history.some((segment) => typeof segment !== 'string')
        ) {
            throw new CallSessionStateError();
        }
        if (hardExpiresAtMs <= now) {
            throw new CallSessionExpiredError();
        }

        const key = this.sessionKey(session.id);
        const result = Number(
            await this.client.eval(
                CREATE_SESSION_SCRIPT,
                2,
                key,
                this.rateKey(session.id),
                session.id,
                session.familyId,
                session.parentUserId,
                session.parentMembershipId,
                session.nextSequence,
                JSON.stringify(session.history),
                hardExpiresAtMs,
            ),
        );
        if (result === 0) {
            throw new CallSessionAlreadyExistsError();
        }
        if (result !== 1) {
            throw new CallSessionExpiredError();
        }
    }

    async append(
        sessionId: string,
        sequence: number,
        chunk: string,
    ): Promise<AppendedCallChunk> {
        if (!Number.isSafeInteger(sequence) || sequence < 0) {
            throw new CallSessionSequenceError();
        }
        if (typeof chunk !== 'string') {
            throw new CallSessionStateError();
        }

        const result = await this.client.eval(
            APPEND_CHUNK_SCRIPT,
            2,
            this.sessionKey(sessionId),
            this.rateKey(sessionId),
            sequence,
            chunk,
            MAX_CHUNKS_PER_MINUTE,
            MAX_HISTORY_SEGMENTS,
        );

        if (!Array.isArray(result) || result.length < 1) {
            throw new CallSessionStateError();
        }

        const status = Number(result[0]);
        if (status === -1) {
            throw new CallSessionNotFoundError();
        }
        if (status === -2) {
            throw new CallSessionSequenceError();
        }
        if (status === -3) {
            throw new CallSessionRateLimitError();
        }
        if (status !== 1 || result.length !== 9) {
            throw new CallSessionStateError();
        }

        return {
            session: {
                id: readString(result[5]),
                familyId: readString(result[6]),
                parentUserId: readString(result[7]),
                parentMembershipId: readString(result[8]),
                nextSequence: readInteger(result[3]),
                history: readHistory(result[2]),
                hardExpiresAtMs: readInteger(result[4]),
            },
            historyBeforeChunk: readHistory(result[1]),
        };
    }

    async get(sessionId: string): Promise<CallSession | null> {
        const fields = await this.client.hgetall(this.sessionKey(sessionId));
        if (Object.keys(fields).length === 0) {
            return null;
        }

        const session: CallSession = {
            id: readString(fields.id),
            familyId: readString(fields.familyId),
            parentUserId: readString(fields.parentUserId),
            parentMembershipId: readString(fields.parentMembershipId),
            nextSequence: readInteger(fields.nextSequence),
            history: readHistory(fields.history),
            hardExpiresAtMs: readInteger(fields.hardExpiresAtMs),
        };
        if (session.hardExpiresAtMs <= Date.now()) {
            await this.stop(sessionId);
            return null;
        }
        return session;
    }

    async stop(sessionId: string): Promise<void> {
        await this.client.del(
            this.sessionKey(sessionId),
            this.rateKey(sessionId),
        );
    }

    private sessionKey(sessionId: string): string {
        return `${this.keyPrefix}:${sessionId}`;
    }

    private rateKey(sessionId: string): string {
        return `${this.sessionKey(sessionId)}:rate`;
    }
}

function readString(value: unknown): string {
    if (typeof value !== 'string') {
        throw new CallSessionStateError();
    }
    return value;
}

function readInteger(value: unknown): number {
    if (
        typeof value !== 'number' &&
        (typeof value !== 'string' || value.trim() === '')
    ) {
        throw new CallSessionStateError();
    }
    const number = Number(value);
    if (!Number.isSafeInteger(number)) {
        throw new CallSessionStateError();
    }
    return number;
}

function readHistory(value: unknown): string[] {
    let history: unknown;
    try {
        history = JSON.parse(readString(value));
    } catch {
        throw new CallSessionStateError();
    }
    if (
        !Array.isArray(history) ||
        history.length > MAX_HISTORY_SEGMENTS ||
        history.some((segment) => typeof segment !== 'string')
    ) {
        throw new CallSessionStateError();
    }
    return history;
}
