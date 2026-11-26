// Kiểm chứng hợp đồng Phase 07 trên Core, PostgreSQL, Redis và Socket.IO với hai nguồn fixture.
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import request from 'supertest';
import type { SimulatedTransfer } from '@/modules/co-sign/application/model/co-sign.types.js';
import {
    CO_SIGN_RISK_SOURCE,
    type CoSignRiskAssessment,
    type CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';
import {
    CO_SIGN_NAMESPACE,
    CO_SIGN_UPDATED,
    type CoSignEvent,
} from '@/modules/co-sign/application/realtime/co-sign-event.js';
import {
    clearAuthE2EState,
    createAuthE2EApplication,
    createAuthEmailCapture,
    waitForCondition,
    waitForValue,
    type AuthE2EApplication,
} from '../helpers/auth-e2e.helper.js';
import { createCoSignRiskFixture } from './co-sign-risk.fixture.js';

const database = 'kinshield_core_auth_e2e';
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const families = '/api/families';
const belowThreshold = 4_999_999;
const threshold = 5_000_000;

type Account = { id: string; token: string };

// Giữ migration và cleanup trong database cùng namespace mà runner E2E đã cô lập.
function assertLocalRunner(): void {
    const db = new URL(process.env.DATABASE_URL ?? '');
    const redis = new URL(process.env.REDIS_URL ?? '');
    if (
        !localHosts.has(db.hostname) ||
        db.pathname !== `/${database}` ||
        !localHosts.has(redis.hostname) ||
        !process.env.REDIS_KEY_PREFIX?.endsWith(':auth-e2e')
    )
        throw new Error('Co-Sign risk tests require the local E2E runner');
}

// Mỗi giao dịch có ID riêng để các ca đối chiếu của nguồn không vô tình trùng nhau.
function transfer(amountVnd = belowThreshold): SimulatedTransfer {
    return {
        amountVnd,
        transactionId: randomUUID(),
        recipientRef: randomUUID(),
        recipientLabel: 'Người nhận thử Phase 07',
        recipientKnown: true,
    };
}

describe('Co-Sign risk signals (e2e)', () => {
    const assessments = new Map<string, CoSignRiskAssessment>();
    const find = vi.fn<CoSignRiskSource['find']>();
    let context: AuthE2EApplication;
    let api: ReturnType<typeof request>;
    let parent: Account;
    let guardian: Account;
    let familyId: string;
    let requests: string;

    // Đăng ký native thật để quyền tra nguồn gắn với người dùng trong JWT của Core.
    async function register(displayName: string): Promise<Account> {
        const { body } = await api
            .post('/api/auth/native/register')
            .send({
                displayName,
                email: `risk-${randomUUID()}@example.test`,
                password: 'Synthetic risk fixture passphrase 71',
            })
            .expect(201);
        return { id: body.user.id, token: body.accessToken };
    }

    // Đưa một đánh giá hoàn tất vào cổng nội bộ của test, không gọi API tạo giao dịch.
    function seed(
        input: SimulatedTransfer,
        source: CoSignRiskAssessment['source'] = 'XRAY',
        score = 75,
        overrides: Partial<CoSignRiskAssessment> = {},
    ): CoSignRiskAssessment {
        const result = {
            ...createCoSignRiskFixture(
                {
                    ownerUserId: parent.id,
                    familyId,
                    transactionId: input.transactionId,
                    recipientRef: input.recipientRef,
                },
                source,
                score,
            ),
            ...overrides,
        };
        assessments.set(result.assessmentId, result);
        return result;
    }

    // Đi qua đường POST công khai để kiểm chứng DTO, khóa ghi và giới hạn retry thật.
    function open(
        body: Record<string, unknown>,
        key = randomUUID().toString(),
        actor = parent,
        path = requests,
    ) {
        return api
            .post(path)
            .auth(actor.token, { type: 'bearer' })
            .set('Idempotency-Key', key)
            .send(body);
    }

    // Kiểm tra cùng lúc request và audit để phát hiện side effect dù response có vẻ đúng.
    function counts(): Promise<{ requests: number; audits: number }[]> {
        return context.dataSource.query(
            `SELECT (SELECT count(*)::int FROM co_sign_requests) AS requests,
                    (SELECT count(*)::int FROM co_sign_audit_events) AS audits`,
        );
    }

    // Giữ backend thực và thay đúng biên nguồn chưa nối. Fixture không có route HTTP.
    beforeAll(async () => {
        assertLocalRunner();
        const source: CoSignRiskSource = { find };
        context = await createAuthE2EApplication(
            createAuthEmailCapture(),
            (builder) =>
                builder.overrideProvider(CO_SIGN_RISK_SOURCE).useValue(source),
        );
        await context.app.listen(0, '127.0.0.1');
        api = request(context.app.getHttpServer());
    });

    // Mỗi ca có một cặp tài khoản mới và ngưỡng mặc định từ API Family.
    beforeEach(async () => {
        assessments.clear();
        find.mockReset();
        find.mockImplementation(async ({ assessmentId }) => {
            return assessments.get(assessmentId) ?? null;
        });
        await context.dataSource.query('TRUNCATE TABLE families CASCADE');
        await clearAuthE2EState(
            context.dataSource,
            context.redis,
            context.emails,
        );

        parent = await register('Parent Phase 07');
        guardian = await register('Guardian Phase 07');
        const { body: family } = await api
            .post(families)
            .auth(parent.token, { type: 'bearer' })
            .send({ name: 'Gia đình Phase 07' })
            .expect(201);
        familyId = family.id;
        requests = `${families}/${familyId}/co-sign-requests`;
        const { body: invitation } = await api
            .post(`${families}/${familyId}/invitations`)
            .auth(parent.token, { type: 'bearer' })
            .expect(201);
        await api
            .post(`${families}/invitations/accept`)
            .auth(guardian.token, { type: 'bearer' })
            .send({ code: invitation.code })
            .expect(200);
    });

    // Giải phóng HTTP, Socket.IO, Redis và kết nối DB sau khi suite kết thúc.
    afterAll(async () => {
        await context?.app.close();
    });

    // P07-01 và P07-06. Hai nguồn cùng ngưỡng 75 và chỉ trả mã công khai dùng chung.
    it.each([
        ['XRAY', 74, 'NOT_REQUIRED', []],
        ['XRAY', 75, 'PENDING_REVIEW', ['HIGH_RISK']],
        ['CALL', 74, 'NOT_REQUIRED', []],
        ['CALL', 75, 'PENDING_REVIEW', ['HIGH_RISK']],
    ] as const)(
        'applies the same threshold to %s score %i',
        async (source, score, status, reasonCodes) => {
            // GIVEN: Giao dịch dưới ngưỡng tiền với đánh giá hợp lệ đã được nhận nội bộ.
            const input = transfer();
            const assessment = seed(input, source, score, {
                // CALL có thể biết giao dịch nhưng chưa biết đối tượng nhận.
                recipientRef:
                    source === 'XRAY' ? input.recipientRef : undefined,
            });
            expect(assessment.source).toBe(source);
            expect(assessment.reasonCode).toBe(
                source === 'XRAY'
                    ? 'XRAY_SUSPICIOUS_CONTENT'
                    : 'CALL_SOCIAL_ENGINEERING',
            );

            // WHEN: Client chỉ gửi UUID tham chiếu. Cả path và body dùng chữ hoa cho cùng định danh.
            const { body } = await api
                .post(`${families}/${familyId.toUpperCase()}/co-sign-requests`)
                .auth(parent.token, { type: 'bearer' })
                .set('Idempotency-Key', randomUUID())
                .send({
                    ...input,
                    riskAssessmentId: assessment.assessmentId.toUpperCase(),
                })
                .expect(201)
                .expect('Cache-Control', 'no-store');

            // THEN: Core đặt đúng trạng thái và lưu điểm, kể cả khi điểm dưới ngưỡng.
            expect(find).toHaveBeenCalledExactlyOnceWith(
                {
                    assessmentId: assessment.assessmentId,
                    ownerUserId: parent.id,
                    familyId,
                    transactionId: input.transactionId,
                    recipientRef: input.recipientRef,
                },
                expect.any(AbortSignal),
            );
            expect(body).toMatchObject({
                amountVnd: belowThreshold,
                riskScore: score,
                status,
                reasonCodes,
                version: 1,
            });
            await expect(
                context.dataSource.query(
                    'SELECT risk_score, reason_codes, status FROM co_sign_requests WHERE id = $1',
                    [body.id],
                ),
            ).resolves.toEqual([
                { risk_score: score, reason_codes: reasonCodes, status },
            ]);
            await expect(counts()).resolves.toEqual([
                { requests: 1, audits: 1 },
            ]);
        },
    );

    // P07-02. Người dùng chỉ được nhập tham chiếu, mọi dữ liệu có quyền thay luật đều bị DTO từ chối.
    it('rejects risk fields supplied by clients before looking up assessments', async () => {
        // GIVEN: Kết quả thật chỉ nằm trong fixture và client cố chèn điểm, mã lý do hoặc deadline.
        const input = transfer();
        const { assessmentId } = seed(input);
        const forgedBodies = [
            { riskAssessmentId: assessmentId, riskScore: 100 },
            { riskAssessmentId: assessmentId, reasonCodes: ['HIGH_RISK'] },
            {
                riskAssessmentId: assessmentId,
                expiresAt: new Date().toISOString(),
            },
            { riskAssessmentId: assessmentId, source: 'CALL' },
            { riskAssessmentId: { id: assessmentId, score: 100 } },
            { riskAssessmentId: null },
            { riskAssessmentId: 'not-an-assessment-id' },
        ];

        // WHEN: Các payload thử đi qua pipeline HTTP thật.
        for (const fields of forgedBodies)
            await open({ ...input, ...fields }).expect(400);

        // THEN: Không tra nguồn, không ghi request hoặc audit.
        expect(find).not.toHaveBeenCalled();
        await expect(counts()).resolves.toEqual([{ requests: 0, audits: 0 }]);
    });

    // P07-02. Ngay cả assessment ID hợp lệ cũng vô hiệu nếu khác người, gia đình, giao dịch hoặc đối tượng.
    it.each([
        'ownerUserId',
        'familyId',
        'transactionId',
        'recipientRef',
    ] as const)(
        'keeps the amount rule when a referenced assessment has another %s',
        async (key) => {
            // GIVEN: Nguồn trả một kết quả còn hiệu lực có điểm cao nhưng sai đúng một ranh giới.
            const input = transfer();
            const { assessmentId } = seed(input, 'CALL', 99, {
                [key]: randomUUID(),
            });

            // WHEN: PARENT gửi tham chiếu trong giao dịch của mình.
            const { body } = await open({
                ...input,
                riskAssessmentId: assessmentId,
            }).expect(201);

            // THEN: Kết quả như chưa phân tích, không để điểm không thuộc phạm vi lọt vào snapshot.
            expect(body).toMatchObject({
                riskScore: null,
                reasonCodes: [],
                status: 'NOT_REQUIRED',
                expiresAt: null,
            });
            await expect(counts()).resolves.toEqual([
                { requests: 1, audits: 1 },
            ]);
        },
    );

    // P07-02. Quyền PARENT trong PostgreSQL phải được xác nhận trước cả lần tra nguồn.
    it('prevents guardians from probing risk assessments through creation', async () => {
        // GIVEN: GUARDIAN có JWT và assessment ID đúng giao dịch của PARENT.
        const input = transfer();
        const { assessmentId } = seed(input);

        // WHEN: GUARDIAN gọi API tạo giao dịch.
        await open(
            { ...input, riskAssessmentId: assessmentId },
            randomUUID(),
            guardian,
        ).expect(403);

        // THEN: Không có lookup nguồn hoặc side effect.
        expect(find).not.toHaveBeenCalled();
        await expect(counts()).resolves.toEqual([{ requests: 0, audits: 0 }]);
    });

    // P07-02. Hai tài khoản PARENT và hai family thật phải giữ riêng đánh giá dù dữ liệu giao dịch giống nhau.
    it('does not apply a real family assessment to another authenticated parent', async () => {
        // GIVEN: Hai tài khoản có JWT và sở hữu các family khác nhau.
        const other = await register('Parent of another family');
        const { body: otherFamily } = await api
            .post(families)
            .auth(other.token, { type: 'bearer' })
            .send({ name: 'Gia đình thử quyền riêng' })
            .expect(201);
        const input = transfer();
        const { assessmentId } = seed(input, 'XRAY', 100);
        const payload = { ...input, riskAssessmentId: assessmentId };

        // WHEN: PARENT kia dùng cùng tham chiếu trên family gốc và trên family của mình.
        await open(payload, randomUUID(), other).expect(404);
        expect(find).not.toHaveBeenCalled();
        const { body: outside } = await open(
            payload,
            randomUUID(),
            other,
            `${families}/${otherFamily.id}/co-sign-requests`,
        ).expect(201);
        const { body: inside } = await open(payload).expect(201);

        // THEN: Chỉ family gốc nhận điểm. Giao dịch bên kia giữ luật tiền và không nhận lý do nguồn.
        expect(outside).toMatchObject({
            familyId: otherFamily.id,
            status: 'NOT_REQUIRED',
            riskScore: null,
            reasonCodes: [],
            expiresAt: null,
        });
        expect(inside).toMatchObject({
            familyId,
            status: 'PENDING_REVIEW',
            riskScore: 100,
            reasonCodes: ['HIGH_RISK'],
        });
        await expect(counts()).resolves.toEqual([{ requests: 2, audits: 2 }]);
    });

    // P07-03. Trường hợp cũ, còn chờ, mất nguồn và không tham chiếu đều để điểm null.
    it('keeps explicit absence of evidence for expired, future, missing and unavailable signals', async () => {
        // GIVEN: Hai bản đánh giá ngoài cửa sổ và một ID chưa có kết quả.
        const expired = transfer();
        const future = transfer(threshold);
        const expiredAssessment = seed(expired, 'XRAY', 99, {
            validUntil: new Date(Date.now() - 1_000),
        });
        const futureAssessment = seed(future, 'CALL', 99, {
            issuedAt: new Date(Date.now() + 30_000),
        });
        const missing = transfer();
        const unavailable = transfer(threshold);

        // WHEN: Tạo bốn giao dịch. Ca cuối nguồn trả lỗi trước khi có kết quả.
        const old = await open({
            ...expired,
            riskAssessmentId: expiredAssessment.assessmentId,
        }).expect(201);
        const early = await open({
            ...future,
            riskAssessmentId: futureAssessment.assessmentId,
        }).expect(201);
        const pending = await open({
            ...missing,
            riskAssessmentId: randomUUID(),
        }).expect(201);
        find.mockRejectedValueOnce(new Error('fixture source unavailable'));
        const down = await open({
            ...unavailable,
            riskAssessmentId: randomUUID(),
        }).expect(201);
        const withoutReference = await open(transfer()).expect(201);

        // THEN: Chỉ luật tiền áp dụng. Không chuyển tình trạng thiếu bằng chứng thành điểm an toàn 0.
        for (const response of [old, pending, withoutReference])
            expect(response.body).toMatchObject({
                riskScore: null,
                status: 'NOT_REQUIRED',
                reasonCodes: [],
            });
        for (const response of [early, down])
            expect(response.body).toMatchObject({
                riskScore: null,
                status: 'PENDING_REVIEW',
                reasonCodes: ['AMOUNT_THRESHOLD'],
            });
        expect(find).toHaveBeenCalledTimes(4);
        await expect(
            context.dataSource.query(
                'SELECT count(*)::int AS count FROM co_sign_requests WHERE risk_score IS NULL',
            ),
        ).resolves.toEqual([{ count: 5 }]);
    });

    // P07-03/04. Nguồn trả sau timeout không thể bổ sung điểm hoặc đổi mốc của snapshot đã tạo.
    it('keeps the amount-only snapshot when a timed-out lookup later resolves', async () => {
        // GIVEN: Adapter nhận tra cứu nhưng chỉ trả điểm sau khi HTTP đã hoàn tất.
        const input = transfer(threshold);
        const assessment = seed(input, 'CALL', 99);
        let releaseLookup!: (assessment: CoSignRiskAssessment) => void;
        const late = new Promise<CoSignRiskAssessment>((resolve) => {
            releaseLookup = resolve;
        });
        find.mockReturnValueOnce(late);
        const payload = { ...input, riskAssessmentId: assessment.assessmentId };
        const key = randomUUID();

        // WHEN: HTTP vượt giới hạn tra cứu rồi adapter hoàn tất kết quả ban đầu.
        const { body } = await open(payload, key)
            .timeout({ deadline: 2_500 })
            .expect(201);
        releaseLookup(assessment);
        await late;

        // THEN: Nguồn đã được báo hủy, đọc lại vẫn thấy đúng điểm, hạn và lý do ban đầu.
        expect(find.mock.calls[0][1].aborted).toBe(true);
        const original = {
            id: body.id,
            riskScore: null,
            reasonCodes: ['AMOUNT_THRESHOLD'],
            status: 'PENDING_REVIEW',
            version: 1,
            expiresAt: body.expiresAt,
        };
        expect(body).toMatchObject(original);
        expect(Date.parse(body.expiresAt) - Date.parse(body.createdAt)).toBe(
            180_000,
        );
        await open(payload, key)
            .expect(200)
            .expect(({ body: replay }) => {
                expect(replay).toMatchObject(original);
            });
        expect(find).toHaveBeenCalledTimes(1);
        await expect(counts()).resolves.toEqual([{ requests: 1, audits: 1 }]);
    });

    // P07-03. Tín hiệu còn hạn lúc HTTP đến nhưng hết hạn trong lúc đợi khóa phải bị bỏ qua.
    it('checks signal validity after waiting for the database family lock', async () => {
        // GIVEN: Một connection giữ khóa gia đình, đánh giá đang còn hiệu lực theo giờ DB.
        const holder = context.dataSource.createQueryRunner();
        try {
            await holder.startTransaction();
            await holder.query(
                'SELECT id FROM families WHERE id = $1 FOR UPDATE',
                [familyId],
            );
            const [{ pid, now }] = await holder.manager.query<
                { pid: number; now: Date }[]
            >('SELECT pg_backend_pid() AS pid, clock_timestamp() AS now');
            const input = transfer();
            const validUntil = new Date(now.getTime() + 2_000);
            const { assessmentId } = seed(input, 'XRAY', 100, {
                issuedAt: now,
                validUntil,
            });

            // WHEN: Chờ PostgreSQL báo request đang đợi khóa, sau đó giữ khóa đến hết hạn tín hiệu.
            const pending = Promise.resolve(
                open({ ...input, riskAssessmentId: assessmentId }).timeout({
                    deadline: 10_000,
                }),
            );
            void pending.catch(() => undefined);
            await waitForCondition(async () => {
                const [{ waiting }] = await context.dataSource.query<
                    { waiting: boolean }[]
                >(
                    `SELECT EXISTS (
                        SELECT 1 FROM pg_stat_activity
                        WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))
                    ) AS waiting`,
                    [pid],
                );
                return waiting;
            });
            expect(find).not.toHaveBeenCalled();
            await waitForCondition(async () => {
                const [{ expired }] = await context.dataSource.query<
                    { expired: boolean }[]
                >('SELECT clock_timestamp() >= $1::timestamptz AS expired', [
                    validUntil,
                ]);
                return expired;
            });
            await holder.commitTransaction();

            // THEN: Cùng DTO hợp lệ nhưng giờ DB đã vượt cửa sổ nên chỉ còn xét ngưỡng tiền.
            const response = await pending;
            expect(response.status).toBe(201);
            expect(response.body).toMatchObject({
                riskScore: null,
                status: 'NOT_REQUIRED',
                reasonCodes: [],
                expiresAt: null,
            });
            expect(find).toHaveBeenCalledTimes(1);
        } finally {
            if (holder.isTransactionActive) await holder.rollbackTransaction();
            await holder.release();
        }
    });

    // P07-04. Phát lặp ở nguồn chỉ lưu thông tin đánh giá và không tự tạo yêu cầu.
    it('creates once for concurrent retries after a repeated warning', async () => {
        // GIVEN: Cùng cảnh báo được nhận nhiều lần trước khi người dùng gửi giao dịch.
        const input = transfer();
        const assessment = seed(input);
        assessments.set(assessment.assessmentId, { ...assessment });
        await expect(counts()).resolves.toEqual([{ requests: 0, audits: 0 }]);
        expect(find).not.toHaveBeenCalled();

        // WHEN: Hai HTTP POST mang cùng key và tham chiếu đến Core đồng thời.
        const payload = { ...input, riskAssessmentId: assessment.assessmentId };
        const key = randomUUID();
        const [first, second] = await Promise.all([
            open(payload, key),
            open(payload, key),
        ]);

        // THEN: Cùng snapshot, cùng hạn và chỉ một lần tra cứu cho lượt tạo thực.
        expect([first.status, second.status].sort((a, b) => a - b)).toEqual([
            200, 201,
        ]);
        expect(first.body).toMatchObject({
            id: second.body.id,
            status: 'PENDING_REVIEW',
            expiresAt: second.body.expiresAt,
        });
        expect(find).toHaveBeenCalledTimes(1);
        await expect(counts()).resolves.toEqual([{ requests: 1, audits: 1 }]);
    });

    // P07-04. Đánh giá đến sau lúc tạo và phát lại sau quyết định không thể đổi snapshot.
    it('keeps the original deadline and final decision after a late or repeated assessment', async () => {
        // GIVEN: Giao dịch giữ theo tiền vì đánh giá chưa hoàn tất ở thời điểm tạo.
        const input = transfer(threshold);
        const payload = { ...input, riskAssessmentId: randomUUID() };
        const key = randomUUID();
        const { body: original } = await open(payload, key).expect(201);
        expect(original).toMatchObject({
            riskScore: null,
            reasonCodes: ['AMOUNT_THRESHOLD'],
            status: 'PENDING_REVIEW',
        });

        // WHEN: Nguồn trả điểm cao sau lần tạo, rồi gửi lại sau khi GUARDIAN đã duyệt.
        const assessment = seed(input, 'CALL', 100, {
            assessmentId: payload.riskAssessmentId,
        });
        await open(payload, key)
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    id: original.id,
                    expiresAt: original.expiresAt,
                    reasonCodes: ['AMOUNT_THRESHOLD'],
                    riskScore: null,
                    status: 'PENDING_REVIEW',
                });
            });
        const { body: approved } = await api
            .put(`${requests}/${original.id}/decision`)
            .auth(guardian.token, { type: 'bearer' })
            .send({ action: 'APPROVE' })
            .expect(200);
        assessments.set(assessment.assessmentId, {
            ...assessment,
            validUntil: new Date(Date.now() + 120_000),
        });

        // THEN: Replay giữ trạng thái cuối và không tra lại; đổi ID đánh giá với cùng key là xung đột.
        await open(payload, key)
            .expect(200)
            .expect(({ body }) => {
                expect(body).toMatchObject({
                    id: original.id,
                    status: 'APPROVED',
                    version: 2,
                    riskScore: null,
                    reasonCodes: ['AMOUNT_THRESHOLD'],
                    expiresAt: original.expiresAt,
                    decidedAt: approved.decidedAt,
                });
            });
        await open({ ...payload, riskAssessmentId: randomUUID() }, key)
            .expect(409)
            .expect(({ body }) => {
                expect(body.code).toBe('CO_SIGN_IDEMPOTENCY_CONFLICT');
            });
        expect(find).toHaveBeenCalledTimes(1);
        await expect(counts()).resolves.toEqual([{ requests: 1, audits: 2 }]);
    });

    // P07-05. Phản hồi HTTP cho GUARDIAN và socket chỉ mang danh mục công khai; audit không giữ dữ liệu nguồn.
    it('keeps private source text outside parent responses, guardian HTTP and Socket.IO, and audit', async () => {
        // GIVEN: Cảnh báo CALL có metadata thô và GUARDIAN đang kết nối qua Socket.IO thật.
        const input = transfer();
        const sourceText = 'PRIVATE_SYNTHETIC_TRANSCRIPT_X07';
        const assessment = seed(input, 'CALL', 93);
        const rawFixture = { ...assessment, transcript: sourceText };
        assessments.set(assessment.assessmentId, rawFixture);
        const events: CoSignEvent[] = [];
        const socket = io(`${await context.app.getUrl()}${CO_SIGN_NAMESPACE}`, {
            auth: { familyId, token: guardian.token },
            transports: ['websocket'],
            reconnection: false,
            autoConnect: false,
        });
        socket.on(CO_SIGN_UPDATED, (event: CoSignEvent) => events.push(event));
        try {
            socket.connect();
            await expect
                .poll(() => socket.connected, { timeout: 3_000 })
                .toBe(true);

            // WHEN: PARENT tạo giao dịch dưới ngưỡng tiền dựa vào tín hiệu CALL đã xác thực.
            const created = await open({
                ...input,
                riskAssessmentId: assessment.assessmentId,
            }).expect(201);
            const { id } = created.body;
            const event = await waitForValue(() => events[0]);
            const read = await api
                .get(`${requests}/${id}`)
                .auth(guardian.token, { type: 'bearer' })
                .expect(200);
            const list = await api
                .get(requests)
                .auth(guardian.token, { type: 'bearer' })
                .expect(200);
            const audit = await context.dataSource.query<
                Record<string, unknown>[]
            >('SELECT * FROM co_sign_audit_events WHERE request_id = $1', [id]);

            // THEN: Từng ranh giới có đúng trường được phép và không lộ metadata của nguồn.
            expect(event).toEqual({
                requestId: id,
                status: 'PENDING_REVIEW',
                version: 1,
            });
            const publicItem = {
                id,
                familyId,
                amountVnd: belowThreshold,
                status: 'PENDING_REVIEW',
                reasonCodes: ['HIGH_RISK'],
                createdAt: created.body.createdAt,
                expiresAt: created.body.expiresAt,
                decidedAt: null,
                version: 1,
            };
            expect(read.body).toEqual({
                ...publicItem,
                serverNow: expect.any(String),
            });
            expect(list.body).toEqual({
                items: [publicItem],
                nextCursor: null,
                serverNow: expect.any(String),
            });
            expect(created.body.riskScore).toBe(93);
            expect(audit).toEqual([
                {
                    request_id: id,
                    request_version: 1,
                    event_type: 'CREATED',
                    previous_status: null,
                    status: 'PENDING_REVIEW',
                    actor_user_id: parent.id,
                    occurred_at: expect.any(Date),
                },
            ]);
            for (const value of [
                created.body,
                read.body,
                list.body,
                event,
                audit,
            ]) {
                const serialized = JSON.stringify(value);
                expect(serialized).not.toContain(sourceText);
                expect(serialized).not.toContain(assessment.assessmentId);
                expect(serialized).not.toContain(assessment.reasonCode);
            }
        } finally {
            socket.disconnect();
        }
    });

    // P07-05. Xung đột do hết deadline hoặc đã duyệt vẫn trả đúng góc nhìn GUARDIAN.
    it.each(['APPROVED', 'EXPIRED'] as const)(
        'keeps restricted fields out of guardian conflict responses for %s',
        async (status) => {
            // GIVEN: Tín hiệu CALL điểm cao có transcript riêng và yêu cầu đang chờ GUARDIAN.
            const input = transfer();
            const assessment = seed(input, 'CALL', 96);
            const transcript = 'PRIVATE_CONFLICT_SOURCE_TRANSCRIPT';
            const raw = { ...assessment, transcript };
            assessments.set(assessment.assessmentId, raw);
            const { body: created } = await open({
                ...input,
                riskAssessmentId: assessment.assessmentId,
            }).expect(201);
            const detail = `${requests}/${created.id}`;
            const guardianBearer = { type: 'bearer' } as const;
            let deadline = created.expiresAt as string;
            let decidedAt: string;
            let expectedCode: string;
            if (status === 'APPROVED') {
                // Kết thúc hợp lệ trước khi kiểm tra GUARDIAN gửi quyết định khác.
                const { body: approved } = await api
                    .put(`${detail}/decision`)
                    .auth(guardian.token, guardianBearer)
                    .send({ action: 'APPROVE' })
                    .expect(200);
                decidedAt = approved.decidedAt;
                expectedCode = 'CO_SIGN_ALREADY_RESOLVED';
            } else {
                // Dịch giờ của đúng request test sang quá hạn để thử nhánh 409 từ PostgreSQL thật.
                const [expired] = await context.dataSource.query<
                    { expiresAt: Date }[]
                >(
                    `WITH shifted AS (
                        UPDATE co_sign_requests
                        SET created_at = clock_timestamp() - interval '181 seconds',
                            expires_at = clock_timestamp() - interval '1 second'
                        WHERE id = $1 RETURNING expires_at
                    ) SELECT expires_at AS "expiresAt" FROM shifted`,
                    [created.id],
                );
                deadline = expired.expiresAt.toISOString();
                decidedAt = deadline;
                expectedCode = 'CO_SIGN_EXPIRED';
            }

            // WHEN: GUARDIAN gửi quyết định sau khi request không còn được phép thao tác.
            const { body: conflict } = await api
                .put(`${detail}/decision`)
                .auth(guardian.token, guardianBearer)
                .send({ action: 'BLOCK' })
                .expect(409)
                .expect('Cache-Control', 'no-store');

            // THEN: Payload lỗi chỉ có snapshot GUARDIAN như đường GET, kể cả khi Core giữ điểm thật.
            const { body: visible } = await api
                .get(detail)
                .auth(guardian.token, guardianBearer)
                .expect(200);
            expect(conflict).toEqual({
                statusCode: 409,
                code: expectedCode,
                message: expect.any(String),
                current: {
                    id: created.id,
                    familyId,
                    amountVnd: belowThreshold,
                    status,
                    reasonCodes: ['HIGH_RISK'],
                    createdAt: visible.createdAt,
                    expiresAt: deadline,
                    decidedAt,
                    version: 2,
                    serverNow: expect.any(String),
                },
            });
            const serialized = JSON.stringify(conflict);
            expect(serialized).not.toContain(transcript);
            expect(serialized).not.toContain(assessment.assessmentId);
            expect(serialized).not.toContain(assessment.reasonCode);
            await expect(counts()).resolves.toEqual([
                { requests: 1, audits: 2 },
            ]);
        },
    );

    // Swagger công bố tham chiếu UUID tùy chọn cho app và không cho phép gán trường bằng chứng.
    it('documents only the optional reference for risk input', async () => {
        // WHEN: Đọc tài liệu OpenAPI từ Core đang chạy.
        const { body } = await api.get('/api/docs-json').expect(200);
        const schema = body.components.schemas.CreateCoSignDto;

        // THEN: Mobile cũ vẫn gửi được payload hiện tại và trường điểm không thuộc đầu vào.
        expect(schema.properties.riskAssessmentId.format).toBe('uuid');
        expect(schema.required).not.toContain('riskAssessmentId');
        expect(schema.properties).not.toHaveProperty('riskScore');
        expect(schema.properties).not.toHaveProperty('reasonCodes');
        expect(schema.properties).not.toHaveProperty('expiresAt');
    });
});
