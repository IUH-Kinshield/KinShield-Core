// P04: Kiểm tra deadline, gián đoạn và restart bằng HTTP, PostgreSQL và Redis của LocalStack.
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import request, { type Test as HttpTest } from 'supertest';
import { DataSource, type QueryRunner } from 'typeorm';
import { postgresDataSourceOptions } from '@/database/config/typeorm-options.js';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import type {
    CoSignAction,
    CoSignStatus,
} from '@/modules/co-sign/application/model/co-sign.types.js';
import {
    CO_SIGN_EXPIRATION_REPOSITORY,
    type CoSignExpirationRepository,
} from '@/modules/co-sign/application/ports/co-sign-expiration.repository.js';
import {
    CO_SIGN_UPDATE_PUBLISHER,
    type CoSignUpdate,
    type CoSignUpdatePublisher,
} from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import {
    CO_SIGN_EXPIRATION_OPTIONS,
    CoSignExpirationService,
} from '@/modules/co-sign/application/services/co-sign-expiration.service.js';
import { RedisCoSignPendingCache } from '@/modules/co-sign/infrastructure/cache/redis-co-sign-pending-cache.js';
import {
    clearAuthE2EState,
    createAuthE2EApplication,
    createAuthEmailCapture,
    type AuthE2EApplication,
} from '../helpers/auth-e2e.helper.js';
import { startLocalTcpOutageRelay } from '../helpers/local-tcp-outage.helper.js';

const e2eDatabase = 'kinshield_core_auth_e2e';
const families = '/api/families';
const lockTables = { family: 'families', request: 'co_sign_requests' } as const;
type Account = { id: string; token: string };
type ObservedUpdate = CoSignUpdate & {
    databaseStatus: CoSignStatus | null;
    auditVersion: number | null;
};
type TimedRequest = {
    id: string;
    createdAt: string;
    expiresAt: string;
    serverNow: string;
};

describe('Co-Sign expiration and recovery (e2e)', () => {
    const updates: ObservedUpdate[] = [];
    let inspector: DataSource;
    let context: AuthE2EApplication | undefined;
    let api: ReturnType<typeof request>;
    let parent: Account;
    let guardian: Account;
    let outsider: Account;
    let familyId: string;
    let base: string;
    let redisPrefix: string;

    // Đọc bằng pool riêng để xác nhận trạng thái và audit đã commit trước khi publisher được gọi.
    const publisher: CoSignUpdatePublisher = {
        // Suite quan sát trạng thái đã commit, không tạo thiết bị realtime.
        disconnectMembership() {},
        async publish(update) {
            const [persisted] = await inspector.query<
                { status: CoSignStatus; auditVersion: number }[]
            >(
                `SELECT request.status, event.request_version AS "auditVersion"
                FROM co_sign_requests request
                LEFT JOIN co_sign_audit_events event ON event.request_id = request.id
                    AND event.request_version = $2
                WHERE request.id = $1`,
                [update.requestId, update.version],
            );
            updates.push({
                ...update,
                databaseStatus: persisted?.status ?? null,
                auditVersion: persisted?.auditVersion ?? null,
            });
        },
    };

    // Khởi động Nest với adapter thật. Ca gián đoạn chỉ thay địa chỉ kết nối của app test.
    async function boot(
        intervalMs = 0,
        database?: DataSource,
        redis?: RedisConnection,
    ): Promise<AuthE2EApplication> {
        const result = await createAuthE2EApplication(
            createAuthEmailCapture(),
            (builder) => {
                builder
                    .overrideProvider(CO_SIGN_EXPIRATION_OPTIONS)
                    .useValue({ intervalMs, batchSize: 50 });
                builder
                    .overrideProvider(CO_SIGN_UPDATE_PUBLISHER)
                    .useValue(publisher);
                if (database)
                    builder.overrideProvider(DataSource).useValue(database);
                if (redis)
                    builder.overrideProvider(RedisConnection).useValue(redis);
            },
        );
        context = result;
        await result.app.listen(0, '127.0.0.1');
        api = request(result.app.getHttpServer());
        await expect
            .poll(() => result.app.get(RedisCoSignPendingCache).client.status, {
                timeout: 3_000,
            })
            .toBe('ready');
        return result;
    }

    // Đóng worker, pool và Redis của instance hiện tại trước khi khởi động instance kế tiếp.
    async function shutdown(): Promise<void> {
        const running = context;
        context = undefined;
        await running?.app.close();
    }

    // Tạo danh tính thật qua native auth của Core, với mail fixture.
    async function register(name: string): Promise<Account> {
        const { body } = await api
            .post('/api/auth/native/register')
            .send({
                email: `co-sign-expiry-${randomUUID()}@example.test`,
                displayName: name,
                password: 'Synthetic Phase 04 passphrase 47',
            })
            .expect(201);
        return { id: body.user.id, token: body.accessToken };
    }

    // Tạo một giao dịch mô phỏng đạt ngưỡng và kiểm tra deadline giờ DB trước khi thay fixture.
    async function open(): Promise<TimedRequest> {
        const { body } = await api
            .post(base)
            .auth(parent.token, { type: 'bearer' })
            .set('Idempotency-Key', randomUUID())
            .send({
                transactionId: randomUUID(),
                amountVnd: 5_000_000,
                recipientRef: randomUUID(),
                recipientLabel: 'Người nhận demo',
                recipientKnown: false,
            })
            .expect(201);
        const record = body as TimedRequest;
        expect(
            Date.parse(record.expiresAt) - Date.parse(record.createdAt),
        ).toBe(180_000);
        expect(record.createdAt).toBe(record.serverNow);
        return record;
    }

    // Toàn bộ request chạy qua route HTTP và quyền token thật.
    function decision(
        id: string,
        action: CoSignAction = 'APPROVE',
        actor = guardian,
    ): HttpTest {
        return api
            .put(`${base}/${id}/decision`)
            .auth(actor.token, { type: 'bearer' })
            .send({ action });
    }

    // GET của PARENT đối chiếu cả người tạo và deadline từ PostgreSQL.
    function read(id: string, actor = parent): HttpTest {
        return api.get(`${base}/${id}`).auth(actor.token, { type: 'bearer' });
    }

    // Thay đổi mốc thời gian chỉ ở DB test, giữ quan hệ 180 giây và CHECK của trạng thái cuối.
    async function setDeadline(id: string, remainingMs: number): Promise<Date> {
        const [updated] = await inspector.query<{ expiresAt: Date }[]>(
            `WITH fixture AS (
                SELECT clock_timestamp() + $2::integer * interval '1 millisecond' AS deadline
            ), changed AS (
                UPDATE co_sign_requests AS request
                SET expires_at = fixture.deadline, created_at = fixture.deadline - interval '180 seconds',
                    decided_at = CASE WHEN request.status IN ('APPROVED', 'BLOCKED', 'CANCELLED')
                        THEN fixture.deadline - interval '1 second' ELSE request.decided_at END
                FROM fixture WHERE request.id = $1
                RETURNING request.expires_at AS "expiresAt"
            ) SELECT "expiresAt" FROM changed`,
            [id, remainingMs],
        );
        return updated.expiresAt;
    }

    // Poll giờ DB thật để biết mốc hạn, tránh phụ thuộc đồng hồ của máy chạy Vitest.
    async function isDue(deadline: Date): Promise<boolean> {
        const [row] = await inspector.query<{ due: boolean }[]>(
            'SELECT clock_timestamp() >= $1::timestamptz AS due',
            [deadline],
        );
        return row.due;
    }

    // Giữ hàng family hoặc request ở connection độc lập rồi nhả khóa khi kết thúc fixture.
    async function withLockedRow<T>(
        kind: keyof typeof lockTables,
        id: string,
        run: (holder: QueryRunner, backend: number) => Promise<T>,
    ): Promise<T> {
        const holder = inspector.createQueryRunner();
        try {
            await holder.startTransaction();
            await holder.query(
                `SELECT id FROM ${lockTables[kind]} WHERE id = $1 FOR UPDATE`,
                [id],
            );
            const [{ pid }] = await holder.manager.query<{ pid: number }[]>(
                'SELECT pg_backend_pid() AS pid',
            );
            return await run(holder, pid);
        } finally {
            try {
                if (holder.isTransactionActive)
                    await holder.rollbackTransaction();
            } finally {
                await holder.release();
            }
        }
    }

    // Xác nhận PUT đã qua auth và đang thực sự đợi kết nối giữ hàng.
    async function waitForRequestBlocked(backend: number): Promise<void> {
        await expect
            .poll(
                async () => {
                    const [row] = await inspector.query<{ blocked: boolean }[]>(
                        `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                    WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))
                ) AS blocked`,
                        [backend],
                    );
                    return row.blocked;
                },
                { timeout: 4_000 },
            )
            .toBe(true);
    }

    // Bắt đầu HTTP ngay, với deadline hữu hạn nếu fixture khóa không chạy đúng.
    function startDecision(id: string) {
        const pending = Promise.resolve(
            decision(id).timeout({ deadline: 12_000 }),
        );
        void pending.catch(() => undefined);
        return pending;
    }

    // Đọc trực tiếp trạng thái và audit để kiểm tra side effect bên cạnh response.
    function persisted(id: string) {
        return inspector.query<
            {
                status: CoSignStatus;
                version: number;
                decided_by_user_id: string | null;
            }[]
        >(
            'SELECT status, version, decided_by_user_id FROM co_sign_requests WHERE id = $1',
            [id],
        );
    }

    // Một audit cho mỗi version cho phép phát hiện số lần chuyển trạng thái vượt dự kiến.
    function audit(id: string) {
        return inspector.query<
            {
                status: CoSignStatus;
                request_version: number;
                actor_user_id: string | null;
            }[]
        >(
            'SELECT status, request_version, actor_user_id FROM co_sign_audit_events WHERE request_id = $1 ORDER BY request_version',
            [id],
        );
    }

    // Xây key từ đúng namespace của runner, không tìm hoặc dọn key ngoài Co-Sign.
    function pendingKey(id: string): string {
        return `${redisPrefix}:co-sign:pending:${id}`;
    }

    // Chặn database/Redis ngoài LocalStack trước khi mở các pool và chạy cleanup.
    beforeAll(async () => {
        const database = new URL(process.env.DATABASE_URL ?? '');
        const redis = new URL(process.env.REDIS_URL ?? '');
        const hosts = ['localhost', '127.0.0.1', '[::1]'];
        redisPrefix = process.env.REDIS_KEY_PREFIX ?? '';
        if (
            !hosts.includes(database.hostname) ||
            database.pathname !== `/${e2eDatabase}` ||
            !hosts.includes(redis.hostname) ||
            !redisPrefix.endsWith(':auth-e2e')
        ) {
            throw new Error(
                'Phase 04 requires the isolated LocalStack test runner',
            );
        }
        inspector = await new DataSource({
            ...postgresDataSourceOptions,
            synchronize: false,
        }).initialize();
    });

    // Mỗi ca có ba tài khoản và family thật, dùng đúng hạ tầng và vùng dữ liệu E2E.
    beforeEach(async () => {
        updates.length = 0;
        const app = await boot();
        await inspector.query('TRUNCATE TABLE families CASCADE');
        await clearAuthE2EState(app.dataSource, app.redis, app.emails);
        parent = await register('Parent A');
        guardian = await register('Guardian B');
        outsider = await register('Outsider C');
        const { body: family } = await api
            .post(families)
            .auth(parent.token, { type: 'bearer' })
            .send({ name: 'Co-Sign Phase 04' })
            .expect(201);
        familyId = family.id;
        base = `${families}/${familyId}/co-sign-requests`;
        const { body: invitation } = await api
            .post(`${families}/${family.id}/invitations`)
            .auth(parent.token, { type: 'bearer' })
            .expect(201);
        await api
            .post(`${families}/invitations/accept`)
            .auth(guardian.token, { type: 'bearer' })
            .send({ code: invitation.code })
            .expect(200);
    });

    afterEach(shutdown);

    // Đóng pool quan sát sau khi instance cuối cùng đã dừng.
    afterAll(async () => {
        if (inspector?.isInitialized) await inspector.destroy();
    });

    // P04-01: Mốc HTTP là UTC, cho phép trước hạn và từ chối ở sau hạn với một audit.
    it('uses a 180 second database deadline and rejects decisions after it', async () => {
        const active = await open();
        await decision(active.id)
            .expect(200)
            .expect(({ body }) => expect(body.status).toBe('APPROVED'));
        const expired = await open();
        const deadline = await setDeadline(expired.id, -50);
        await decision(expired.id)
            .expect(409)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    code: 'CO_SIGN_EXPIRED',
                    current: {
                        status: 'EXPIRED',
                        expiresAt: deadline.toISOString(),
                    },
                });
            });
        expect(await audit(expired.id)).toEqual([
            {
                status: 'PENDING_REVIEW',
                request_version: 1,
                actor_user_id: parent.id,
            },
            { status: 'EXPIRED', request_version: 2, actor_user_id: null },
        ]);
    });

    // P04-02: Cả hai khóa có thể kéo PUT qua deadline. Xác nhận điểm chờ bằng PostgreSQL.
    it.each(['family', 'request'] as const)(
        'rejects a decision when its %s row lock is released after the deadline',
        async (locked) => {
            const { id } = await open();
            const deadline = await setDeadline(id, 3_500);
            await withLockedRow(
                locked,
                locked === 'family' ? familyId : id,
                async (holder, backend) => {
                    const pending = startDecision(id);
                    await waitForRequestBlocked(backend);
                    // Giữ nguyên deadline khi PUT đã chờ trước hạn, rồi nhả khi giờ DB qua mốc.
                    expect(await isDue(deadline)).toBe(false);
                    expect(await audit(id)).toHaveLength(1);
                    await expect
                        .poll(() => isDue(deadline), { timeout: 5_000 })
                        .toBe(true);
                    await holder.commitTransaction();
                    const denied = await pending;
                    expect(denied.status).toBe(409);
                    expect(denied.body).toMatchObject({
                        code: 'CO_SIGN_EXPIRED',
                        current: {
                            status: 'EXPIRED',
                            expiresAt: deadline.toISOString(),
                        },
                    });
                },
            );
            expect(await audit(id)).toEqual([
                {
                    status: 'PENDING_REVIEW',
                    request_version: 1,
                    actor_user_id: parent.id,
                },
                { status: 'EXPIRED', request_version: 2, actor_user_id: null },
            ]);
        },
    );

    // P04-03: Cho PUT tranh chấp trực tiếp với lô hết hạn thay vì chỉ thử riêng từng tiến trình.
    it('shares one terminal audit between an expired HTTP decision and the worker', async () => {
        const { id } = await open();
        await setDeadline(id, -50);
        const worker = context!.app.get(CoSignExpirationService);
        const [denied] = await Promise.all([decision(id), worker.runBatch()]);
        expect(denied.status).toBe(409);
        expect(denied.body).toMatchObject({
            code: 'CO_SIGN_EXPIRED',
            current: { status: 'EXPIRED', version: 2 },
        });
        expect(await audit(id)).toMatchObject([
            { status: 'PENDING_REVIEW' },
            { status: 'EXPIRED' },
        ]);
        expect(
            updates.filter(
                ({ requestId, status }) =>
                    requestId === id && status === 'EXPIRED',
            ),
        ).toHaveLength(1);
    });

    // P04-03: GET thấy quá hạn trước worker, nhiều lô song song và PUT chỉ ghi một kết quả.
    it('exposes overdue status while the worker is delayed and expires only once under contention', async () => {
        const { id } = await open();
        await setDeadline(id, -50);
        await read(id)
            .expect(200)
            .expect(({ body }) => expect(body.status).toBe('EXPIRED'));
        expect(await persisted(id)).toMatchObject([
            { status: 'PENDING_REVIEW', version: 1 },
        ]);
        expect(await audit(id)).toHaveLength(1);

        const worker = context!.app.get(CoSignExpirationService);
        const [first, second] = await Promise.all([
            worker.runBatch(),
            worker.runBatch(),
        ]);
        expect(first.expired + second.expired).toBe(1);
        await decision(id).expect(409);
        expect(await worker.runBatch()).toEqual({
            scanned: 0,
            expired: 0,
            failed: 0,
        });
        expect(await persisted(id)).toMatchObject([
            { status: 'EXPIRED', version: 2, decided_by_user_id: null },
        ]);
        expect(await audit(id)).toHaveLength(2);
        expect(
            updates.filter(({ requestId }) => requestId === id),
        ).toMatchObject([
            {
                status: 'PENDING_REVIEW',
                databaseStatus: 'PENDING_REVIEW',
                auditVersion: 1,
            },
            { status: 'EXPIRED', databaseStatus: 'EXPIRED', auditVersion: 2 },
        ]);
    });

    // P04-03: Worker bỏ qua hàng đang giữ để không chặn request/worker khác, rồi xử lý ở lô sau.
    it('skips locked rows and safely resumes the next expiry batch', async () => {
        const { id } = await open();
        await setDeadline(id, -50);
        const worker = context!.app.get(CoSignExpirationService);
        await withLockedRow('request', id, async () => {
            await expect(worker.runBatch()).resolves.toEqual({
                scanned: 1,
                expired: 0,
                failed: 0,
            });
        });
        await expect(worker.runBatch()).resolves.toEqual({
            scanned: 1,
            expired: 1,
            failed: 0,
        });
        expect(await audit(id)).toHaveLength(2);
    });

    // P04-04: Xóa key thật, đọc lại bằng DB và kiểm tra Redis giữ hạn gốc đến từng mili giây.
    it('rehydrates missing Redis metadata with the original PostgreSQL deadline', async () => {
        const { id, expiresAt } = await open();
        const client = context!.redis.client;
        const key = pendingKey(id);
        expect(await client.pexpiretime(key)).toBe(Date.parse(expiresAt));
        await expect(client.del(key)).resolves.toBe(1);
        await read(id)
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    expiresAt,
                    createdBy: parent.id,
                    status: 'PENDING_REVIEW',
                });
            });
        expect(JSON.parse((await client.get(key)) ?? 'null')).toEqual({
            requestId: id,
            familyId,
            version: 1,
            expiresAt,
        });
        expect(await client.pexpiretime(key)).toBe(Date.parse(expiresAt));
        expect(await client.pttl(key)).toBeGreaterThan(0);
        await setDeadline(id, -50);
        await client.del(key);
        await read(id)
            .expect(200)
            .expect(({ body }) => expect(body.status).toBe('EXPIRED'));
        expect(await client.exists(key)).toBe(0);
    });

    // P04-04/06: Lỗi socket cache không cản DB, còn mất Redis của auth phải trả lỗi thử lại.
    it('continues without the cache socket and fails closed without auth Redis', async () => {
        const { id, expiresAt } = await open();
        const app = context!;
        const cache = app.app.get(RedisCoSignPendingCache).client;
        await app.redis.client.del(pendingKey(id));
        cache.disconnect();
        try {
            await read(id)
                .expect(200)
                .expect(({ body }) => expect(body.expiresAt).toBe(expiresAt));
            expect(await app.redis.client.exists(pendingKey(id))).toBe(0);
            app.redis.client.disconnect();
            await decision(id)
                .expect(503)
                .expect('Retry-After', '1')
                .expect(({ body }) => {
                    expect(body.code).toBe('AUTH_RATE_LIMIT_UNAVAILABLE');
                });
            expect(await persisted(id)).toMatchObject([
                { status: 'PENDING_REVIEW', version: 1 },
            ]);
            await app.redis.client.connect();
            await decision(id)
                .expect(200)
                .expect(({ body }) => expect(body.status).toBe('APPROVED'));
            const overdue = await open();
            await setDeadline(overdue.id, -50);
            await expect(
                app.app.get(CoSignExpirationService).runBatch(),
            ).resolves.toEqual({
                scanned: 1,
                expired: 1,
                failed: 0,
            });
        } finally {
            if (app.redis.client.status !== 'ready')
                await app.redis.client.connect();
            await cache.connect();
        }
        expect(await audit(id)).toHaveLength(2);
    });

    // P04-05: Cố định một deadline fixture trước khi tắt, giữ cùng mốc ở cả ba instance Nest.
    // Khi app tắt, đợi đồng hồ DB qua hạn để chứng minh worker mới xử lý tồn đọng.
    it('preserves one deadline across restarts and catches up after downtime', async () => {
        const { id } = await open();
        const deadline = await setDeadline(id, 5_000);
        const expiresAt = deadline.toISOString();
        await context!.redis.client.del(pendingKey(id));
        await read(id).expect(200);
        await shutdown();
        await boot(50);
        await read(id)
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    expiresAt,
                    status: 'PENDING_REVIEW',
                    createdBy: parent.id,
                });
            });
        expect(await audit(id)).toHaveLength(1);
        await shutdown();
        await expect.poll(() => isDue(deadline), { timeout: 7_000 }).toBe(true);
        expect(await persisted(id)).toMatchObject([
            { status: 'PENDING_REVIEW', version: 1 },
        ]);
        expect(await audit(id)).toHaveLength(1);
        await boot(50);
        await expect
            .poll(() => persisted(id), { timeout: 5_000 })
            .toMatchObject([
                { status: 'EXPIRED', version: 2, decided_by_user_id: null },
            ]);
        await read(id)
            .expect(200)
            .expect(({ body }) =>
                expect(body).toMatchObject({
                    status: 'EXPIRED',
                    expiresAt,
                }),
            );
        await expect
            .poll(() => context!.redis.client.exists(pendingKey(id)))
            .toBe(0);
        expect(await audit(id)).toHaveLength(2);
        await expect
            .poll(() => updates.filter(({ requestId }) => requestId === id))
            .toMatchObject([
                { status: 'PENDING_REVIEW', auditVersion: 1 },
                {
                    status: 'EXPIRED',
                    databaseStatus: 'EXPIRED',
                    auditVersion: 2,
                },
            ]);
    });

    // P04-06: Ngắt TCP lúc PUT đợi khóa. Sau phục hồi worker tự xử lý deadline rồi HTTP kiểm quyền lại.
    it('returns a retryable DB error mid-decision and resumes the worker after restore', async () => {
        const { id } = await open();
        await shutdown();
        const relay = await startLocalTcpOutageRelay(
            process.env.DATABASE_URL ?? '',
            'postgres',
        );
        const database = new DataSource({
            ...postgresDataSourceOptions,
            synchronize: false,
            url: relay.url,
        });
        try {
            await database.initialize();
            const app = await boot(50, database);
            const scan = vi.spyOn(
                app.app.get<CoSignExpirationRepository>(
                    CO_SIGN_EXPIRATION_REPOSITORY,
                ),
                'findDue',
            );
            const failure = await withLockedRow(
                'request',
                id,
                async (holder, backend) => {
                    const pending = startDecision(id);
                    await waitForRequestBlocked(backend);
                    relay.interrupt();
                    await holder.commitTransaction();
                    return pending;
                },
            );
            expect(failure.status).toBe(503);
            expect(failure.headers['retry-after']).toBe('1');
            expect(failure.body).toMatchObject({
                code: 'CO_SIGN_DATABASE_UNAVAILABLE',
            });
            await decision(id).expect(503).expect('Retry-After', '1');
            expect(await persisted(id)).toMatchObject([
                { status: 'PENDING_REVIEW', version: 1 },
            ]);
            expect(await audit(id)).toHaveLength(1);

            await setDeadline(id, -50);
            const attemptsBefore = scan.mock.calls.length;
            await expect
                .poll(() => scan.mock.calls.length)
                .toBeGreaterThan(attemptsBefore);
            expect(await persisted(id)).toMatchObject([
                { status: 'PENDING_REVIEW', version: 1 },
            ]);
            relay.restore();
            // Quan sát worker ghi audit trước PUT mới để chứng minh quét tự phục hồi.
            await expect
                .poll(() => persisted(id), { timeout: 6_000 })
                .toMatchObject([
                    { status: 'EXPIRED', version: 2, decided_by_user_id: null },
                ]);
            await decision(id, 'APPROVE', outsider).expect(404);
            await decision(id)
                .expect(409)
                .expect(({ body }) =>
                    expect(body).toMatchObject({
                        code: 'CO_SIGN_EXPIRED',
                        current: { status: 'EXPIRED', version: 2 },
                    }),
                );
            expect(await audit(id)).toHaveLength(2);
            scan.mockRestore();
        } finally {
            try {
                await shutdown();
                if (database.isInitialized) await database.destroy();
            } finally {
                await relay.close();
            }
        }
    });

    // P04-04/06: Cắt TCP của cả hai Redis client. Worker vẫn chạy qua PostgreSQL.
    // Mở relay rồi quan sát ioredis tự reconnect trên cùng instance.
    it('recovers both Redis clients automatically and expires due reviews during the outage', async () => {
        const expiring = await open();
        const waiting = await open();
        await shutdown();
        const relay = await startLocalTcpOutageRelay(
            process.env.REDIS_URL ?? '',
            'redis',
        );
        const redis = new RedisConnection(
            new ConfigService({ REDIS_URL: relay.url }),
        );
        try {
            const app = await boot(50, undefined, redis);
            const cache = app.app.get(RedisCoSignPendingCache).client;
            relay.interrupt();
            await expect
                .poll(() =>
                    [redis.client.status, cache.status].includes('ready'),
                )
                .toBe(false);
            await read(waiting.id)
                .expect(503)
                .expect('Retry-After', '1')
                .expect(({ body }) => {
                    expect(body.code).toBe('AUTH_RATE_LIMIT_UNAVAILABLE');
                });
            const deadline = await setDeadline(expiring.id, -50);
            await expect
                .poll(() => persisted(expiring.id))
                .toMatchObject([
                    { status: 'EXPIRED', version: 2, decided_by_user_id: null },
                ]);
            expect(await audit(expiring.id)).toHaveLength(2);

            relay.restore();
            await expect
                .poll(() => [redis.client.status, cache.status], {
                    timeout: 5_000,
                })
                .toEqual(['ready', 'ready']);
            await read(expiring.id)
                .expect(200)
                .expect(({ body }) => {
                    expect(body).toMatchObject({
                        status: 'EXPIRED',
                        expiresAt: deadline.toISOString(),
                    });
                });
            await decision(expiring.id).expect(409);
            expect(await audit(expiring.id)).toHaveLength(2);
            expect(await redis.client.exists(pendingKey(expiring.id))).toBe(0);
            await redis.client.del(pendingKey(waiting.id));
            await read(waiting.id)
                .expect(200)
                .expect(({ body }) => {
                    expect(body).toMatchObject({
                        status: 'PENDING_REVIEW',
                        expiresAt: waiting.expiresAt,
                    });
                });
            expect(await redis.client.pexpiretime(pendingKey(waiting.id))).toBe(
                Date.parse(waiting.expiresAt),
            );
        } finally {
            try {
                await shutdown();
            } finally {
                redis.client.disconnect();
                await relay.close();
            }
        }
    });

    // Đọc snapshot cuối sau khi socket cache phục hồi phải dọn marker pending còn sót lại.
    it('removes stale pending metadata after the cache reconnects to an approved review', async () => {
        const { id } = await open();
        const app = context!;
        const cache = app.app.get(RedisCoSignPendingCache).client;
        const key = pendingKey(id);
        expect(await app.redis.client.exists(key)).toBe(1);
        cache.disconnect();
        try {
            await decision(id)
                .expect(200)
                .expect(({ body }) => expect(body.status).toBe('APPROVED'));
            expect(await app.redis.client.exists(key)).toBe(1);
        } finally {
            await cache.connect();
        }
        await read(id)
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({ status: 'APPROVED', version: 2 });
            });
        expect(await app.redis.client.exists(key)).toBe(0);
        expect(await audit(id)).toHaveLength(2);
    });

    // P04-07: Hết hạn chỉ áp vào PENDING_REVIEW, giữ nguyên tất cả kết quả cuối và audit cũ.
    it('leaves APPROVED, BLOCKED and CANCELLED alone after their original review deadline', async () => {
        const finals = [
            ['APPROVE', 'APPROVED', guardian],
            ['BLOCK', 'BLOCKED', guardian],
            ['CANCEL', 'CANCELLED', parent],
        ] as const;
        const committed = [];
        for (const [action, status, actor] of finals) {
            const { id } = await open();
            await decision(id, action, actor).expect(200);
            await setDeadline(id, -50);
            committed.push({ id, status, actorId: actor.id });
        }
        await expect(
            context!.app.get(CoSignExpirationService).runBatch(),
        ).resolves.toEqual({
            scanned: 0,
            expired: 0,
            failed: 0,
        });
        for (const { id, status, actorId } of committed) {
            expect(await persisted(id)).toEqual([
                { status, version: 2, decided_by_user_id: actorId },
            ]);
            expect(await audit(id)).toMatchObject([
                { status: 'PENDING_REVIEW', request_version: 1 },
                { status, request_version: 2, actor_user_id: actorId },
            ]);
        }
    });
});
