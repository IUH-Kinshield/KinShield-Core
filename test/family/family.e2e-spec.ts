// Kiểm tra API ghép cặp cùng JWT, PostgreSQL và Redis thật trong database E2E.
import { ConsoleLogger } from '@nestjs/common';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import {
    clearAuthE2EState,
    createAuthE2EApplication,
    createAuthEmailCapture,
    type AuthE2EApplication,
} from '../helpers/auth-e2e.helper.js';

const FAMILIES = '/api/families';
const ACCEPT = `${FAMILIES}/invitations/accept`;
const E2E_DATABASE = 'kinshield_core_auth_e2e';
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

type Account = { id: string; accessToken: string };
type Family = {
    id: string;
    thresholdVnd: number;
    members: { id: string; userId: string; role: 'PARENT' | 'GUARDIAN' }[];
};
type Invitation = {
    id: string;
    familyId: string;
    code: string;
    expiresAt: string;
};

describe('Family pairing API (e2e)', () => {
    let context: AuthE2EApplication;
    let api: ReturnType<typeof request>;
    let parent: Account;
    let guardian: Account;
    let outsider: Account;

    // Tạo account qua API auth thật, với mail capture để fixture không gửi thư.
    async function register(displayName: string): Promise<Account> {
        const response = await api
            .post('/api/auth/native/register')
            .send({
                email: `phase02-${randomUUID()}@example.test`,
                displayName,
                password: 'Synthetic Phase 02 passphrase 71',
            })
            .expect(201);
        return {
            id: response.body.user.id,
            accessToken: response.body.accessToken,
        };
    }

    // PARENT được xác định bằng Bearer chứ không truyền role từ fixture.
    async function createFamily(owner = parent): Promise<Family> {
        const response = await api
            .post(FAMILIES)
            .auth(owner.accessToken, { type: 'bearer' })
            .send({ name: 'Gia đình Phase 02' })
            .expect(201);
        return response.body as Family;
    }

    // Chỉ đọc mã mời giả từ response phát và kiểm tra chống cache header nhạy cảm.
    async function issueInvite(
        familyId: string,
        owner = parent,
    ): Promise<Invitation> {
        const response = await api
            .post(`${FAMILIES}/${familyId}/invitations`)
            .auth(owner.accessToken, { type: 'bearer' })
            .expect(201)
            .expect('Cache-Control', 'no-store');
        return response.body as Invitation;
    }

    // Mã luôn đi trong body và userId luôn đi qua cùng Bearer guard với production.
    function accept(account: Account, code: string) {
        return api
            .post(ACCEPT)
            .auth(account.accessToken, { type: 'bearer' })
            .send({ code });
    }

    beforeAll(async () => {
        // Chặn chạy trực tiếp với nhầm DB hoặc Redis trước khi helper chạy migration và tạo fixture.
        const database = new URL(process.env.DATABASE_URL ?? '');
        const redis = new URL(process.env.REDIS_URL ?? '');
        if (
            !localHosts.has(database.hostname) ||
            database.pathname !== `/${E2E_DATABASE}` ||
            !localHosts.has(redis.hostname) ||
            !process.env.REDIS_KEY_PREFIX?.endsWith(':auth-e2e')
        ) {
            throw new Error('Family API tests require the local E2E runner');
        }
        context = await createAuthE2EApplication(createAuthEmailCapture());
        await context.app.listen(0, '127.0.0.1');
        api = request(context.app.getHttpServer());
    });

    beforeEach(async () => {
        // Xóa fixture family trong database cô lập rồi dùng helper có sẵn dọn Redis prefix.
        const [database] = await context.dataSource.query<{ name: string }[]>(
            'SELECT current_database() AS name',
        );
        if (database.name !== E2E_DATABASE)
            throw new Error('Unsafe E2E database');
        await context.dataSource.query('TRUNCATE TABLE families CASCADE');
        await clearAuthE2EState(
            context.dataSource,
            context.redis,
            context.emails,
        );
        parent = await register('Parent A');
        guardian = await register('Guardian B');
        outsider = await register('Outsider C');
    });

    afterAll(async () => {
        await context?.app.close();
    });

    // P02-01: Mỗi tài khoản có userId riêng, và cả hai thấy cùng gia đình theo vai trò của mình.
    it('pairs two authenticated accounts with their persisted roles and default threshold', async () => {
        await api.post(FAMILIES).send({ name: 'Không có Bearer' }).expect(401);
        const family = await createFamily();
        expect(family).toMatchObject({
            thresholdVnd: 5_000_000,
            viewerRole: 'PARENT',
            members: [{ userId: parent.id, role: 'PARENT' }],
        });
        const invite = await issueInvite(family.id);
        const accepted = await accept(guardian, invite.code).expect(200);
        expect(accepted.body).toMatchObject({
            id: family.id,
            viewerRole: 'GUARDIAN',
            thresholdVnd: 5_000_000,
            members: [
                { userId: parent.id, role: 'PARENT' },
                { userId: guardian.id, role: 'GUARDIAN' },
            ],
        });
        expect(parent.id).not.toBe(guardian.id);
        expect(accepted.body).not.toHaveProperty('code');
        await api
            .get(`${FAMILIES}/${family.id}`)
            .auth(guardian.accessToken, { type: 'bearer' })
            .expect(200)
            .expect('Cache-Control', 'no-store')
            .expect(({ body }) => {
                expect(body).toEqual(accepted.body);
            });
    });

    // P02-02: Mã sai, hết hạn, thu hồi và đã dùng có lỗi riêng với dữ liệu tối thiểu.
    it('distinguishes missing, expired, revoked and consumed codes while persisting only hashes', async () => {
        const family = await createFamily();
        await accept(guardian, 'bad-format').expect(400);
        await accept(guardian, randomBytes(32).toString('base64url'))
            .expect(404)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_INVITATION_NOT_FOUND'),
            );

        const expired = await issueInvite(family.id);
        await context.dataSource.query(
            "UPDATE family_invitations SET created_at = now() - interval '20 minutes', expires_at = now() - interval '5 minutes' WHERE id = $1",
            [expired.id],
        );
        await accept(guardian, expired.code)
            .expect(410)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_INVITATION_EXPIRED'),
            );

        const replaced = await issueInvite(family.id);
        const revoked = await issueInvite(family.id);
        await accept(guardian, replaced.code)
            .expect(410)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_INVITATION_REVOKED'),
            );
        await api
            .delete(`${FAMILIES}/${family.id}/invitations/${revoked.id}`)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(204);
        await accept(guardian, revoked.code)
            .expect(410)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_INVITATION_REVOKED'),
            );

        const live = await issueInvite(family.id);
        const [row] = await context.dataSource.query<
            { code_hash: string; stored: Record<string, unknown> }[]
        >(
            'SELECT code_hash, to_jsonb(i) AS stored FROM family_invitations i WHERE id = $1',
            [live.id],
        );
        expect(row.code_hash).toBe(
            createHash('sha256').update(live.code).digest('hex'),
        );
        expect(JSON.stringify(row.stored)).not.toContain(live.code);
        await accept(guardian, live.code).expect(200);
        await accept(outsider, live.code)
            .expect(409)
            .expect(({ body }) => {
                expect(body.code).toBe('FAMILY_INVITATION_USED');
                expect(JSON.stringify(body)).not.toContain(live.code);
            });
        const [count] = await context.dataSource.query<{ count: number }[]>(
            'SELECT count(*)::int AS count FROM family_memberships WHERE family_id = $1 AND revoked_at IS NULL',
            [family.id],
        );
        expect(count.count).toBe(2);
    });

    // P02-02: Redis chặn lần thứ chín và báo thời gian thử lại theo giây cho client.
    it('limits repeated acceptance attempts per IP', async () => {
        const code = randomBytes(32).toString('base64url');
        await accept(guardian, code)
            .expect(404)
            .expect('X-RateLimit-Remaining', '7')
            .expect('X-RateLimit-Reset', '60');
        for (let attempt = 1; attempt < 8; attempt += 1) {
            await accept(guardian, code).expect(404);
        }
        await accept(guardian, code).expect(429).expect('Retry-After', '60');
    });

    // P02-02: Kiểm tra logger Nest trong lúc cấp, dùng và thử dùng lại một mã thật của fixture.
    it('keeps invitation codes out of application logs', async () => {
        const spies = [
            vi.spyOn(ConsoleLogger.prototype, 'log'),
            vi.spyOn(ConsoleLogger.prototype, 'error'),
            vi.spyOn(ConsoleLogger.prototype, 'warn'),
            vi.spyOn(ConsoleLogger.prototype, 'debug'),
            vi.spyOn(ConsoleLogger.prototype, 'verbose'),
            vi.spyOn(ConsoleLogger.prototype, 'fatal'),
        ];
        try {
            const family = await createFamily();
            const invite = await issueInvite(family.id);
            await accept(guardian, invite.code).expect(200);
            await accept(outsider, invite.code).expect(409);
            const calls = spies.flatMap((spy) => spy.mock.calls);
            expect(JSON.stringify(calls)).not.toContain(invite.code);
        } finally {
            for (const spy of spies) spy.mockRestore();
        }
    });

    // P02-03: Hai HTTP request tranh chấp trên cùng hàng family và chỉ ghi một người nhận.
    it('consumes a code exactly once under simultaneous acceptance', async () => {
        const family = await createFamily();
        const invite = await issueInvite(family.id);
        const [first, second] = await Promise.all([
            accept(guardian, invite.code),
            accept(outsider, invite.code),
        ]);
        expect(
            [first.status, second.status].sort((left, right) => left - right),
        ).toEqual([200, 409]);
        const winner = first.status === 200 ? guardian : outsider;
        const loser = first.status === 409 ? first : second;
        expect(loser.body.code).toBe('FAMILY_INVITATION_USED');
        const [row] = await context.dataSource.query<
            { consumed_by_user_id: string; consumed_at: Date }[]
        >(
            'SELECT consumed_by_user_id, consumed_at FROM family_invitations WHERE id = $1',
            [invite.id],
        );
        expect(row).toMatchObject({
            consumed_by_user_id: winner.id,
            consumed_at: expect.any(Date),
        });
        const active = await context.dataSource.query<{ user_id: string }[]>(
            "SELECT user_id FROM family_memberships WHERE family_id = $1 AND role = 'GUARDIAN' AND revoked_at IS NULL",
            [family.id],
        );
        expect(active).toEqual([{ user_id: winner.id }]);
        await api
            .post(`${FAMILIES}/${family.id}/invitations`)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(409)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_GUARDIAN_ALREADY_ASSIGNED'),
            );
    });

    // P02-03: Giữ khóa thật để request đã bắt đầu phải chờ trước khi đọc lại trạng thái mã.
    // Làm mã hết hạn sau lúc PostgreSQL xác nhận request đang chờ khóa.
    // Kết quả phải phản ánh thời điểm sau khi lấy khóa, và không được tạo GUARDIAN.
    it('rejects a code that expires while acceptance is waiting for the family lock', async () => {
        const family = await createFamily();
        const invite = await issueInvite(family.id);
        const locker = context.dataSource.createQueryRunner();
        try {
            await locker.startTransaction();
            await locker.query(
                'SELECT id FROM families WHERE id = $1 FOR UPDATE',
                [family.id],
            );
            const [connection] = await locker.manager.query<{ pid: number }[]>(
                'SELECT pg_backend_pid() AS pid',
            );

            // Theo dõi cạnh tranh khóa thật, và giới hạn HTTP deadline để ca không treo nếu DB lỗi.
            const acceptance = accept(guardian, invite.code)
                .timeout({ deadline: 8_000 })
                .then(
                    ({ status, body }) => ({ status, body }),
                    (error: unknown) => ({ error }),
                );
            await expect
                .poll(
                    async () => {
                        const [lock] = await locker.manager.query<
                            { waiting: boolean }[]
                        >(
                            `SELECT EXISTS (
                        SELECT 1 FROM pg_stat_activity
                        WHERE $1 = ANY(pg_blocking_pids(pid))
                    ) AS waiting`,
                            [connection.pid],
                        );
                        return lock.waiting;
                    },
                    { timeout: 5_000 },
                )
                .toBe(true);

            // Mốc hết hạn đặt sau lúc transaction nhận mã bắt đầu để phân biệt đồng hồ hiện tại với giờ bắt đầu transaction.
            await locker.query(
                'UPDATE family_invitations SET expires_at = clock_timestamp() WHERE id = $1',
                [invite.id],
            );
            await locker.commitTransaction();
            await expect(acceptance).resolves.toMatchObject({
                status: 410,
                body: { code: 'FAMILY_INVITATION_EXPIRED' },
            });
        } finally {
            if (locker.isTransactionActive) await locker.rollbackTransaction();
            await locker.release();
        }
        await api
            .get(`${FAMILIES}/${family.id}`)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(200)
            .expect(({ body }) => expect(body.members).toHaveLength(1));
    });

    // P02-03: Ép PostgreSQL từ chối ghi consumed_at sau khi request đã ghi membership.
    // GUARDIAN phải rollback cùng mã, để client thử lại thành công khi lỗi DB đã hết.
    it('rolls back guardian membership when PostgreSQL rejects consuming the code', async () => {
        const family = await createFamily();
        const invite = await issueInvite(family.id);
        // Ràng buộc tạm chỉ tồn tại trong database E2E cô lập và luôn được gỡ ở finally.
        await context.dataSource.query(
            'ALTER TABLE family_invitations ADD CONSTRAINT chk_e2e_reject_invite_consumption CHECK (consumed_at IS NULL) NOT VALID',
        );
        const logger = vi
            .spyOn(ConsoleLogger.prototype, 'error')
            .mockImplementation(() => undefined);
        try {
            await accept(guardian, invite.code).expect(500);
            // Log giữ loại lỗi vận hành, không ghi câu SQL, tham số hay mã mời.
            expect(logger.mock.calls[0]?.[0]).toEqual({
                event: 'family_database_query_failed',
                sqlState: '23514',
            });
            expect(JSON.stringify(logger.mock.calls)).not.toContain(
                invite.code,
            );
            const [state] = await context.dataSource.query<
                {
                    consumed_at: Date | null;
                    consumed_by_user_id: string | null;
                    guardian_exists: boolean;
                }[]
            >(
                `SELECT consumed_at, consumed_by_user_id, EXISTS (
                        SELECT 1 FROM family_memberships
                        WHERE family_id = $2 AND role = 'GUARDIAN'
                    ) AS guardian_exists
                    FROM family_invitations WHERE id = $1`,
                [invite.id, family.id],
            );
            expect(state).toEqual({
                consumed_at: null,
                consumed_by_user_id: null,
                guardian_exists: false,
            });
        } finally {
            logger.mockRestore();
            await context.dataSource.query(
                'ALTER TABLE family_invitations DROP CONSTRAINT chk_e2e_reject_invite_consumption',
            );
        }
        await accept(guardian, invite.code)
            .expect(200)
            .expect(({ body }) => expect(body.viewerRole).toBe('GUARDIAN'));
    });

    // P02-04: Client không tự chọn role và người ngoài nhận 404 với mọi thao tác theo ID.
    it('rejects self-acceptance, client roles and access outside active membership', async () => {
        const family = await createFamily();
        const invite = await issueInvite(family.id);
        await accept(parent, invite.code)
            .expect(403)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_INVITATION_SELF_ACCEPT'),
            );
        await api
            .post(ACCEPT)
            .auth(guardian.accessToken, { type: 'bearer' })
            .send({ code: invite.code, role: 'PARENT' })
            .expect(400);
        const accepted = await accept(guardian, invite.code).expect(200);
        expect(accepted.body.viewerRole).toBe('GUARDIAN');
        const path = `${FAMILIES}/${family.id}`;
        await api
            .get(path)
            .auth(outsider.accessToken, { type: 'bearer' })
            .expect(404)
            .expect(({ body }) => expect(body.code).toBe('FAMILY_NOT_FOUND'));
        await api
            .patch(`${path}/threshold`)
            .auth(outsider.accessToken, { type: 'bearer' })
            .send({ thresholdVnd: 500_000 })
            .expect(404);
        await api
            .patch(`${path}/threshold`)
            .auth(guardian.accessToken, { type: 'bearer' })
            .send({ thresholdVnd: 500_000 })
            .expect(403)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_PARENT_REQUIRED'),
            );
        await api
            .post(`${path}/invitations`)
            .auth(outsider.accessToken, { type: 'bearer' })
            .expect(404);
        await api
            .post(`${path}/invitations`)
            .auth(guardian.accessToken, { type: 'bearer' })
            .expect(403);
        await api
            .get(path)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(200)
            .expect(({ body }) => expect(body.thresholdVnd).toBe(5_000_000));
    });

    // P02-04: PARENT chỉ được thu hồi ID thuộc gia đình của mình, kể cả khi biết ID hợp lệ từ gia đình khác.
    it('does not let a parent revoke invitation or member IDs from another family', async () => {
        const family = await createFamily();
        const other = await createFamily(outsider);
        const invite = await issueInvite(other.id, outsider);
        const path = `${FAMILIES}/${family.id}`;

        await api
            .delete(`${path}/invitations/${invite.id}`)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(404)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_INVITATION_NOT_FOUND'),
            );

        const joined = await accept(guardian, invite.code).expect(200);
        const [, membership] = (joined.body as Family).members;
        expect(membership).toMatchObject({
            userId: guardian.id,
            role: 'GUARDIAN',
        });
        await api
            .delete(`${path}/members/${membership.id}`)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(404)
            .expect(({ body }) =>
                expect(body.code).toBe('FAMILY_MEMBER_NOT_FOUND'),
            );
        await api
            .get(`${FAMILIES}/${other.id}`)
            .auth(guardian.accessToken, { type: 'bearer' })
            .expect(200)
            .expect(({ body }) =>
                expect(body.members).toContainEqual(membership),
            );
    });

    // P06-01: Thiết bị mới tìm lại đúng membership theo JWT và quyền biến mất sau thu hồi.
    it('restores only active families and safe member names for the current account', async () => {
        // GIVEN: Hai gia đình độc lập, B chỉ được mời vào gia đình của A.
        const family = await createFamily();
        await createFamily(outsider);
        const invite = await issueInvite(family.id);
        const joined = await accept(guardian, invite.code).expect(200);
        const membership = (joined.body as Family).members.find(
            ({ role }) => role === 'GUARDIAN',
        )!;

        // WHEN: B không gửi familyId và Core liệt kê bằng Bearer.
        await api
            .get(FAMILIES)
            .auth(guardian.accessToken, { type: 'bearer' })
            .expect(200)
            .expect('Cache-Control', 'no-store')
            .expect([
                {
                    id: family.id,
                    name: 'Gia đình Phase 02',
                    viewerRole: 'GUARDIAN',
                },
            ]);

        // THEN: Chỉ thành viên được đọc tên hiển thị. Thu hồi làm gia đình biến mất khỏi lần restore sau.
        const detail = await api
            .get(`${FAMILIES}/${family.id}`)
            .auth(guardian.accessToken, { type: 'bearer' })
            .expect(200);
        expect(
            detail.body.members.map((member: Record<string, unknown>) =>
                Object.keys(member).sort(),
            ),
        ).toEqual([
            ['displayName', 'id', 'joinedAt', 'role', 'userId'],
            ['displayName', 'id', 'joinedAt', 'role', 'userId'],
        ]);
        await api.get(FAMILIES).expect(401);
        await api
            .delete(`${FAMILIES}/${family.id}/members/${membership.id}`)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(204);
        await api
            .get(FAMILIES)
            .auth(guardian.accessToken, { type: 'bearer' })
            .expect(200)
            .expect([]);
    });

    // P02-05: Số nguyên trong khoảng được ghi, string và mọi giá trị ngoài khoảng bị từ chối.
    it('enforces both VND threshold boundaries and keeps the last valid value', async () => {
        const family = await createFamily();
        const update = (thresholdVnd: number | string) =>
            api
                .patch(`${FAMILIES}/${family.id}/threshold`)
                .auth(parent.accessToken, { type: 'bearer' })
                .send({ thresholdVnd });
        for (const thresholdVnd of [500_000, 500_000_000]) {
            await update(thresholdVnd)
                .expect(200)
                .expect(({ body }) =>
                    expect(body.thresholdVnd).toBe(thresholdVnd),
                );
        }
        for (const thresholdVnd of [
            499_999,
            500_000_001,
            -1,
            500_000.5,
            '500000',
        ]) {
            await update(thresholdVnd).expect(400);
        }
        await api
            .get(`${FAMILIES}/${family.id}`)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(200)
            .expect(({ body }) => expect(body.thresholdVnd).toBe(500_000_000));
    });

    // P02-06: JWT còn dùng cho tài khoản, quyền family cũ hết ngay và slot được cấp lại.
    it('revokes family access without signing out the guardian and allows a replacement', async () => {
        const family = await createFamily();
        const invite = await issueInvite(family.id);
        const joined = (await accept(guardian, invite.code).expect(200))
            .body as Family;
        const membership = joined.members.find(
            ({ role }) => role === 'GUARDIAN',
        );
        expect(membership).toBeDefined();
        const path = `${FAMILIES}/${family.id}`;
        const revoke = `${path}/members/${membership?.id}`;
        await api
            .delete(revoke)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(204);
        await api
            .delete(revoke)
            .auth(parent.accessToken, { type: 'bearer' })
            .expect(204);
        await api
            .get('/api/auth/me')
            .auth(guardian.accessToken, { type: 'bearer' })
            .expect(200);
        await api
            .get(path)
            .auth(guardian.accessToken, { type: 'bearer' })
            .expect(404);
        await api
            .patch(`${path}/threshold`)
            .auth(guardian.accessToken, { type: 'bearer' })
            .send({ thresholdVnd: 500_000 })
            .expect(404);
        const replacement = await issueInvite(family.id);
        const result = await accept(outsider, replacement.code).expect(200);
        expect(result.body.members).toMatchObject([
            { userId: parent.id, role: 'PARENT' },
            { userId: outsider.id, role: 'GUARDIAN' },
        ]);
        const [row] = await context.dataSource.query<{ revoked_at: Date }[]>(
            'SELECT revoked_at FROM family_memberships WHERE id = $1',
            [membership?.id],
        );
        expect(row.revoked_at).toBeInstanceOf(Date);
    });

    // Tài liệu mô tả Bearer, đường đi của mã mời và status để client xử lý.
    it('publishes family endpoints and invitation errors in Swagger', async () => {
        await api.get('/api/docs').expect(200);
        const { body } = await api.get('/api/docs-json').expect(200);
        const familyPath = `${FAMILIES}/{familyId}`;
        const routes = [
            ['post', FAMILIES],
            ['get', familyPath],
            ['post', `${familyPath}/invitations`],
            ['post', ACCEPT],
            ['delete', `${familyPath}/invitations/{invitationId}`],
            ['delete', `${familyPath}/members/{membershipId}`],
            ['patch', `${familyPath}/threshold`],
        ];
        for (const [method, path] of routes) {
            expect(body.paths[path][method].security).toContainEqual({
                'access-token': [],
            });
        }

        const acceptResponses = body.paths[ACCEPT].post.responses;
        expect(Object.keys(acceptResponses)).toEqual(
            expect.arrayContaining([
                '200',
                '400',
                '401',
                '403',
                '404',
                '409',
                '410',
                '429',
            ]),
        );
        expect(
            acceptResponses['410'].content['application/json'].schema.example,
        ).toMatchObject({ statusCode: 410, code: 'FAMILY_INVITATION_EXPIRED' });
        expect(
            body.components.schemas.AcceptFamilyInvitationDto.properties.code,
        ).toMatchObject({
            minLength: 43,
            maxLength: 43,
            writeOnly: true,
            example: 'a'.repeat(43),
        });
        expect(
            body.components.schemas.FamilyInvitationResponseDto.properties.code
                .example,
        ).toBe('a'.repeat(43));
    });
});
