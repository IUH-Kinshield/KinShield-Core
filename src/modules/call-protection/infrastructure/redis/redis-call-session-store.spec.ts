import { ConfigService } from '@nestjs/config';
import type { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import type { CallSession } from '@/modules/call-protection/application/model/call-protection.types.js';
import {
    CallSessionAlreadyExistsError,
    CallSessionNotFoundError,
    CallSessionRateLimitError,
    CallSessionSequenceError,
} from '@/modules/call-protection/application/errors/call-session.errors.js';
import { RedisCallSessionStore } from './redis-call-session-store.js';

describe('RedisCallSessionStore', () => {
    let client: {
        eval: ReturnType<typeof vi.fn>;
        hgetall: ReturnType<typeof vi.fn>;
        del: ReturnType<typeof vi.fn>;
        ping: ReturnType<typeof vi.fn>;
        disconnect: ReturnType<typeof vi.fn>;
    };
    let store: RedisCallSessionStore;

    beforeEach(() => {
        client = {
            eval: vi.fn(),
            hgetall: vi.fn(),
            del: vi.fn(),
            ping: vi.fn(),
            disconnect: vi.fn(),
        };
        const redisConnection = {
            client: { duplicate: vi.fn(() => client) },
        } as unknown as RedisConnection;
        const configService = new ConfigService({
            REDIS_KEY_PREFIX: 'kinshield:core',
        });
        store = new RedisCallSessionStore(redisConnection, configService);
    });

    it('creates a namespaced session with a bounded expiry', async () => {
        client.eval.mockResolvedValue(1);
        const session = makeSession();

        await store.create(session);

        expect(client.eval).toHaveBeenCalledWith(
            expect.stringContaining('redis.call'),
            2,
            'kinshield:core:call-protection:session:session-id',
            'kinshield:core:call-protection:session:session-id:rate',
            session.id,
            session.familyId,
            session.parentUserId,
            session.parentMembershipId,
            session.nextSequence,
            JSON.stringify(session.history),
            session.hardExpiresAtMs,
        );
    });

    it('rejects duplicate session identifiers', async () => {
        client.eval.mockResolvedValue(0);

        await expect(store.create(makeSession())).rejects.toBeInstanceOf(
            CallSessionAlreadyExistsError,
        );
    });

    it('atomically appends and maps the pre-chunk history', async () => {
        client.eval.mockResolvedValue([
            1,
            '[]',
            '["first"]',
            '1',
            String(Date.now() + 900_000),
            'session-id',
            'family-id',
            'parent-id',
            'membership-id',
        ]);

        await expect(store.append('session-id', 0, 'first')).resolves.toEqual({
            session: expect.objectContaining({
                id: 'session-id',
                familyId: 'family-id',
                parentUserId: 'parent-id',
                parentMembershipId: 'membership-id',
                nextSequence: 1,
                history: ['first'],
            }),
            historyBeforeChunk: [],
        });
        expect(client.eval).toHaveBeenCalledWith(
            expect.stringContaining('ZREMRANGEBYSCORE'),
            2,
            'kinshield:core:call-protection:session:session-id',
            'kinshield:core:call-protection:session:session-id:rate',
            0,
            'first',
            30,
            8,
        );
        expect(client.eval.mock.calls[0][0]).toContain(
            'while #history > tonumber(ARGV[4])',
        );
    });

    it.each([
        [-1, CallSessionNotFoundError],
        [-2, CallSessionSequenceError],
        [-3, CallSessionRateLimitError],
    ])('maps Redis result %i to its application error', async (status, error) => {
        client.eval.mockResolvedValue([status]);

        await expect(
            store.append('session-id', 0, 'chunk'),
        ).rejects.toBeInstanceOf(error);
    });

    it('reads session state and returns null for a missing key', async () => {
        client.hgetall.mockResolvedValueOnce({
            id: 'session-id',
            familyId: 'family-id',
            parentUserId: 'parent-id',
            parentMembershipId: 'membership-id',
            nextSequence: '1',
            history: '["first"]',
            hardExpiresAtMs: String(Date.now() + 900_000),
        });
        client.hgetall.mockResolvedValueOnce({});

        await expect(store.get('session-id')).resolves.toMatchObject({
            id: 'session-id',
            nextSequence: 1,
            history: ['first'],
        });
        await expect(store.get('missing')).resolves.toBeNull();
    });

    it('deletes the session and its rate-window key on stop', async () => {
        client.del.mockResolvedValue(2);

        await store.stop('session-id');

        expect(client.del).toHaveBeenCalledWith(
            'kinshield:core:call-protection:session:session-id',
            'kinshield:core:call-protection:session:session-id:rate',
        );
    });

    it('pings and closes its duplicated Redis client with the module lifecycle', async () => {
        await store.onModuleInit();
        await store.onModuleDestroy();

        expect(client.ping).toHaveBeenCalledOnce();
        expect(client.disconnect).toHaveBeenCalledOnce();
    });
});

function makeSession(): CallSession {
    return {
        id: 'session-id',
        familyId: 'family-id',
        parentUserId: 'parent-id',
        parentMembershipId: 'membership-id',
        nextSequence: 0,
        history: [],
        hardExpiresAtMs: Date.now() + 900_000,
    };
}
