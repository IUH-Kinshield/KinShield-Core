// Kiểm tra luồng X-Ray sang Co-Sign qua HTTP, Redis, PostgreSQL và Socket.IO thật của LocalStack.
import { randomUUID } from 'node:crypto';
import { io } from 'socket.io-client';
import request from 'supertest';
import {
    CO_SIGN_NAMESPACE,
    CO_SIGN_UPDATED,
    type CoSignEvent,
} from '@/modules/co-sign/application/realtime/co-sign-event.js';
import type { SimulatedTransfer } from '@/modules/co-sign/application/model/co-sign.types.js';
import { RedisCoSignRiskSource } from '@/modules/co-sign/infrastructure/cache/redis-co-sign-risk-source.js';
import { KinShieldAiXRayClient } from '@/modules/xray/infrastructure/clients/kinshield-ai-xray.client.js';
import type { XRayAnalysisResponseDto } from '@/modules/xray/presentation/dto/responses/xray-response.dto.js';
import {
    clearAuthE2EState,
    createAuthE2EApplication,
    createAuthEmailCapture,
    type AuthE2EApplication,
} from '../helpers/auth-e2e.helper.js';

const families = '/api/families';
const analysisPath = '/api/xray/analyze';
const validQr =
    '00020101021238540010A00000072701240006970436011001234567890208QRIBFTTA5303704540750000005802VN62150811COC PHONG 16304B7E0';
const privateText = 'XRAY_PRIVATE_SYNTHETIC_09';
const localHosts = new Set(['127.0.0.1', 'localhost', '[::1]']);

type Account = { id: string; token: string };
type Analysis = Pick<
    XRayAnalysisResponseDto,
    'riskAssessmentId' | 'riskRecipientRef'
>;

// Mỗi lần tạo dùng giao dịch riêng, trừ khi test chủ động gửi lại cùng dữ liệu.
function transfer(): SimulatedTransfer {
    return {
        transactionId: randomUUID(),
        recipientRef: randomUUID(),
        amountVnd: 2_000_000,
        recipientLabel: 'Người nhận mô phỏng',
        recipientKnown: true,
    };
}

describe('X-Ray to Co-Sign (e2e)', () => {
    const analyze = vi.fn();
    let context: AuthE2EApplication;
    let api: ReturnType<typeof request>;
    let parent: Account;
    let guardian: Account;
    let familyId: string;
    let requests: string;

    // Dùng token native thật để kiểm tra quyền phát và dùng mã ở hai controller.
    async function register(displayName: string): Promise<Account> {
        const { body } = await api
            .post('/api/auth/native/register')
            .send({
                displayName,
                email: `xray-${randomUUID()}@example.test`,
                password: 'Synthetic XRay fixture passphrase 71',
            })
            .expect(201);
        return { id: body.user.id, token: body.accessToken };
    }

    // Tạo gia đình với ngưỡng mặc định, có thể để trống vị trí xác minh cho ca ghép sau.
    async function createFamily(owner: Account): Promise<string> {
        const { body } = await api
            .post(families)
            .auth(owner.token, { type: 'bearer' })
            .send({ name: 'Gia đình X-Ray demo' })
            .expect(201);
        return body.id;
    }

    // Ghép người xác minh bằng API thật để Socket.IO đọc membership đã ghi.
    async function pair(
        id: string,
        owner: Account,
        reviewer: Account,
    ): Promise<void> {
        const { body } = await api
            .post(`${families}/${id}/invitations`)
            .auth(owner.token, { type: 'bearer' })
            .expect(201);
        await api
            .post(`${families}/invitations/accept`)
            .auth(reviewer.token, { type: 'bearer' })
            .send({ code: body.code })
            .expect(200);
    }

    // Chỉ thay kết quả KinShield-AI. X-Ray và Co-Sign đi qua cùng Redis adapter như runtime.
    async function scan(
        score = 87,
        input = { text: privateText },
        actor = parent,
    ) {
        analyze.mockResolvedValueOnce({
            riskScore: score,
            level: 'BLOCK',
            forensics: { detail: privateText },
            engine: 'xray-e2e-fixture',
        });
        const { body } = await api
            .post(analysisPath)
            .auth(actor.token, { type: 'bearer' })
            .send(input)
            .expect(200);
        return body as Analysis & { riskScore: number };
    }

    // Gửi đúng hợp đồng Mobile gồm transaction, mã tùy chọn và idempotency key.
    function open(
        input: SimulatedTransfer & Pick<Analysis, 'riskAssessmentId'>,
        key: string = randomUUID(),
        actor = parent,
        path = requests,
    ) {
        return api
            .post(path)
            .auth(actor.token, { type: 'bearer' })
            .set('Idempotency-Key', key)
            .send(input);
    }

    // Prefix thuộc runner E2E để test hạn mã không tác động tài khoản đang dùng LocalStack.
    function riskKey(assessmentId: string | undefined): string {
        expect(assessmentId).toMatch(/^[a-f\d-]{36}$/);
        return `${process.env.REDIS_KEY_PREFIX}:co-sign:risk:${assessmentId}`;
    }

    // Chặn kết nối remote trước khi khởi tạo app và dọn database chuyên biệt.
    beforeAll(async () => {
        const db = new URL(process.env.DATABASE_URL ?? '');
        const redis = new URL(process.env.REDIS_URL ?? '');
        if (
            !localHosts.has(db.hostname) ||
            db.pathname !== '/kinshield_core_auth_e2e' ||
            !localHosts.has(redis.hostname) ||
            !process.env.REDIS_KEY_PREFIX?.endsWith(':auth-e2e')
        )
            throw new Error(
                'X-Ray Co-Sign requires the isolated local E2E runner',
            );
        context = await createAuthE2EApplication(
            createAuthEmailCapture(),
            (builder) =>
                builder
                    .overrideProvider(KinShieldAiXRayClient)
                    .useValue({ analyze }),
        );
        await context.app.listen(0, '127.0.0.1');
        api = request(context.app.getHttpServer());
    });

    // Tách dữ liệu từng ca để audit, socket và mã không nằm lại qua test khác.
    beforeEach(async () => {
        analyze.mockReset();
        await context.dataSource.query('TRUNCATE TABLE families CASCADE');
        await clearAuthE2EState(
            context.dataSource,
            context.redis,
            context.emails,
        );
        parent = await register('Cha mẹ X-Ray');
        guardian = await register('Máy con X-Ray');
        familyId = await createFamily(parent);
        await pair(familyId, parent, guardian);
        requests = `${families}/${familyId}/co-sign-requests`;
    });

    // Đóng kết nối backend sau khi các test đã đóng socket client riêng.
    afterAll(async () => {
        await context?.app.close();
    });

    // Demo 87 điểm dưới ngưỡng, privacy của Guardian và đồng bộ trạng thái sau quyết định.
    it.each([
        ['APPROVE', 'APPROVED'],
        ['BLOCK', 'BLOCKED'],
    ])(
        'opens a 180-second request and synchronizes %s',
        async (action, status) => {
            const events: CoSignEvent[] = [];
            const socket = io(
                `${await context.app.getUrl()}${CO_SIGN_NAMESPACE}`,
                {
                    auth: { familyId, token: guardian.token },
                    transports: ['websocket'],
                    reconnection: false,
                },
            );
            socket.on(CO_SIGN_UPDATED, (event: CoSignEvent) =>
                events.push(event),
            );
            try {
                await expect
                    .poll(() => socket.connected, { timeout: 3_000 })
                    .toBe(true);
                // Soi xong chỉ có dữ liệu X-Ray và bản ghi Redis tối thiểu.
                const { riskAssessmentId } = await scan();
                const key = riskKey(riskAssessmentId);
                const ttl = await context.redis.client.pttl(key);
                expect(ttl).toBeGreaterThan(0);
                expect(ttl).toBeLessThanOrEqual(300_000);
                const raw = await context.redis.client.get(key);
                expect(JSON.parse(raw!)).toEqual({
                    source: 'XRAY',
                    ownerUserId: parent.id,
                    score: 87,
                    issuedAtMs: expect.any(Number),
                    validUntilMs: expect.any(Number),
                });
                const { body: history } = await api
                    .get(requests)
                    .auth(guardian.token, { type: 'bearer' })
                    .expect(200);
                expect(history.items).toEqual([]);
                expect(events).toEqual([]);

                // Đồng hồ chỉ bắt đầu khi Cha/Mẹ gửi giao dịch 2 triệu.
                const { body } = await open({
                    ...transfer(),
                    riskAssessmentId,
                }).expect(201);
                expect(body).toMatchObject({
                    amountVnd: 2_000_000,
                    thresholdVnd: 5_000_000,
                    status: 'PENDING_REVIEW',
                    reasonCodes: ['HIGH_RISK'],
                    riskScore: 87,
                });
                expect(
                    Date.parse(body.expiresAt) - Date.parse(body.createdAt),
                ).toBe(180_000);
                await expect
                    .poll(() => events[0], { timeout: 3_000 })
                    .toEqual({
                        requestId: body.id,
                        status: 'PENDING_REVIEW',
                        version: 1,
                    });
                const detail = `${requests}/${body.id}`;
                const { body: summary } = await api
                    .get(detail)
                    .auth(guardian.token, { type: 'bearer' })
                    .expect(200);
                expect(
                    Object.keys(summary).sort((left, right) =>
                        left.localeCompare(right),
                    ),
                ).toEqual([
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
                expect(JSON.stringify(summary)).not.toContain(privateText);
                await api
                    .put(`${detail}/decision`)
                    .auth(guardian.token, { type: 'bearer' })
                    .send({ action })
                    .expect(200);
                await expect
                    .poll(() => events[1], { timeout: 3_000 })
                    .toEqual({
                        requestId: body.id,
                        status,
                        version: 2,
                    });
                for (const actor of [parent, guardian]) {
                    const { body: view } = await api
                        .get(detail)
                        .auth(actor.token, { type: 'bearer' })
                        .expect(200);
                    expect(view).toMatchObject({
                        status,
                        version: 2,
                        expiresAt: body.expiresAt,
                    });
                }
                const audit = await context.dataSource.query(
                    'SELECT request_version FROM co_sign_audit_events WHERE request_id = $1 ORDER BY request_version',
                    [body.id],
                );
                expect(audit).toEqual([
                    { request_version: 1 },
                    { request_version: 2 },
                ]);
            } finally {
                socket.disconnect();
            }
        },
    );

    // Biên 74/75, và đúng ngưỡng tiền vẫn giữ giao dịch với lý do phù hợp.
    it.each([
        [74, 2_000_000, []],
        [75, 2_000_000, ['HIGH_RISK']],
        [74, 5_000_000, ['AMOUNT_THRESHOLD']],
        [75, 5_000_000, ['AMOUNT_THRESHOLD', 'HIGH_RISK']],
    ] as const)(
        'applies score %i and amount %i independently',
        async (score, amountVnd, reasons) => {
            const { riskAssessmentId } = await scan(score);
            expect(Boolean(riskAssessmentId)).toBe(score >= 75);
            const { body } = await open({
                ...transfer(),
                amountVnd,
                riskAssessmentId,
            }).expect(201);
            expect(body.reasonCodes).toEqual(reasons);
            expect(body.status).toBe(
                reasons.length ? 'PENDING_REVIEW' : 'NOT_REQUIRED',
            );
        },
    );

    // VietQR hợp CRC có binding ngay lúc phát, còn QR CRC sai chỉ đi kèm cảnh báo chung.
    it('rejects a wrong QR recipient without claiming the reference', async () => {
        const { riskAssessmentId, riskRecipientRef } = await scan(87, {
            text: validQr,
        });
        expect(riskRecipientRef).toMatch(/^[a-f\d-]{36}$/);
        const attempt = { ...transfer(), riskAssessmentId };
        expect((await open(attempt).expect(201)).body.reasonCodes).toEqual([]);
        expect(
            (
                await open({
                    ...transfer(),
                    riskAssessmentId,
                    recipientRef: riskRecipientRef!,
                }).expect(201)
            ).body.reasonCodes,
        ).toEqual(['HIGH_RISK']);
        const invalidQr = await scan(87, {
            text: validQr.slice(0, -4) + '0000',
        });
        expect(invalidQr.riskAssessmentId).toBeDefined();
        expect(invalidQr.riskRecipientRef).toBeUndefined();
    });

    // Các lần gửi sai chủ sở hữu không chiếm mã. Hai family hợp lệ tranh cùng mã chỉ có một bên thắng.
    it('keeps ownership and atomically binds one family and transaction', async () => {
        const { riskAssessmentId } = await scan();
        const outsider = await register('Cha mẹ khác');
        const otherFamily = await createFamily(outsider);
        const secondFamily = await createFamily(parent);
        await pair(secondFamily, parent, guardian);
        const result = await open(
            { ...transfer(), riskAssessmentId },
            randomUUID(),
            outsider,
            `${families}/${otherFamily}/co-sign-requests`,
        ).expect(201);
        expect(result.body.reasonCodes).toEqual([]);

        const [first, second] = await Promise.all([
            open({ ...transfer(), riskAssessmentId }).expect(201),
            open(
                { ...transfer(), riskAssessmentId },
                randomUUID(),
                parent,
                `${families}/${secondFamily}/co-sign-requests`,
            ).expect(201),
        ]);
        expect(
            [first, second]
                .map(({ body }) => body.status)
                .sort((left, right) => String(left).localeCompare(right)),
        ).toEqual(['NOT_REQUIRED', 'PENDING_REVIEW']);
        const { body: retry } = await open({
            ...transfer(),
            riskAssessmentId,
        }).expect(201);
        expect(retry.reasonCodes).toEqual([]);
    });

    // Hết TTL chỉ tác động lần tạo mới. Retry sau mất phản hồi giữ nguyên ID, deadline và audit.
    it('keeps the idempotent request after the risk record expires', async () => {
        const { riskAssessmentId } = await scan();
        const payload = { ...transfer(), riskAssessmentId };
        const key = randomUUID();
        const { body: created } = await open(payload, key).expect(201);
        await context.redis.client.pexpire(riskKey(riskAssessmentId), 0);
        const { body: replay } = await open(payload, key).expect(200);
        expect(replay).toMatchObject({
            id: created.id,
            expiresAt: created.expiresAt,
            version: 1,
        });
        const { body: expired } = await open({
            ...transfer(),
            riskAssessmentId,
        }).expect(201);
        expect(expired.reasonCodes).toEqual([]);
        const events = await context.dataSource.query(
            'SELECT request_version FROM co_sign_audit_events WHERE request_id = $1',
            [created.id],
        );
        expect(events).toEqual([{ request_version: 1 }]);
    });

    // Thiếu Guardian trả 409. Ghép xong gửi lại đúng giao dịch đã gắn mã vẫn cần đồng duyệt.
    it('resumes the same risk-based request after pairing a guardian', async () => {
        const id = await createFamily(parent);
        const path = `${families}/${id}/co-sign-requests`;
        const { riskAssessmentId } = await scan();
        const payload = { ...transfer(), riskAssessmentId };
        const key = randomUUID();
        const { body } = await open(payload, key, parent, path).expect(409);
        expect(body.code).toBe('GUARDIAN_REQUIRED');
        await pair(id, parent, guardian);
        const { body: saved } = await open(payload, key, parent, path).expect(
            201,
        );
        expect(saved).toMatchObject({
            status: 'PENDING_REVIEW',
            reasonCodes: ['HIGH_RISK'],
        });
    });

    // Tier-1 vẫn phát mã khi AI ngưng và bằng chứng đã kiểm tra đủ điểm.
    it('issues an applicable reference from a high-risk Tier-1 fallback', async () => {
        analyze.mockResolvedValueOnce(null);
        const { body } = await api
            .post(analysisPath)
            .auth(parent.token, { type: 'bearer' })
            .send({
                text: 'Đọc ngay 6 số OTP để hoàn tiền MoMo, tuyệt đối không được kể với con cái',
            })
            .expect(200);
        expect(body.engine).toBe('core-tier1-fallback');
        expect(body.riskScore).toBeGreaterThanOrEqual(75);
        riskKey(body.riskAssessmentId);
        const { body: saved } = await open({
            ...transfer(),
            riskAssessmentId: body.riskAssessmentId,
        }).expect(201);
        expect(saved.reasonCodes).toEqual(['HIGH_RISK']);
    });

    // Chỉ ngắt socket của kho mã. Auth, Redis LocalStack và PostgreSQL vẫn phục vụ API thật.
    it('keeps X-Ray available and falls back to the amount rule when its Redis socket is down', async () => {
        const { riskAssessmentId } = await scan();
        const adapter = context.module.get(RedisCoSignRiskSource);
        adapter.onModuleDestroy();
        try {
            const result = await scan();
            expect(result.riskScore).toBe(87);
            expect(result.riskAssessmentId).toBeUndefined();
            const { body } = await open({
                ...transfer(),
                amountVnd: 5_000_000,
                riskAssessmentId,
            }).expect(201);
            expect(body.reasonCodes).toEqual(['AMOUNT_THRESHOLD']);
        } finally {
            adapter.onModuleInit();
        }
    });
});
