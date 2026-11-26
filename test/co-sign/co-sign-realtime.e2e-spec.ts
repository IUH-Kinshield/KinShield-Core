// Kiểm tra Co-Sign bằng HTTP, Socket.IO, PostgreSQL và Redis LocalStack thật.
import { ConsoleLogger } from '@nestjs/common';
import { createHmac, randomUUID } from 'node:crypto';
import { io, type Socket } from 'socket.io-client';
import request from 'supertest';
import {
    CO_SIGN_UPDATE_PUBLISHER,
    type CoSignUpdatePublisher,
} from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import {
    CO_SIGN_NAMESPACE,
    CO_SIGN_UPDATED,
    type CoSignEvent,
} from '@/modules/co-sign/application/realtime/co-sign-event.js';
import { CoSignExpirationService } from '@/modules/co-sign/application/services/co-sign-expiration.service.js';
import {
    clearAuthE2EState,
    createAuthE2EApplication,
    createAuthEmailCapture,
    waitForCondition,
    waitForValue,
    type AuthE2EApplication,
} from '../helpers/auth-e2e.helper.js';
import { startRealtimeTestProxy } from '../helpers/realtime-proxy.helper.js';

const families = '/api/families';
const auth = '/api/auth/native';
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
type Account = { id: string; token: string; refreshToken: string };
type Client = {
    socket: Socket;
    events: CoSignEvent[];
    disconnections: string[];
};

// Chỉ tạo dữ liệu và ràng buộc thử lỗi trên DB/Redis đã cô lập bởi E2E runner.
function assertIsolatedEnvironment(): void {
    const db = new URL(process.env.DATABASE_URL ?? '');
    const redis = new URL(process.env.REDIS_URL ?? '');
    if (
        !localHosts.has(db.hostname) ||
        db.pathname !== '/kinshield_core_auth_e2e' ||
        !localHosts.has(redis.hostname) ||
        !process.env.REDIS_KEY_PREFIX?.endsWith(':auth-e2e')
    ) {
        throw new Error('Co-Sign realtime tests require the local E2E runner');
    }
}

// Ký biến thể của token fixture bằng khóa E2E để kiểm tra hết hạn và claims phiên cũ.
function signFixtureToken(
    token: string,
    overrides: { exp: number } | { authSessionId: undefined },
): string {
    const [header, payload] = token.split('.');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
    // JWT hết hạn vẫn phải có iat hợp lệ để ca kiểm tra chỉ thay đổi thời hạn.
    if ('exp' in overrides)
        claims.iat = Math.min(claims.iat, overrides.exp - 1);
    const data = Buffer.from(
        JSON.stringify({ ...claims, ...overrides }),
    ).toString('base64url');
    const unsigned = `${header}.${data}`;
    const signature = createHmac('sha256', process.env.AUTH_JWT_SECRET!)
        .update(unsigned)
        .digest('base64url');
    return `${unsigned}.${signature}`;
}

// Dữ liệu mô phỏng riêng theo giao dịch để phát hiện rò rỉ hoặc phát trùng.
function transfer(amountVnd = 5_000_000) {
    return {
        transactionId: randomUUID(),
        amountVnd,
        recipientRef: randomUUID(),
        recipientLabel: 'Người nhận realtime demo',
        recipientKnown: true,
    };
}

// Đăng ký listener trước khi kết nối và xác nhận lỗi namespace bằng mã công khai.
function connect(client: Client): Promise<string> {
    const { socket } = client;
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.off('connect', onConnect);
            socket.off('connect_error', onError);
            reject(new Error('Timed out waiting for Socket.IO handshake'));
        }, 5_000);

        // Dọn cả hai listener để cùng client có thể kết nối lại ở lần thử tiếp theo.
        function finish(result: string): void {
            clearTimeout(timer);
            socket.off('connect', onConnect);
            socket.off('connect_error', onError);
            resolve(result);
        }
        // Xác nhận server đã chấp nhận namespace.
        function onConnect(): void {
            finish('connected');
        }
        // Origin bị chặn ở transport sẽ không có mã lỗi của namespace.
        function onError(error: Error & { data?: { code: string } }): void {
            finish(error.data?.code ?? 'transport_error');
        }
        socket.once('connect', onConnect);
        socket.once('connect_error', onError);
        socket.connect();
    });
}

describe('Co-Sign realtime (e2e)', () => {
    const clients: Client[] = [];
    let context: AuthE2EApplication;
    let api: ReturnType<typeof request>;
    let baseUrl: string;
    let parent: Account;
    let guardian: Account;
    let outsider: Account;
    let familyId: string;
    let membershipId: string;
    let requests: string;

    // Đăng ký native thật để token và refresh family có cùng vòng đời như Mobile.
    async function register(displayName: string): Promise<Account> {
        const { body } = await api
            .post(`${auth}/register`)
            .send({
                email: `realtime-${randomUUID()}@example.test`,
                displayName,
                password: 'Synthetic realtime passphrase 71',
            })
            .expect(201);
        return {
            id: body.user.id,
            token: body.accessToken,
            refreshToken: body.refreshToken,
        };
    }

    // Ghép qua một lời mời mới để test đúng membership mà gateway đọc từ PostgreSQL.
    async function pair(account: Account): Promise<string> {
        const invitation = await api
            .post(`${families}/${familyId}/invitations`)
            .auth(parent.token, { type: 'bearer' })
            .expect(201);
        const family = await api
            .post(`${families}/invitations/accept`)
            .auth(account.token, { type: 'bearer' })
            .send({ code: invitation.body.code })
            .expect(200);
        const member = family.body.members.find(
            ({ userId }: { userId: string }) => userId === account.id,
        );
        return member.id;
    }

    // Mỗi socket có Engine.IO connection độc lập để tránh dùng chung phiên giữa các vai trò.
    function client(
        credentials: Record<string, unknown>,
        options: {
            origin?: string;
            bearer?: string;
            polling?: boolean;
            url?: string;
        } = {},
    ): Client {
        const socket = io(`${options.url ?? baseUrl}${CO_SIGN_NAMESPACE}`, {
            auth: credentials,
            forceNew: true,
            autoConnect: false,
            reconnection: false,
            transports: [options.polling ? 'polling' : 'websocket'],
            extraHeaders: {
                ...(options.origin ? { Origin: options.origin } : {}),
                ...(options.bearer
                    ? { Authorization: `Bearer ${options.bearer}` }
                    : {}),
            },
        });
        const instance: Client = { socket, events: [], disconnections: [] };
        socket.on(CO_SIGN_UPDATED, (event: CoSignEvent) =>
            instance.events.push(event),
        );
        socket.on('disconnect', (reason) =>
            instance.disconnections.push(reason),
        );
        clients.push(instance);
        return instance;
    }

    // Chỉ trả socket sau khi namespace thật đã chấp nhận JWT và membership.
    async function connected(
        account: Account,
        claimedRole?: string,
    ): Promise<Client> {
        const result = client({
            familyId,
            token: account.token,
            role: claimedRole,
        });
        expect(await connect(result)).toBe('connected');
        return result;
    }

    // Ghi qua HTTP thật. Việc truyền lại body/key cho phép quan sát retry idempotent.
    function open(input = transfer(), key = randomUUID().toString()) {
        return api
            .post(requests)
            .auth(parent.token, { type: 'bearer' })
            .set('Idempotency-Key', key)
            .send(input);
    }

    // Snapshot kiểm soát quyền từ bearer token người đọc.
    function read(id: string, reader: Account) {
        return api
            .get(`${requests}/${id}`)
            .auth(reader.token, { type: 'bearer' });
    }

    // Lấy thứ tự đến thực tế từ socket đã đăng ký trước hành động HTTP.
    function eventAt(viewer: Client, index: number): Promise<CoSignEvent> {
        return waitForValue(() => viewer.events[index]);
    }

    beforeAll(async () => {
        assertIsolatedEnvironment();
        context = await createAuthE2EApplication(createAuthEmailCapture());
        await context.app.listen(0, '127.0.0.1');
        baseUrl = await context.app.getUrl();
        api = request(context.app.getHttpServer());
    });

    beforeEach(async () => {
        // Dọn dữ liệu gia đình trước vì audit lưu actor theo khóa ngoại RESTRICT.
        await context.dataSource.query('TRUNCATE TABLE families CASCADE');
        await clearAuthE2EState(
            context.dataSource,
            context.redis,
            context.emails,
        );
        parent = await register('Parent A');
        guardian = await register('Guardian B');
        outsider = await register('Outsider C');
        const response = await api
            .post(families)
            .auth(parent.token, { type: 'bearer' })
            .send({ name: 'Gia đình realtime' })
            .expect(201);
        familyId = response.body.id;
        requests = `${families}/${familyId}/co-sign-requests`;
        membershipId = await pair(guardian);
    });

    afterEach(() => {
        for (const { socket } of clients.splice(0)) socket.disconnect();
    });

    afterAll(async () => {
        await context?.app.close();
    });

    // Cả PARENT và GUARDIAN nhận đúng metadata một lần và xác minh snapshot đã commit.
    it('P05-01 delivers one committed review to the two independently authenticated clients', async () => {
        const [a, b] = await Promise.all([
            connected(parent),
            connected(guardian),
        ]);
        const input = transfer();
        const key = randomUUID();
        const { body } = await open(input, key).expect(201);
        const event = {
            requestId: body.id,
            status: 'PENDING_REVIEW',
            version: 1,
        };
        expect(await eventAt(a, 0)).toEqual(event);
        expect(await eventAt(b, 0)).toEqual(event);
        const snapshot = await read(body.id, guardian).expect(200);
        expect(snapshot.body).toMatchObject({
            id: body.id,
            amountVnd: input.amountVnd,
            status: event.status,
            version: 1,
        });
        expect(Date.parse(snapshot.body.expiresAt)).toBeGreaterThan(
            Date.parse(snapshot.body.createdAt),
        );
        await open(input, key).expect(200);

        // Yêu cầu thứ hai làm mốc để phát hiện bản sao retry trong cùng luồng socket.
        const next = await open().expect(201);
        for (const viewer of [a, b]) {
            expect((await eventAt(viewer, 1)).requestId).toBe(next.body.id);
            expect(viewer.events).toHaveLength(2);
        }
    });

    // Kiểm tra token lỗi, hết hạn, JWT trước lần xoay refresh và phiên đã logout.
    it('P05-02 accepts a rotated JWT and rejects missing, malformed, expired or revoked credentials', async () => {
        const expired = signFixtureToken(guardian.token, {
            exp: Math.floor(Date.now() / 1000) - 60,
        });
        const missing = client({ familyId });
        const malformed = client({ familyId, token: 'invalid-token' });
        const past = client({ familyId, token: expired });
        for (const invalid of [missing, malformed, past]) {
            expect(await connect(invalid)).toBe('UNAUTHORIZED');
            expect(invalid.events).toEqual([]);
        }

        const refresh = await api
            .post(`${auth}/refresh`)
            .send({ refreshToken: guardian.refreshToken })
            .expect(200);
        const rotated = {
            ...guardian,
            token: refresh.body.accessToken,
            refreshToken: refresh.body.refreshToken,
        };
        const [a, b] = await Promise.all([
            connected(parent),
            connected(rotated),
        ]);
        await api
            .post(`${auth}/logout`)
            .send({ refreshToken: rotated.refreshToken })
            .expect(204);
        expect(await connect(client({ familyId, token: rotated.token }))).toBe(
            'UNAUTHORIZED',
        );
        expect(await connect(client({ familyId, token: guardian.token }))).toBe(
            'UNAUTHORIZED',
        );

        // Không có packet nào cho phiên đã đăng xuất, kể cả socket đã kết nối trước đó.
        const next = await open().expect(201);
        expect((await eventAt(a, 0)).requestId).toBe(next.body.id);
        expect(await waitForValue(() => b.disconnections[0])).toBe(
            'io server disconnect',
        );
        expect(b.events).toEqual([]);
    });

    // Giữ khóa PostgreSQL để logout commit sau lúc bắt đầu phát và trước lúc chọn socket nhận.
    it('P05-02 discards a revoked session while its publish is waiting for the family lock', async () => {
        // GIVEN: Sự kiện đã commit và cả hai tài khoản đã mở subscription.
        const { body } = await open().expect(201);
        const [a, b] = await Promise.all([
            connected(parent),
            connected(guardian),
        ]);
        const locker = context.dataSource.createQueryRunner();
        try {
            await locker.startTransaction();
            await locker.query(
                'SELECT id FROM families WHERE id = $1 FOR UPDATE',
                [familyId],
            );
            const [{ pid }] = await locker.manager.query<{ pid: number }[]>(
                'SELECT pg_backend_pid() AS pid',
            );
            const publishing = context.module
                .get<CoSignUpdatePublisher>(CO_SIGN_UPDATE_PUBLISHER)
                .publish({
                    familyId,
                    requestId: body.id,
                    status: 'PENDING_REVIEW',
                    version: 1,
                    occurredAt: new Date(body.createdAt),
                });
            void publishing.catch(() => undefined);
            try {
                // WHEN: Chỉ logout sau khi PostgreSQL xác nhận publisher đang chờ khóa thật.
                await waitForCondition(async () => {
                    // Đọc từ connection khác để mỗi lần poll thấy trạng thái chờ mới của PostgreSQL.
                    const [row] = await context.dataSource.query<
                        { waiting: boolean }[]
                    >(
                        `SELECT EXISTS (SELECT 1 FROM pg_stat_activity
                            WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))) AS waiting`,
                        [pid],
                    );
                    return row.waiting;
                });
                await api
                    .post(`${auth}/logout`)
                    .send({ refreshToken: guardian.refreshToken })
                    .expect(204);
            } finally {
                await locker.rollbackTransaction();
                await publishing;
            }
        } finally {
            await locker.release();
        }

        // THEN: PARENT nhận packet. GUARDIAN phải bị đóng thay vì nhận packet đang chờ.
        expect(await eventAt(a, 0)).toEqual({
            requestId: body.id,
            status: 'PENDING_REVIEW',
            version: 1,
        });
        const result = await waitForValue(
            () => b.disconnections[0] ?? b.events[0]?.status,
        );
        expect(result).toBe('io server disconnect');
        expect(b.events).toEqual([]);
    });

    // Phiên trước Phase 05 vẫn đọc HTTP. Refresh cùng phiên bổ sung ID để mở realtime.
    it('upgrades a legacy refresh family without requiring a new login', async () => {
        const legacy = signFixtureToken(guardian.token, {
            authSessionId: undefined,
        });
        await context.dataSource.query(
            `UPDATE auth_refresh_tokens SET claims = claims - 'authSessionId' WHERE user_id = $1`,
            [guardian.id],
        );
        await api.get(requests).auth(legacy, { type: 'bearer' }).expect(200);
        const b = client({ familyId, token: legacy });
        expect(await connect(b)).toBe('UNAUTHORIZED');
        const refresh = await api
            .post(`${auth}/refresh`)
            .send({ refreshToken: guardian.refreshToken })
            .expect(200);
        b.socket.auth = { familyId, token: refresh.body.accessToken };
        expect(await connect(b)).toBe('connected');
        const { body } = await open().expect(201);
        expect((await eventAt(b, 0)).requestId).toBe(body.id);
    });

    // JWT đóng subscription đang rảnh đúng hạn. Token mới cho phép cùng client nhận sự kiện tiếp theo.
    it('P05-02 disconnects an idle socket at the signed expiry and reconnects with a refreshed JWT', async () => {
        // GIVEN: Một JWT fixture cùng phiên có thời hạn ngắn và có hai client độc lập.
        const exp = Math.floor(Date.now() / 1000) + 3;
        const token = signFixtureToken(guardian.token, {
            exp,
        });
        const [a, b] = await Promise.all([
            connected(parent),
            connected({ ...guardian, token }),
        ]);

        // WHEN: Chờ timeout tự ngắt khi chưa phát yêu cầu nào.
        expect(await waitForValue(() => b.disconnections[0])).toBe(
            'io server disconnect',
        );
        expect(Date.now()).toBeGreaterThanOrEqual(exp * 1000);

        // THEN: JWT cũ không thể đăng ký lại và không nhận packet mới khi PARENT vẫn online.
        const missed = await open().expect(201);
        expect((await eventAt(a, 0)).requestId).toBe(missed.body.id);
        expect(b.events).toEqual([]);
        expect(await connect(b)).toBe('UNAUTHORIZED');

        const refresh = await api
            .post(`${auth}/refresh`)
            .send({ refreshToken: guardian.refreshToken })
            .expect(200);
        b.socket.auth = { familyId, token: refresh.body.accessToken };
        expect(await connect(b)).toBe('connected');
        const next = await open().expect(201);
        expect((await eventAt(b, 0)).requestId).toBe(next.body.id);
        expect(b.events).toHaveLength(1);
    });

    // Kiểm tra lại cả thông tin tài khoản đã đổi sau khi Core chấp nhận chữ ký ở handshake.
    it.each([
        [
            'account disabled',
            `UPDATE auth_users SET status = 'disabled' WHERE id = $1`,
        ],
        [
            'credential version changed',
            'UPDATE auth_users SET auth_version = auth_version + 1 WHERE id = $1',
        ],
    ])(
        'P05-02 closes a connected socket when %s',
        async (_reason, changeAccount) => {
            // GIVEN: Hai tài khoản đã mở subscription. Chỉ fixture GUARDIAN bị đổi trạng thái.
            const [a, b] = await Promise.all([
                connected(parent),
                connected(guardian),
            ]);
            await context.dataSource.query(changeAccount, [guardian.id]);

            // WHEN: Yêu cầu mới kích hoạt kiểm tra lại quyền của socket đang online.
            const { body } = await open().expect(201);

            // THEN: PARENT vẫn được thông báo. GUARDIAN bị đóng và token cũ bị chặn khi mở lại.
            expect((await eventAt(a, 0)).requestId).toBe(body.id);
            expect(
                await waitForValue(
                    () => b.disconnections[0] ?? b.events[0]?.status,
                ),
            ).toBe('io server disconnect');
            expect(b.events).toEqual([]);
            expect(await connect(b)).toBe('UNAUTHORIZED');
        },
    );

    // Client tự khai role hoặc cố join room không thay membership Core dùng để phát.
    it('P05-03 isolates a foreign family and ignores client-supplied rooms and roles', async () => {
        const foreignFamily = await api
            .post(families)
            .auth(outsider.token, { type: 'bearer' })
            .send({ name: 'Gia đình khác' })
            .expect(201);
        const forbidden = client({
            familyId,
            token: outsider.token,
            role: 'PARENT',
        });
        expect(await connect(forbidden)).toBe('FAMILY_FORBIDDEN');
        const visitor = client({
            familyId: foreignFamily.body.id,
            token: outsider.token,
        });
        expect(await connect(visitor)).toBe('connected');
        visitor.socket.emit('join', `family:${familyId}`);
        const b = await connected(guardian, 'PARENT');

        const privateReview = await open(transfer(500_000)).expect(201);
        const sharedReview = await open().expect(201);
        expect(await eventAt(b, 0)).toEqual({
            requestId: sharedReview.body.id,
            status: 'PENDING_REVIEW',
            version: 1,
        });
        await read(privateReview.body.id, guardian).expect(404);
        await read(sharedReview.body.id, outsider).expect(404);
        expect(forbidden.events).toEqual([]);
        expect(visitor.events).toEqual([]);
    });

    // Thu hồi khi chưa có yêu cầu pending phải gỡ tất cả thiết bị của B ngay.
    it('P05-04 disconnects both revoked sockets and restricts new reviews to the replacement guardian', async () => {
        const [phone, tablet] = await Promise.all([
            connected(guardian),
            connected(guardian),
        ]);
        await api
            .delete(`${families}/${familyId}/members/${membershipId}`)
            .auth(parent.token, { type: 'bearer' })
            .expect(204);
        for (const removed of [phone, tablet]) {
            expect(await waitForValue(() => removed.disconnections[0])).toBe(
                'io server disconnect',
            );
            expect(await connect(removed)).toBe('FAMILY_FORBIDDEN');
        }

        await pair(outsider);
        const c = await connected(outsider);
        const { body } = await open().expect(201);
        expect((await eventAt(c, 0)).requestId).toBe(body.id);
        await read(body.id, guardian).expect(404);
        expect(phone.events).toEqual([]);
        expect(tablet.events).toEqual([]);
    });

    // Thu hồi khi đang chờ duyệt phải ghi CANCELLED và chỉ thông báo kết quả cho PARENT.
    it('P05-04 closes an active guardian before the pending review cancellation is sent', async () => {
        // GIVEN: Hai người đang online và đã nhận cùng một yêu cầu chờ duyệt.
        const [a, b] = await Promise.all([
            connected(parent),
            connected(guardian),
        ]);
        const { body } = await open().expect(201);
        const pending = {
            requestId: body.id,
            status: 'PENDING_REVIEW',
            version: 1,
        };
        expect(await eventAt(b, 0)).toEqual(pending);

        // WHEN: PARENT thu hồi qua HTTP để chạy chung transaction hủy yêu cầu và ghi audit.
        await api
            .delete(`${families}/${familyId}/members/${membershipId}`)
            .auth(parent.token, { type: 'bearer' })
            .expect(204);

        // THEN: PARENT nhận CANCELLED v2. Socket và HTTP đều áp dụng quyền đã thu hồi.
        expect(await eventAt(a, 1)).toEqual({
            requestId: body.id,
            status: 'CANCELLED',
            version: 2,
        });
        expect(await waitForValue(() => b.disconnections[0])).toBe(
            'io server disconnect',
        );
        expect(b.events).toEqual([pending]);
        await api
            .get(requests)
            .auth(guardian.token, { type: 'bearer' })
            .expect(404);
        await read(body.id, guardian).expect(404);
        expect(await connect(b)).toBe('FAMILY_FORBIDDEN');
    });

    // So sánh danh sách key đầy đủ để bắt việc lộ dữ liệu khi hợp đồng bị mở rộng ngoài ý muốn.
    it('P05-05 sends only the permitted socket and guardian detail fields', async () => {
        const [a, b] = await Promise.all([
            connected(parent),
            connected(guardian),
        ]);
        const privateReview = await open(transfer(500_000)).expect(201);
        expect(await eventAt(a, 0)).toEqual({
            requestId: privateReview.body.id,
            status: 'NOT_REQUIRED',
            version: 1,
        });
        const { body } = await open().expect(201);
        expect(await eventAt(b, 0)).toEqual({
            requestId: body.id,
            status: 'PENDING_REVIEW',
            version: 1,
        });
        const snapshot = await read(body.id, guardian).expect(200);
        expect(Object.keys(snapshot.body).sort()).toEqual([
            'amountVnd',
            'createdAt',
            'decidedAt',
            'expiresAt',
            'familyId',
            'id',
            'reasonCodes',
            'serverNow',
            'status',
            'version',
        ]);
        expect((await read(body.id, parent).expect(200)).body).toHaveProperty(
            'recipientRef',
        );
        expect(b.events).toHaveLength(1);
    });

    // Rớt transport khi đang xem v1. Sau reconnect, cả list và detail phải trả bản v2 đã commit.
    it('P05-06 rehydrates the latest HTTP state after the transport drops', async () => {
        // GIVEN: GUARDIAN đã thấy pending v1 trước lúc kết nối Engine.IO bị mất.
        const [a, b] = await Promise.all([
            connected(parent),
            connected(guardian),
        ]);
        const created = await open().expect(201);
        const pending = {
            requestId: created.body.id,
            status: 'PENDING_REVIEW',
            version: 1,
        };
        expect(await eventAt(b, 0)).toEqual(pending);
        b.socket.io.engine.close();
        expect(await waitForValue(() => b.disconnections[0])).toBe(
            'forced close',
        );
        await api
            .put(`${requests}/${created.body.id}/decision`)
            .auth(parent.token, { type: 'bearer' })
            .send({ action: 'CANCEL' })
            .expect(200);
        expect(await eventAt(a, 1)).toEqual({
            requestId: created.body.id,
            status: 'CANCELLED',
            version: 2,
        });

        // WHEN: GUARDIAN mở một kết nối mới và đọc lại snapshot qua API HTTP thật.
        expect(await connect(b)).toBe('connected');
        const { body } = await api
            .get(requests)
            .auth(guardian.token, { type: 'bearer' })
            .expect(200);
        expect(body.items).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    id: created.body.id,
                    status: 'CANCELLED',
                    version: 2,
                }),
            ]),
        );
        // THEN: Chi tiết giữ deadline ban đầu và lấy quyết định đã bỏ lỡ qua HTTP.
        expect(
            (await read(created.body.id, guardian).expect(200)).body,
        ).toMatchObject({
            id: created.body.id,
            status: 'CANCELLED',
            version: 2,
            expiresAt: created.body.expiresAt,
        });
        const next = await open().expect(201);
        expect((await eventAt(b, 1)).requestId).toBe(next.body.id);
        expect(b.events).toHaveLength(2);
    });

    // Tạo lỗi audit thật sau khi đăng ký socket và kiểm tra log đã lọc.
    // Chỉ lần quyết định commit thành công mới được gửi đến hai socket.
    it('P05-07 publishes no rolled-back approval and exactly one committed decision', async () => {
        const [a, b] = await Promise.all([
            connected(parent),
            connected(guardian),
        ]);
        const { body } = await open().expect(201);
        const id = body.id;
        for (const viewer of [a, b]) await eventAt(viewer, 0);
        const logger = vi
            .spyOn(ConsoleLogger.prototype, 'error')
            .mockImplementation(() => undefined);
        // Gửi cùng quyết định trước và sau khi gỡ lỗi để kiểm tra rollback không thay trạng thái.
        const approve = () =>
            api
                .put(`${requests}/${id}/decision`)
                .auth(guardian.token, { type: 'bearer' })
                .send({ action: 'APPROVE' });
        await context.dataSource.query(`ALTER TABLE co_sign_audit_events
            ADD CONSTRAINT chk_e2e_realtime_audit CHECK (event_type <> 'RESOLVED') NOT VALID`);
        try {
            await approve().expect(500);
            expect(logger.mock.calls[0]?.[0]).toEqual({
                event: 'co_sign_database_query_failed',
                sqlState: '23514',
            });
            expect((await read(id, guardian).expect(200)).body).toMatchObject({
                status: 'PENDING_REVIEW',
                version: 1,
            });
        } finally {
            logger.mockRestore();
            await context.dataSource.query(
                'ALTER TABLE co_sign_audit_events DROP CONSTRAINT chk_e2e_realtime_audit',
            );
        }
        await approve().expect(200);
        await approve().expect(200);
        // Một cập nhật v1 tới trễ sau khi v2 đã commit phải bị loại ngay tại publisher thật.
        await context.module
            .get<CoSignUpdatePublisher>(CO_SIGN_UPDATE_PUBLISHER)
            .publish({
                familyId,
                requestId: id,
                status: 'PENDING_REVIEW',
                version: 1,
                occurredAt: new Date(body.createdAt),
            });
        const next = await open().expect(201);
        for (const viewer of [a, b]) {
            expect(await eventAt(viewer, 1)).toEqual({
                requestId: id,
                status: 'APPROVED',
                version: 2,
            });
            expect((await eventAt(viewer, 2)).requestId).toBe(next.body.id);
            expect(viewer.events).toHaveLength(3);
        }
        expect(
            await context.dataSource.query(
                'SELECT request_version FROM co_sign_audit_events WHERE request_id = $1 ORDER BY request_version',
                [id],
            ),
        ).toEqual([{ request_version: 1 }, { request_version: 2 }]);
    });

    // Dùng đồng hồ PostgreSQL để cho yêu cầu quá hạn và chạy cùng use case mà worker dùng.
    it('notifies both viewers exactly once when the expiration worker commits a review', async () => {
        const [a, b] = await Promise.all([
            connected(parent),
            connected(guardian),
        ]);
        const { body } = await open().expect(201);
        for (const viewer of [a, b]) await eventAt(viewer, 0);
        await context.dataSource.query(
            `UPDATE co_sign_requests
                SET created_at = statement_timestamp() - interval '181 seconds',
                    expires_at = statement_timestamp() - interval '1 second'
                WHERE id = $1`,
            [body.id],
        );

        const expiration = context.module.get(CoSignExpirationService);
        expect(await expiration.runBatch()).toMatchObject({
            expired: 1,
            failed: 0,
        });
        expect(await expiration.runBatch()).toMatchObject({
            expired: 0,
            failed: 0,
        });
        const next = await open().expect(201);
        for (const viewer of [a, b]) {
            expect(await eventAt(viewer, 1)).toEqual({
                requestId: body.id,
                status: 'EXPIRED',
                version: 2,
            });
            expect((await eventAt(viewer, 2)).requestId).toBe(next.body.id);
            expect(viewer.events).toHaveLength(3);
        }
        expect((await read(body.id, guardian).expect(200)).body).toMatchObject({
            status: 'EXPIRED',
            version: 2,
        });
    });

    // Dùng cả WebSocket trực tiếp và polling trên /socket.io với cùng namespace và chính sách origin.
    it('applies the configured origin policy and supports Bearer headers with polling', async () => {
        const denied = client(
            { familyId, token: guardian.token },
            { origin: 'https://forbidden.example.test' },
        );
        expect(await connect(denied)).toBe('transport_error');
        const origin = (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
            .split(',')[0]
            .trim();
        const a = client(
            { familyId },
            { bearer: parent.token, polling: true, origin },
        );
        const b = client({ familyId, token: guardian.token }, { origin });
        expect(await connect(a)).toBe('connected');
        expect(await connect(b)).toBe('connected');
        const { body } = await open().expect(201);
        expect((await eventAt(a, 0)).requestId).toBe(body.id);
        expect((await eventAt(b, 0)).requestId).toBe(body.id);
        expect(denied.events).toEqual([]);
    });

    // Hai transport cùng truy cập /socket.io trên reverse proxy và nhận dữ liệu từ /family.
    it('delivers realtime metadata through a loopback HTTP reverse proxy', async () => {
        const proxy = await startRealtimeTestProxy(new URL(baseUrl));
        try {
            const [a, b] = [
                client(
                    { familyId, token: parent.token },
                    { url: proxy.url, polling: true },
                ),
                client({ familyId, token: guardian.token }, { url: proxy.url }),
            ];
            expect(await connect(a)).toBe('connected');
            expect(await connect(b)).toBe('connected');
            const { body } = await open().expect(201);
            for (const viewer of [a, b]) {
                expect(await eventAt(viewer, 0)).toEqual({
                    requestId: body.id,
                    status: 'PENDING_REVIEW',
                    version: 1,
                });
            }
        } finally {
            await proxy.close();
        }
    });
});
