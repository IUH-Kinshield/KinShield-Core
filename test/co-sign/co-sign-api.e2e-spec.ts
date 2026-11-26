// Kiểm tra HTTP, PostgreSQL và Redis thật; chỉ mail và nguồn điểm rủi ro là fixture.
import { ConsoleLogger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { inspect } from 'node:util';
import request, { type Test as HttpTest } from 'supertest';
import type { QueryRunner } from 'typeorm';
import type {
    CoSignAction,
    SimulatedTransfer,
} from '@/modules/co-sign/application/model/co-sign.types.js';
import {
    CO_SIGN_RISK_SOURCE,
    type CoSignRiskAssessment,
    type CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';
import {
    clearAuthE2EState,
    createAuthE2EApplication,
    createAuthEmailCapture,
    type AuthE2EApplication,
} from '../helpers/auth-e2e.helper.js';
import { createCoSignRiskFixture } from './co-sign-risk.fixture.js';

const DATABASE = 'kinshield_core_auth_e2e';
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const families = '/api/families';
const nativeAuth = '/api/auth/native';
const password = 'Synthetic Co-Sign passphrase 71';
const lockTables = {
    family: 'families',
    request: 'co_sign_requests',
    membership: 'family_memberships',
} as const;
type Account = {
    id: string;
    email: string;
    token: string;
    refreshToken: string;
};
type AuditRow = {
    request_version: number;
    event_type: 'CREATED' | 'RESOLVED';
    previous_status: string | null;
    status: string;
    actor_user_id: string | null;
};

// Fixture mới có ID riêng cho từng giao dịch và không dùng thông tin thanh toán thật.
function transfer(
    amountVnd = 5_000_000,
    recipientKnown = true,
): SimulatedTransfer {
    return {
        transactionId: randomUUID(),
        amountVnd,
        recipientRef: randomUUID(),
        recipientLabel: 'Người nhận demo',
        recipientKnown,
    };
}

// Fail sớm trước khi chạy migration hoặc cleanup nếu suite nhận nhầm DB/Redis.
function assertIsolatedEnvironment(): void {
    const db = new URL(process.env.DATABASE_URL ?? '');
    const redis = new URL(process.env.REDIS_URL ?? '');
    if (
        !localHosts.has(db.hostname) ||
        db.pathname !== `/${DATABASE}` ||
        !localHosts.has(redis.hostname) ||
        !process.env.REDIS_KEY_PREFIX?.endsWith(':auth-e2e')
    ) {
        throw new Error('Co-Sign tests require the local E2E runner');
    }
}

describe('Co-Sign API (e2e)', () => {
    const assessments = new Map<string, CoSignRiskAssessment>();
    let context: AuthE2EApplication;
    let api: ReturnType<typeof request>;
    let parent: Account;
    let guardian: Account;
    let outsider: Account;
    let familyId: string;
    let membershipId: string;

    // Dùng đúng đăng ký qua Auth Core, với mail fixture để không gửi thư ra ngoài.
    async function register(name: string): Promise<Account> {
        const email = `cosign-${randomUUID()}@example.test`;
        const { body } = await api
            .post(`${nativeAuth}/register`)
            .send({
                email,
                displayName: name,
                password,
            })
            .expect(201);
        return {
            id: body.user.id,
            email,
            token: body.accessToken,
            refreshToken: body.refreshToken,
        };
    }

    // Mở refresh family độc lập để kiểm tra thu hồi theo phiên của cùng một user.
    async function signInAgain(account: Account): Promise<Account> {
        const { body } = await api
            .post(`${nativeAuth}/login`)
            .send({ email: account.email, password })
            .expect(200);
        return {
            ...account,
            token: body.accessToken,
            refreshToken: body.refreshToken,
        };
    }

    // Dùng API logout thật để quyền phiên thay đổi giống thao tác trên Mobile.
    function signOut(account: Account): HttpTest {
        return api
            .post(`${nativeAuth}/logout`)
            .send({ refreshToken: account.refreshToken })
            .expect(204);
    }

    // Tạo gia đình qua HTTP để role PARENT và threshold đến từ Phase 02 thật.
    async function createFamily(owner: Account): Promise<string> {
        const { body } = await api
            .post(families)
            .auth(owner.token, { type: 'bearer' })
            .send({ name: 'Gia đình Co-Sign' })
            .expect(201);
        return body.id;
    }

    // Ghép đúng qua mã một lần để nhận ID membership mới từ PostgreSQL.
    async function pairGuardian(account: Account): Promise<string> {
        const issued = await api
            .post(`${families}/${familyId}/invitations`)
            .auth(parent.token, { type: 'bearer' })
            .expect(201);
        const joined = await api
            .post(`${families}/invitations/accept`)
            .auth(account.token, { type: 'bearer' })
            .send({ code: issued.body.code })
            .expect(200);
        return joined.body.members.find(
            ({ role }: { role: string }) => role === 'GUARDIAN',
        ).id;
    }

    // Key ngẫu nhiên tạo trường hợp mới; caller truyền key cố định khi kiểm tra retry.
    function open(
        input: Record<string, unknown>,
        key = randomUUID().toString(),
        owner = parent,
        id = familyId,
    ): HttpTest {
        return api
            .post(`${families}/${id}/co-sign-requests`)
            .auth(owner.token, { type: 'bearer' })
            .set('Idempotency-Key', key)
            .send(input);
    }

    // Đọc chi tiết luôn sử dụng token của actor được test thay cho role gửi từ client.
    function read(id: string, reader = parent): HttpTest {
        return api
            .get(`${families}/${familyId}/co-sign-requests/${id}`)
            .auth(reader.token, { type: 'bearer' });
    }

    // Chỉ gửi thao tác; test quyền dựa vào membership DB của token.
    function decide(
        id: string,
        action: CoSignAction,
        actor = guardian,
    ): HttpTest {
        return api
            .put(`${families}/${familyId}/co-sign-requests/${id}/decision`)
            .auth(actor.token, { type: 'bearer' })
            .send({ action });
    }

    // Đi qua route Family thật để kiểm tra tích hợp với audit Co-Sign.
    function revokeGuardian(): HttpTest {
        return api
            .delete(`${families}/${familyId}/members/${membershipId}`)
            .auth(parent.token, { type: 'bearer' });
    }

    // Đọc audit trực tiếp để phát hiện bản ghi dư dù response HTTP trông hợp lệ.
    function audit(id: string): Promise<AuditRow[]> {
        return context.dataSource.query<AuditRow[]>(
            `SELECT request_version, event_type, previous_status, status, actor_user_id
            FROM co_sign_audit_events WHERE request_id = $1 ORDER BY request_version`,
            [id],
        );
    }

    // Chặn một loại audit trên DB E2E và kiểm tra logger chỉ giữ SQLSTATE.
    // Luôn gỡ ràng buộc lỗi trước khi thử lại luồng thật.
    async function withAuditRejection(
        event: AuditRow['event_type'],
        run: () => Promise<void>,
    ): Promise<void> {
        await context.dataSource.query(
            `ALTER TABLE co_sign_audit_events ADD CONSTRAINT chk_e2e_reject_cosign_audit
                CHECK (event_type <> '${event}') NOT VALID`,
        );
        const logger = vi
            .spyOn(ConsoleLogger.prototype, 'error')
            .mockImplementation(() => undefined);
        try {
            await run();
            expect(logger.mock.calls[0]?.[0]).toEqual({
                event: expect.stringMatching(
                    /^(co_sign|family)_database_query_failed$/,
                ),
                sqlState: '23514',
            });
        } finally {
            logger.mockRestore();
            await context.dataSource.query(
                'ALTER TABLE co_sign_audit_events DROP CONSTRAINT chk_e2e_reject_cosign_audit',
            );
        }
    }

    // Giữ khóa bằng connection riêng; giải phóng transaction kể cả khi assertion thất bại.
    async function withDatabaseLock<T>(
        statement: string,
        parameters: string[],
        run: (holder: QueryRunner, pid: number) => Promise<T>,
    ): Promise<T> {
        const holder = context.dataSource.createQueryRunner();
        try {
            await holder.startTransaction();
            await holder.query(statement, parameters);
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

    // Đọc ngoài transaction giữ khóa để luôn thấy backend mới và quan hệ chờ thực tế.
    function blockedBy(
        pids: number[],
        excluded = 0,
    ): Promise<{ pid: number }[]> {
        return context.dataSource.query<{ pid: number }[]>(
            `SELECT pid FROM pg_stat_activity
                WHERE datname = current_database() AND pid <> $2
                    AND pg_blocking_pids(pid) && $1::integer[]`,
            [pids, excluded],
        );
    }

    // Chờ đúng backend đang tranh chấp, không đoán thời điểm request đến bằng sleep.
    async function waitForBlockedBackend(
        pids: number[],
        excluded = 0,
    ): Promise<number> {
        let backendPid = 0;
        await expect
            .poll(
                async () => {
                    backendPid = (await blockedBy(pids, excluded))[0]?.pid ?? 0;
                    return backendPid;
                },
                { timeout: 4_000 },
            )
            .toBeGreaterThan(0);
        return backendPid;
    }

    // Bắt đầu HTTP ngay và giữ lỗi cho assertion sau khi khóa nhả; deadline ngăn fixture treo.
    function startHttp(test: HttpTest) {
        const pending = Promise.resolve(test.timeout({ deadline: 12_000 }));
        void pending.catch(() => undefined);
        return pending;
    }

    // Khi request đầu giữ khóa family, chờ request sau thực sự bị chặn rồi mới nhả khóa fixture.
    async function compete(
        table: keyof typeof lockTables,
        id: string,
        first: HttpTest,
        second: HttpTest,
    ) {
        return withDatabaseLock(
            `SELECT id FROM ${lockTables[table]} WHERE id = $1 FOR UPDATE`,
            [id],
            async (holder, pid) => {
                const firstResult = startHttp(first);
                const firstPid = await waitForBlockedBackend([pid]);
                const secondResult = startHttp(second);
                await waitForBlockedBackend([pid, firstPid], firstPid);
                await holder.commitTransaction();
                return Promise.all([firstResult, secondResult]);
            },
        );
    }

    // Khởi động AppModule thật, thay nguồn điểm theo từng giao dịch tổng hợp trước compile.
    beforeAll(async () => {
        assertIsolatedEnvironment();
        const riskFixture: CoSignRiskSource = {
            // Chỉ tra dữ liệu đã đăng ký qua fixture nội bộ. Core đối chiếu lại toàn bộ ngữ cảnh.
            async find({ assessmentId }) {
                return assessments.get(assessmentId) ?? null;
            },
        };
        context = await createAuthE2EApplication(
            createAuthEmailCapture(),
            (builder) => {
                builder
                    .overrideProvider(CO_SIGN_RISK_SOURCE)
                    .useValue(riskFixture);
            },
        );
        await context.app.listen(0, '127.0.0.1');
        api = request(context.app.getHttpServer());
    });

    // Dọn đúng database/prefix E2E và ghép cặp A/B từ đầu cho mỗi tình huống.
    beforeEach(async () => {
        const [{ name }] = await context.dataSource.query<{ name: string }[]>(
            'SELECT current_database() AS name',
        );
        if (name !== DATABASE) throw new Error('Unsafe Co-Sign E2E database');
        assessments.clear();
        await context.dataSource.query('TRUNCATE TABLE families CASCADE');
        await clearAuthE2EState(
            context.dataSource,
            context.redis,
            context.emails,
        );
        parent = await register('Parent A');
        guardian = await register('Guardian B');
        outsider = await register('Outsider C');
        familyId = await createFamily(parent);
        membershipId = await pairGuardian(guardian);
    });

    // Đóng HTTP server và các kết nối hạ tầng ở cuối suite.
    afterAll(async () => {
        await context?.app.close();
    });

    // P03-01: Điểm 74/75 chỉ do fixture nội bộ cấp; người nhận quen vẫn chịu ngưỡng VND.
    it('applies exact VND and trusted risk boundaries to known and new recipients', async () => {
        const cases = [
            [4_999_999, true, 74, 'NOT_REQUIRED', []],
            [4_999_999, false, 74, 'NOT_REQUIRED', []],
            [5_000_000, true, 74, 'PENDING_REVIEW', ['AMOUNT_THRESHOLD']],
            [5_000_001, false, 74, 'PENDING_REVIEW', ['AMOUNT_THRESHOLD']],
            [4_999_999, false, 75, 'PENDING_REVIEW', ['HIGH_RISK']],
            [
                5_000_000,
                false,
                75,
                'PENDING_REVIEW',
                ['AMOUNT_THRESHOLD', 'HIGH_RISK'],
            ],
        ] as const;
        for (const [amount, known, score, status, reasonCodes] of cases) {
            const input = transfer(amount, known);
            const assessment = createCoSignRiskFixture(
                {
                    familyId,
                    transactionId: input.transactionId,
                    recipientRef: input.recipientRef,
                    ownerUserId: parent.id,
                },
                'XRAY',
                score,
            );
            assessments.set(assessment.assessmentId, assessment);
            await open({ ...input, riskAssessmentId: assessment.assessmentId })
                .expect(201)
                .expect('Cache-Control', 'no-store')
                .expect(({ body }) => {
                    expect(body).toMatchObject({
                        transactionId: input.transactionId,
                        amountVnd: amount,
                        thresholdVnd: 5_000_000,
                        recipientKnown: known,
                        riskScore: score,
                        status,
                        reasonCodes,
                        version: 1,
                    });
                });
        }
    });

    // P03-02: Không tạo request khi đầu vào sai hoặc giao dịch cần giữ mà chưa có GUARDIAN.
    it('rejects invalid VND, forged risk and missing guardian without authorizing the transfer', async () => {
        for (const amountVnd of [
            undefined,
            null,
            0,
            -1,
            0.7,
            '5000000',
            2_147_483_648,
        ]) {
            await open({ ...transfer(), amountVnd }).expect(400);
        }
        await open({ ...transfer(), riskScore: 100 }).expect(400);
        await open(transfer(), 'bad key')
            .expect(400)
            .expect(({ body }) => {
                expect(body.code).toBe('CO_SIGN_INVALID_IDEMPOTENCY_KEY');
            });
        const unpaired = await createFamily(outsider);
        await open(transfer(), randomUUID(), outsider, unpaired)
            .expect(409)
            .expect(({ body }) => {
                expect(body.code).toBe('GUARDIAN_REQUIRED');
                expect(body).not.toHaveProperty('current');
            });
        await expect(
            context.dataSource.query(
                'SELECT count(*)::int AS count FROM co_sign_requests',
            ),
        ).resolves.toEqual([{ count: 0 }]);
    });

    // P03-03: Tách fixture cho mỗi quyết định và đối chiếu trạng thái, actor, version qua audit thật.
    it.each([
        ['APPROVE', 'APPROVED'],
        ['BLOCK', 'BLOCKED'],
        ['CANCEL', 'CANCELLED'],
    ] as const)(
        'commits %s as %s with matching audit',
        async (action, status) => {
            const created = await open(transfer()).expect(201);
            const { id, createdAt, expiresAt } = created.body;
            expect(Date.parse(expiresAt) - Date.parse(createdAt)).toBe(180_000);
            const actor = action === 'CANCEL' ? parent : guardian;
            await read(id, guardian)
                .expect(200)
                .expect(({ body }) => {
                    expect(body.status).toBe('PENDING_REVIEW');
                    expect(body).not.toHaveProperty('recipientRef');
                });
            await decide(id, action, actor)
                .expect(200)
                .expect(({ body }) => {
                    expect(body).toMatchObject({ id, status, version: 2 });
                    expect(Date.parse(body.decidedAt)).toBeLessThan(
                        Date.parse(expiresAt),
                    );
                });
            await read(id)
                .expect(200)
                .expect(({ body }) => {
                    expect(body).toMatchObject({
                        id,
                        status,
                        decidedBy: actor.id,
                        amountVnd: 5_000_000,
                    });
                });
            await expect(audit(id)).resolves.toEqual([
                {
                    event_type: 'CREATED',
                    previous_status: null,
                    status: 'PENDING_REVIEW',
                    actor_user_id: parent.id,
                    request_version: 1,
                },
                {
                    event_type: 'RESOLVED',
                    previous_status: 'PENDING_REVIEW',
                    status,
                    actor_user_id: actor.id,
                    request_version: 2,
                },
            ]);
        },
    );

    // P03-04: Hai kết nối tạo cùng key chỉ sinh một request và audit, không cho dùng key hay ID cho payload khác.
    it('serializes retry creation and rejects an idempotency mismatch', async () => {
        const input = transfer();
        const key = randomUUID();
        const [first, second] = await compete(
            'family',
            familyId,
            open(input, key),
            open(input, key),
        );
        expect([first.status, second.status].sort((a, b) => a - b)).toEqual([
            200, 201,
        ]);
        expect(first.body.id).toBe(second.body.id);
        await open({ ...input, amountVnd: 5_000_001 }, key)
            .expect(409)
            .expect(({ body }) => {
                expect(body.code).toBe('CO_SIGN_IDEMPOTENCY_CONFLICT');
                expect(body.current).toMatchObject({
                    id: first.body.id,
                    amountVnd: 5_000_000,
                });
            });
        await open({ ...input, recipientRef: randomUUID() })
            .expect(409)
            .expect(({ body }) => {
                expect(body.code).toBe('CO_SIGN_TRANSACTION_ALREADY_REQUESTED');
            });
        await expect(
            context.dataSource.query(
                'SELECT count(*)::int AS count FROM co_sign_requests',
            ),
        ).resolves.toEqual([{ count: 1 }]);
        expect(await audit(first.body.id)).toHaveLength(1);
    });

    // P03-05: Duyệt/chặn tranh chấp trên hai connection; retry kết quả đã ghi không thêm audit.
    it('serializes competing decisions and replays the winning decision', async () => {
        const {
            body: { id },
        } = await open(transfer()).expect(201);
        const [approval, block] = await compete(
            'request',
            id,
            decide(id, 'APPROVE'),
            decide(id, 'BLOCK'),
        );
        expect(approval.status).toBe(200);
        expect(approval.body.status).toBe('APPROVED');
        expect(block.status).toBe(409);
        expect(block.body).toMatchObject({
            code: 'CO_SIGN_ALREADY_RESOLVED',
            current: { id, status: 'APPROVED', version: 2 },
        });
        expect(block.body.current).not.toHaveProperty('recipientRef');
        await decide(id, 'APPROVE')
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    status: 'APPROVED',
                    version: 2,
                    decidedAt: approval.body.decidedAt,
                });
            });
        expect(await audit(id)).toHaveLength(2);
    });

    // Khi JWT còn thời hạn, quyền quyết định vẫn phải mất sau logout của phiên đó.
    // Phiên khác của cùng Guardian vẫn quyết định được và chỉ ghi một audit cuối.
    it('isolates Co-Sign decisions between active and signed-out sessions', async () => {
        // GIVEN: Hai thiết bị của B có refresh family độc lập và một yêu cầu đang chờ.
        const otherSession = await signInAgain(guardian);
        const { body: review } = await open(transfer()).expect(201);
        await signOut(guardian);

        // WHEN: Phiên đã logout vẫn gửi quyết định với JWT còn thời hạn.
        const denied = await decide(review.id, 'APPROVE', guardian).expect(401);

        // THEN: Chưa có quyết định, còn phiên đang đăng nhập duyệt đúng một lần.
        expect(denied.body).toMatchObject({ code: 'CO_SIGN_SESSION_INACTIVE' });
        expect(denied.body).not.toHaveProperty('current');
        expect(await audit(review.id)).toMatchObject([
            { event_type: 'CREATED' },
        ]);
        await decide(review.id, 'APPROVE', otherSession).expect(200);
        expect(await audit(review.id)).toMatchObject([
            { event_type: 'CREATED' },
            {
                event_type: 'RESOLVED',
                status: 'APPROVED',
                actor_user_id: guardian.id,
            },
        ]);
    });

    // API phải kiểm tra phiên sau khi lấy khóa, vì lệnh đang đợi có thể đã qua xác thực HTTP.
    it('rechecks a signed-out session after waiting for the PostgreSQL request lock', async () => {
        // GIVEN: Connection test giữ đúng bản ghi yêu cầu đang chờ.
        const { body: review } = await open(transfer()).expect(201);

        // WHEN: Lệnh chặn đã thực sự chờ khóa trước khi logout commit.
        const result = await withDatabaseLock(
            'SELECT id FROM co_sign_requests WHERE id = $1 FOR UPDATE',
            [review.id],
            async (holder, pid) => {
                const pending = startHttp(decide(review.id, 'BLOCK', guardian));
                await waitForBlockedBackend([pid]);
                await signOut(guardian);
                await holder.commitTransaction();
                return pending;
            },
        );

        // THEN: Lệnh bị từ chối và lần đọc sau đó vẫn dùng deadline ban đầu.
        expect(result.status).toBe(401);
        expect(result.body).toMatchObject({ code: 'CO_SIGN_SESSION_INACTIVE' });
        expect(result.body).not.toHaveProperty('current');
        expect((await read(review.id).expect(200)).body).toMatchObject({
            status: 'PENDING_REVIEW',
            expiresAt: review.expiresAt,
            version: 1,
        });
        expect(await audit(review.id)).toHaveLength(1);
    });

    // Thu hồi phiên của Parent áp dụng cả với thao tác hủy và giữ nguyên quyền của Guardian.
    it('rejects cancellation from a signed-out parent and preserves the guardian decision', async () => {
        // GIVEN: Giao dịch thuộc Parent đã logout, B còn phiên hợp lệ.
        const { body: review } = await open(transfer()).expect(201);
        await signOut(parent);

        // WHEN: Parent gửi hủy từ phiên đã kết thúc.
        const denied = await decide(review.id, 'CANCEL', parent).expect(401);

        // THEN: Guardian còn đủ quyền chặn và chỉ lần chặn được lưu audit kết thúc.
        expect(denied.body).toMatchObject({ code: 'CO_SIGN_SESSION_INACTIVE' });
        await decide(review.id, 'BLOCK').expect(200);
        expect(await audit(review.id)).toMatchObject([
            { event_type: 'CREATED' },
            {
                event_type: 'RESOLVED',
                status: 'BLOCKED',
                actor_user_id: guardian.id,
            },
        ]);
    });

    // PostgreSQL có thể đính kèm cả bản ghi bị từ chối trong lỗi INSERT.
    // Kiểm tra HTTP và logger cùng lúc để ngăn nhãn người nhận đi qua cả hai đường.
    it('omits private transfer fields from logs when PostgreSQL rejects the insert', async () => {
        const recipientLabel = 'PRIVATE_COSIGN_FIXTURE_LABEL';
        await context.dataSource.query(
            `ALTER TABLE co_sign_requests ADD CONSTRAINT chk_e2e_reject_cosign_label
                CHECK (recipient_label <> '${recipientLabel}') NOT VALID`,
        );
        const logger = vi
            .spyOn(ConsoleLogger.prototype, 'error')
            .mockImplementation(() => undefined);
        try {
            await open({ ...transfer(), recipientLabel })
                .expect('Cache-Control', 'no-store')
                .expect(500, {
                    statusCode: 500,
                    message: 'Internal server error',
                });
            expect(logger).toHaveBeenCalledTimes(1);
            expect(logger.mock.calls[0]?.[0]).toEqual({
                event: 'co_sign_database_query_failed',
                sqlState: '23514',
            });
            expect(inspect(logger.mock.calls, { depth: 8 })).not.toContain(
                recipientLabel,
            );
        } finally {
            // Gỡ đúng ràng buộc fixture để ca kế tiếp dùng schema thật.
            logger.mockRestore();
            await context.dataSource.query(
                'ALTER TABLE co_sign_requests DROP CONSTRAINT chk_e2e_reject_cosign_label',
            );
        }
    });

    // P03-06: Audit tạo lỗi phải trả lại cả request và key để client dùng cùng payload khi retry.
    it('rolls back creation and leaves the idempotency key reusable when the audit fails', async () => {
        const input = transfer();
        const key = randomUUID();
        await withAuditRejection('CREATED', async () => {
            await open(input, key).expect(500);
            await expect(
                context.dataSource.query(
                    `SELECT (SELECT count(*)::int FROM co_sign_requests) AS requests,
                        (SELECT count(*)::int FROM co_sign_audit_events) AS audits`,
                ),
            ).resolves.toEqual([{ requests: 0, audits: 0 }]);
        });
        const created = await open(input, key).expect(201);
        const replayed = await open(input, key).expect(200);
        expect(replayed.body.id).toBe(created.body.id);
        expect(await audit(created.body.id)).toMatchObject([
            {
                event_type: 'CREATED',
                request_version: 1,
                status: 'PENDING_REVIEW',
            },
        ]);
    });

    // P03-06: Ép lỗi constraint chỉ khi ghi audit kết thúc để chứng minh update phải rollback cùng audit.
    it('rolls back status when PostgreSQL rejects the final audit and accepts a later retry', async () => {
        const {
            body: { id },
        } = await open(transfer()).expect(201);
        await withAuditRejection('RESOLVED', async () => {
            await decide(id, 'APPROVE').expect(500);
            await expect(
                context.dataSource.query(
                    'SELECT status, version, decided_at FROM co_sign_requests WHERE id = $1',
                    [id],
                ),
            ).resolves.toEqual([
                { status: 'PENDING_REVIEW', version: 1, decided_at: null },
            ]);
            expect(await audit(id)).toHaveLength(1);
        });
        await decide(id, 'APPROVE')
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({ status: 'APPROVED', version: 2 });
            });
        expect(await audit(id)).toHaveLength(2);
    });

    // P03-06/09: Lỗi audit khi thu hồi phải hoàn tác cả membership lẫn mọi request vừa hủy.
    it('rolls back guardian revocation and every affected request when cancellation audit fails', async () => {
        const first = (await open(transfer()).expect(201)).body.id as string;
        const second = (await open(transfer()).expect(201)).body.id as string;
        await withAuditRejection('RESOLVED', async () => {
            await revokeGuardian().expect(500);
            await expect(
                context.dataSource.query(
                    'SELECT revoked_at FROM family_memberships WHERE id = $1',
                    [membershipId],
                ),
            ).resolves.toEqual([{ revoked_at: null }]);
            for (const id of [first, second]) {
                await read(id, guardian)
                    .expect(200)
                    .expect(({ body }) =>
                        expect(body).toMatchObject({
                            status: 'PENDING_REVIEW',
                            version: 1,
                        }),
                    );
                expect(await audit(id)).toHaveLength(1);
            }
        });
        await revokeGuardian().expect(204);
        await revokeGuardian().expect(204);
        for (const id of [first, second]) {
            await read(id, guardian).expect(404);
            await read(id)
                .expect(200)
                .expect(({ body }) =>
                    expect(body).toMatchObject({
                        status: 'CANCELLED',
                        version: 2,
                        decidedBy: parent.id,
                    }),
                );
            expect(await audit(id)).toMatchObject([
                { event_type: 'CREATED' },
                {
                    event_type: 'RESOLVED',
                    request_version: 2,
                    status: 'CANCELLED',
                    actor_user_id: parent.id,
                },
            ]);
        }
    });

    // P03-07: Sai role, ngoài gia đình và sửa payload đều bị từ chối trước khi ghi.
    it('denies self-approval, transaction edits and access by outsiders', async () => {
        const {
            body: { id },
        } = await open(transfer()).expect(201);
        await api
            .get(`${families}/${familyId}/co-sign-requests/${id}`)
            .expect(401);
        await decide(id, 'APPROVE', parent).expect(403);
        await decide(id, 'CANCEL', guardian).expect(403);
        await open(transfer(), randomUUID(), guardian).expect(403);
        await decide(id, 'APPROVE')
            .send({ action: 'APPROVE', amountVnd: 1 })
            .expect(400);
        await read(id, outsider)
            .expect(404)
            .expect(({ body }) => {
                expect(body).toMatchObject({ code: 'CO_SIGN_NOT_FOUND' });
                expect(body).not.toHaveProperty('current');
            });
        await decide(id, 'APPROVE', outsider).expect(404);
        await read(id)
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    status: 'PENDING_REVIEW',
                    amountVnd: 5_000_000,
                    version: 1,
                });
            });
        expect(await audit(id)).toHaveLength(1);
    });

    // P03-08: Dời deadline bằng giờ DB rồi đọc/duyệt; yêu cầu muộn kết thúc đúng một lần.
    it('shows effective expiry and persists it exactly once when a late decision arrives', async () => {
        const {
            body: { id },
        } = await open(transfer()).expect(201);
        const [deadline] = await context.dataSource.query<
            { expires_at: Date }[]
        >(
            `WITH expired AS (
                UPDATE co_sign_requests
                SET created_at = clock_timestamp() - interval '181 seconds',
                    expires_at = clock_timestamp() - interval '1 second'
                WHERE id = $1 RETURNING expires_at
            ) SELECT expires_at FROM expired`,
            [id],
        );
        await read(id, guardian)
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    status: 'EXPIRED',
                    expiresAt: deadline.expires_at.toISOString(),
                });
            });
        for (const action of ['APPROVE', 'BLOCK'] as const) {
            await decide(id, action)
                .expect(409)
                .expect(({ body }) => {
                    expect(body).toMatchObject({
                        code: 'CO_SIGN_EXPIRED',
                        current: { id, status: 'EXPIRED', version: 2 },
                    });
                });
        }
        expect(await audit(id)).toMatchObject([
            { event_type: 'CREATED' },
            { event_type: 'RESOLVED', status: 'EXPIRED', actor_user_id: null },
        ]);
    });

    // Duyệt lấy giờ trước hạn nhưng chưa commit vì chờ ghi audit.
    // GET sau hạn phải chờ quyết định, tránh tạo một kết quả EXPIRED giả từ bản ghi chưa commit.
    it('does not report false expiry while a timely approval waits to commit', async () => {
        const {
            body: { id },
        } = await open(transfer()).expect(201);
        const [deadline] = await context.dataSource.query<
            { expires_at: Date }[]
        >(
            `WITH shortened AS (
                UPDATE co_sign_requests SET expires_at = clock_timestamp() + interval '3 seconds'
                WHERE id = $1 RETURNING expires_at
            ) SELECT expires_at FROM shortened`,
            [id],
        );
        const [approval, detail, page] = await withDatabaseLock(
            'LOCK TABLE co_sign_audit_events IN SHARE MODE',
            [],
            async (holder, pid) => {
                const pendingApproval = startHttp(decide(id, 'APPROVE'));
                const approvalPid = await waitForBlockedBackend([pid]);
                await expect
                    .poll(
                        async () => {
                            const [clock] = await context.dataSource.query<
                                { expired: boolean }[]
                            >(
                                'SELECT clock_timestamp() >= $1::timestamptz AS expired',
                                [deadline.expires_at],
                            );
                            return clock.expired;
                        },
                        { timeout: 6_000 },
                    )
                    .toBe(true);

                const pendingDetail = startHttp(read(id, guardian));
                const pendingPage = startHttp(
                    api
                        .get(`${families}/${familyId}/co-sign-requests`)
                        .auth(guardian.token, { type: 'bearer' }),
                );
                // Quan sát cả hai GET đã trả hoặc đang chờ khóa ghi để ca tái hiện cả bản cũ và bản đã sửa.
                let completed = 0;
                for (const pending of [pendingDetail, pendingPage]) {
                    void pending.then(
                        () => {
                            completed += 1;
                        },
                        () => {
                            completed += 1;
                        },
                    );
                }
                await expect
                    .poll(
                        async () =>
                            completed + (await blockedBy([approvalPid])).length,
                        {
                            timeout: 4_000,
                        },
                    )
                    .toBe(2);
                await holder.commitTransaction();
                return Promise.all([
                    pendingApproval,
                    pendingDetail,
                    pendingPage,
                ]);
            },
        );
        expect(approval.status).toBe(200);
        expect(approval.body.status).toBe('APPROVED');
        expect(Date.parse(approval.body.decidedAt)).toBeLessThan(
            deadline.expires_at.getTime(),
        );
        expect(detail.status).toBe(200);
        expect(detail.body).toMatchObject({
            id,
            status: 'APPROVED',
            version: 2,
        });
        expect(page.status).toBe(200);
        expect(page.body.items).toMatchObject([
            { id, status: 'APPROVED', version: 2 },
        ]);
        expect(await audit(id)).toHaveLength(2);
    });

    // Deadline trôi qua khi thu hồi đang đợi hàng membership; mốc hủy phải dùng giờ sau khi lấy khóa.
    it('keeps expiry when guardian revocation crosses the deadline while waiting for membership', async () => {
        const {
            body: { id },
        } = await open(transfer()).expect(201);
        const revoked = await withDatabaseLock(
            'SELECT id FROM family_memberships WHERE id = $1 FOR UPDATE',
            [membershipId],
            async (holder, pid) => {
                const pending = startHttp(revokeGuardian());
                await waitForBlockedBackend([pid]);
                // Đặt deadline sau lúc request đã bắt đầu chờ, nhưng trước khi nhả khóa.
                await holder.query(
                    'UPDATE co_sign_requests SET expires_at = clock_timestamp() WHERE id = $1',
                    [id],
                );
                await holder.commitTransaction();
                return pending;
            },
        );
        expect(revoked.status).toBe(204);
        await read(id)
            .expect(200)
            .expect(({ body }) => expect(body.status).toBe('EXPIRED'));
        await read(id, guardian).expect(404);
        expect(await audit(id)).toHaveLength(1);
        await decide(id, 'CANCEL', parent)
            .expect(409)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    code: 'CO_SIGN_EXPIRED',
                    current: { status: 'EXPIRED', version: 2 },
                });
            });
        expect(await audit(id)).toMatchObject([
            { event_type: 'CREATED' },
            { event_type: 'RESOLVED', status: 'EXPIRED', actor_user_id: null },
        ]);
    });

    // P03-09: Thu hồi giữ khóa family trước thì hủy một lần và token B không còn quyền duyệt.
    it('cancels pending reviews when guardian revocation wins the lock', async () => {
        const {
            body: { id },
        } = await open(transfer()).expect(201);
        const [revoked, approval] = await compete(
            'membership',
            membershipId,
            revokeGuardian(),
            decide(id, 'APPROVE'),
        );
        expect(revoked.status).toBe(204);
        expect(approval.status).toBe(404);
        expect(approval.body).not.toHaveProperty('current');
        await read(id)
            .expect(200)
            .expect(({ body }) =>
                expect(body).toMatchObject({
                    status: 'CANCELLED',
                    decidedBy: parent.id,
                }),
            );
        await read(id, guardian).expect(404);
        expect(await audit(id)).toMatchObject([
            { event_type: 'CREATED' },
            {
                event_type: 'RESOLVED',
                status: 'CANCELLED',
                actor_user_id: parent.id,
            },
        ]);
    });

    // P03-09: Duyệt giữ khóa family trước thì kết quả hợp lệ tồn tại sau khi quyền B bị thu hồi.
    it('preserves a committed approval when guardian revocation follows it', async () => {
        const {
            body: { id },
        } = await open(transfer()).expect(201);
        const [approval, revoked] = await compete(
            'request',
            id,
            decide(id, 'APPROVE'),
            revokeGuardian(),
        );
        expect(approval.status).toBe(200);
        expect(revoked.status).toBe(204);
        await read(id)
            .expect(200)
            .expect(({ body }) =>
                expect(body).toMatchObject({
                    status: 'APPROVED',
                    decidedBy: guardian.id,
                }),
            );
        await decide(id, 'APPROVE').expect(404);
        expect(await audit(id)).toMatchObject([
            { event_type: 'CREATED' },
            {
                event_type: 'RESOLVED',
                status: 'APPROVED',
                actor_user_id: guardian.id,
            },
        ]);
    });

    // P03-10: Chỉ giao dịch mới dùng ngưỡng mới. Retry giữ snapshot và hạn ban đầu.
    it('keeps the original decision snapshot after a family threshold change', async () => {
        const input = transfer();
        const key = randomUUID();
        const { body: original } = await open(input, key).expect(201);
        await api
            .patch(`${families}/${familyId}/threshold`)
            .auth(parent.token, { type: 'bearer' })
            .send({ thresholdVnd: 6_000_000 })
            .expect(200);
        await open(input, key)
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    id: original.id,
                    amountVnd: original.amountVnd,
                    status: 'PENDING_REVIEW',
                    expiresAt: original.expiresAt,
                    thresholdVnd: 5_000_000,
                    reasonCodes: ['AMOUNT_THRESHOLD'],
                });
            });
        await open(transfer())
            .expect(201)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    status: 'NOT_REQUIRED',
                    thresholdVnd: 6_000_000,
                    expiresAt: null,
                    reasonCodes: [],
                });
            });
    });

    // Danh sách và chi tiết của GUARDIAN không có giao dịch NOT_REQUIRED; cursor cũng phải thuộc cùng phạm vi.
    it('pages only the guardian reviews and hides private transfer data', async () => {
        const hidden = (await open(transfer(1)).expect(201)).body;
        const first = (await open(transfer()).expect(201)).body;
        const newest = (await open(transfer(5_000_001)).expect(201)).body;
        const path = `${families}/${familyId}/co-sign-requests`;
        await read(hidden.id, guardian).expect(404);
        const one = await api
            .get(path)
            .auth(guardian.token, { type: 'bearer' })
            .query({ limit: 1 })
            .expect(200);
        expect(one.body.nextCursor).toBe(newest.id);
        expect(one.body.items.map(({ id }: { id: string }) => id)).toEqual([
            newest.id,
        ]);
        expect(one.body.items[0]).not.toHaveProperty('recipientLabel');
        const two = await api
            .get(path)
            .auth(guardian.token, { type: 'bearer' })
            .query({ limit: 1, cursor: one.body.nextCursor })
            .expect(200);
        expect(two.body.nextCursor).toBeNull();
        expect(two.body.items.map(({ id }: { id: string }) => id)).toEqual([
            first.id,
        ]);
        await api
            .get(path)
            .auth(guardian.token, { type: 'bearer' })
            .query({ cursor: hidden.id })
            .expect(400);
        await api
            .get(path)
            .auth(parent.token, { type: 'bearer' })
            .expect(200)
            .expect(({ body }) => {
                expect(body.items.map(({ id }: { id: string }) => id)).toEqual([
                    newest.id,
                    first.id,
                    hidden.id,
                ]);
            });
    });

    // Tách assignment theo membership mới, kể cả khi chính tài khoản cũ được ghép lại.
    it('keeps the old review and cursor private after the same guardian joins again', async () => {
        // GIVEN: B từng giữ một yêu cầu rồi bị thu hồi và ghép lại cùng gia đình.
        const { body: oldReview } = await open(transfer()).expect(201);
        await revokeGuardian().expect(204);
        const newMembershipId = await pairGuardian(guardian);
        expect(newMembershipId).not.toBe(membershipId);
        const { body: newReview } = await open(transfer()).expect(201);

        // WHEN: B đọc danh sách với membership vừa nhận.
        const path = `${families}/${familyId}/co-sign-requests`;
        const page = await api
            .get(path)
            .auth(guardian.token, { type: 'bearer' })
            .expect(200);

        // THEN: Chỉ giao dịch mới xuất hiện. Chi tiết, cursor và quyết định cũ đều bị loại.
        expect(page.body.items.map(({ id }: { id: string }) => id)).toEqual([
            newReview.id,
        ]);
        await api
            .get(path)
            .auth(guardian.token, { type: 'bearer' })
            .query({ cursor: oldReview.id })
            .expect(400, {
                statusCode: 400,
                code: 'CO_SIGN_INVALID_CURSOR',
                message: 'Con trỏ phân trang không hợp lệ.',
            });
        await read(oldReview.id, guardian).expect(404);
        await decide(oldReview.id, 'APPROVE').expect(404);
        expect(await audit(oldReview.id)).toMatchObject([
            { event_type: 'CREATED' },
            {
                event_type: 'RESOLVED',
                status: 'CANCELLED',
                actor_user_id: parent.id,
            },
        ]);
    });

    // Replay phải trỏ tới cùng kết quả kể cả khi quyền Guardian và ngưỡng đã đổi sau lần tạo.
    it('keeps the original cancellation when a creation is retried after guardian replacement', async () => {
        // GIVEN: A mất phản hồi tạo, B bị gỡ rồi ghép lại làm Guardian mới.
        const input = transfer();
        const key = randomUUID();
        const { body: initial } = await open(input, key).expect(201);
        await revokeGuardian().expect(204);
        await pairGuardian(guardian);
        await api
            .patch(`${families}/${familyId}/threshold`)
            .auth(parent.token, { type: 'bearer' })
            .send({ thresholdVnd: 6_000_000 })
            .expect(200);

        // WHEN: A gửi lại nguyên payload và key của lần tạo cũ.
        const { body: replay } = await open(input, key).expect(200);

        // THEN: Không mở lại, không gán Guardian mới và giữ nguyên snapshot của thời điểm tạo.
        expect(replay).toMatchObject({
            id: initial.id,
            status: 'CANCELLED',
            version: 2,
            thresholdVnd: 5_000_000,
            expiresAt: initial.expiresAt,
        });
        await read(initial.id, guardian).expect(404);
        expect(await audit(initial.id)).toHaveLength(2);
    });

    // Cùng key và transaction ID phải độc lập theo family trong luồng giao dịch mô phỏng.
    it('scopes simultaneous idempotency keys and transaction IDs to their family', async () => {
        // GIVEN: Cùng Parent có hai gia đình và một payload nằm dưới cả hai ngưỡng.
        const secondFamilyId = await createFamily(parent);
        const input = transfer(1);
        const key = randomUUID();

        // WHEN: Cùng dữ liệu được gửi đồng thời trong hai phạm vi gia đình.
        const [first, second] = await Promise.all([
            open(input, key).expect(201),
            open(input, key, parent, secondFamilyId).expect(201),
        ]);

        // THEN: Mỗi gia đình chỉ có một request và retry tìm lại đúng request của mình.
        expect(first.body).toMatchObject({ familyId, status: 'NOT_REQUIRED' });
        expect(second.body).toMatchObject({
            familyId: secondFamilyId,
            status: 'NOT_REQUIRED',
        });
        expect(first.body.id).not.toBe(second.body.id);
        expect((await open(input, key).expect(200)).body.id).toBe(
            first.body.id,
        );
        expect(
            (await open(input, key, parent, secondFamilyId).expect(200)).body
                .id,
        ).toBe(second.body.id);
        await read(second.body.id).expect(404);
        expect(await audit(first.body.id)).toHaveLength(1);
        expect(await audit(second.body.id)).toHaveLength(1);
    });

    // Sắp xếp phải có ID phân xử khi nhiều bản ghi trùng thời điểm, kể cả có giao dịch mới chèn đầu.
    it('keeps a stable page cursor for reviews created in the same millisecond', async () => {
        // GIVEN: Ba bản ghi có cùng created_at trong DB E2E và Guardian đã lấy trang đầu.
        const { body: first } = await open(transfer()).expect(201);
        const { body: second } = await open(transfer()).expect(201);
        const { body: third } = await open(transfer()).expect(201);
        const ordered = [first.id, second.id, third.id].sort(
            (left: string, right: string) => right.localeCompare(left),
        );
        await context.dataSource.query(
            `UPDATE co_sign_requests SET created_at = date_trunc('milliseconds', statement_timestamp()) - interval '2 seconds'
                WHERE id = ANY($1::uuid[])`,
            [ordered],
        );
        const path = `${families}/${familyId}/co-sign-requests`;
        const initial = await api
            .get(path)
            .auth(guardian.token, { type: 'bearer' })
            .query({ limit: 1 })
            .expect(200);
        expect(initial.body.items.map(({ id }: { id: string }) => id)).toEqual(
            ordered.slice(0, 1),
        );
        expect(initial.body.nextCursor).toBe(ordered[0]);
        await open(transfer()).expect(201);

        // WHEN: Lấy phần còn lại bằng cursor của trang đầu.
        const remaining = await api
            .get(path)
            .auth(guardian.token, { type: 'bearer' })
            .query({ limit: 2, cursor: initial.body.nextCursor })
            .expect(200);

        // THEN: Trả đủ hai bản ghi ở sau mốc cũ theo đúng thứ tự, không lặp hàng hay chen hàng mới.
        expect(
            remaining.body.items.map(({ id }: { id: string }) => id),
        ).toEqual(ordered.slice(1));
        expect(remaining.body.nextCursor).toBeNull();
    });

    // Swagger cần đủ hợp đồng để thử với token A/B, có mốc thời gian và mô tả xung đột.
    it('publishes Bearer, Idempotency-Key, deadlines and conflict responses in Swagger', async () => {
        await api.get('/api/docs').expect(200);
        const { body } = await api.get('/api/docs-json').expect(200);
        const base = '/api/families/{familyId}/co-sign-requests';
        const create = body.paths[base].post;
        const decision = body.paths[`${base}/{requestId}/decision`].put;
        expect(create.security).toContainEqual({ 'access-token': [] });
        expect(create.parameters).toContainEqual(
            expect.objectContaining({
                name: 'Idempotency-Key',
                in: 'header',
                required: true,
            }),
        );
        expect(Object.keys(create.responses)).toEqual(
            expect.arrayContaining(['200', '201', '400', '403', '404', '409']),
        );
        expect(decision.responses['409'].description).toContain(
            'CO_SIGN_EXPIRED',
        );
        expect(decision.responses['401'].description).toContain(
            'CO_SIGN_SESSION_INACTIVE',
        );
        expect(body.paths[base].get.responses).toHaveProperty('200');
        expect(body.paths[`${base}/{requestId}`].get.responses).toHaveProperty(
            '200',
        );
        expect(
            body.components.schemas.CoSignDetailDto.properties,
        ).toMatchObject({
            expiresAt: { format: 'date-time' },
            serverNow: { format: 'date-time' },
        });
    });
});
