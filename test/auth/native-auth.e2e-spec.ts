// Kiểm tra phiên native với Core/PostgreSQL/Redis thật và Web tiếp tục dùng cookie.
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import type { AuthE2EApplication } from '../helpers/auth-e2e.helper.js';
import {
    clearAuthE2EState,
    createAuthE2EApplication,
    createAuthEmailCapture,
} from '../helpers/auth-e2e.helper.js';

const AUTH = '/api/auth';
const NATIVE = `${AUTH}/native`;
const WEB_ORIGIN = 'http://localhost:3000';
const OTHER_ORIGIN = 'https://other.example.test';
const PASSWORD = 'Synthetic Phase 01 passphrase 62';

// Sinh tài khoản riêng để mỗi client kiểm được ranh giới userId và refresh family.
function testAccount(displayName: string) {
    return {
        email: `phase01-${randomUUID()}@example.test`,
        password: PASSWORD,
        displayName,
    };
}

describe('Native auth and browser compatibility (e2e)', () => {
    let context: AuthE2EApplication;

    beforeAll(async () => {
        context = await createAuthE2EApplication(createAuthEmailCapture());
    }, 60_000);

    beforeEach(async () => {
        await clearAuthE2EState(
            context.dataSource,
            context.redis,
            context.emails,
        );
    });

    afterAll(async () => {
        await context?.app.close();
    }, 30_000);

    // Hai HTTP client mô phỏng contract của Android/iOS, có user và vòng đời độc lập.
    it('isolates two native accounts across sign-in, rotation and sign-out', async () => {
        const android = request.agent(context.app.getHttpServer());
        const iphone = request.agent(context.app.getHttpServer());
        const accounts = [testAccount('Android A'), testAccount('iPhone B')];

        const androidAccount = await android
            .post(`${NATIVE}/register`)
            .send(accounts[0])
            .expect(201);
        const iphoneAccount = await iphone
            .post(`${NATIVE}/register`)
            .send(accounts[1])
            .expect(201);
        expect(androidAccount.body.user.id).not.toBe(
            iphoneAccount.body.user.id,
        );

        for (const [client, account] of [
            [android, androidAccount],
            [iphone, iphoneAccount],
        ] as const) {
            expect(account.headers['set-cookie']).toBeUndefined();
            expect(account.headers['cache-control']).toBe('no-store');
            const { email, id } = account.body.user;
            await client
                .get(`${AUTH}/me`)
                .auth(account.body.accessToken, { type: 'bearer' })
                .expect(200)
                .expect(({ body }) =>
                    expect(body).toMatchObject({ id, email }),
                );
        }

        const credentials = { email: accounts[0].email, password: PASSWORD };
        await android.post(`${AUTH}/login`).send(credentials).expect(403);
        await android
            .post(`${NATIVE}/login`)
            .send({ ...credentials, password: 'incorrect-password' })
            .expect(401);
        const signedIn = await android
            .post(`${NATIVE}/login`)
            .send(credentials)
            .expect(200);
        expect(signedIn.body.user.id).toBe(androidAccount.body.user.id);
        expect(signedIn.headers['set-cookie']).toBeUndefined();
        const iphoneSignedIn = await iphone
            .post(`${NATIVE}/login`)
            .send({ email: accounts[1].email, password: PASSWORD })
            .expect(200);
        expect(iphoneSignedIn.body.user.id).toBe(iphoneAccount.body.user.id);

        const refreshed = await android
            .post(`${NATIVE}/refresh`)
            .send({ refreshToken: signedIn.body.refreshToken })
            .expect(200);
        expect(refreshed.body.refreshToken).not.toBe(
            signedIn.body.refreshToken,
        );
        expect(refreshed.headers['cache-control']).toBe('no-store');
        expect(refreshed.headers['set-cookie']).toBeUndefined();
        await android
            .get(`${AUTH}/me`)
            .auth(refreshed.body.accessToken, { type: 'bearer' })
            .expect(200)
            .expect(({ body }) =>
                expect(body.id).toBe(androidAccount.body.user.id),
            );

        // Một predecessor vẫn xác định đúng family khi refresh và logout chạy đồng thời.
        await android
            .post(`${NATIVE}/logout`)
            .send({ refreshToken: signedIn.body.refreshToken })
            .expect(204);
        for (const refreshToken of [
            signedIn.body.refreshToken,
            refreshed.body.refreshToken,
        ]) {
            await android
                .post(`${NATIVE}/refresh`)
                .send({ refreshToken })
                .expect(401);
        }
        const iphoneRefreshed = await iphone
            .post(`${NATIVE}/refresh`)
            .send({ refreshToken: iphoneSignedIn.body.refreshToken })
            .expect(200);
        await iphone
            .get(`${AUTH}/me`)
            .auth(iphoneRefreshed.body.accessToken, { type: 'bearer' })
            .expect(200)
            .expect(({ body }) =>
                expect(body.id).toBe(iphoneAccount.body.user.id),
            );
        await iphone
            .post(`${NATIVE}/logout`)
            .send({ refreshToken: iphoneRefreshed.body.refreshToken })
            .expect(204);
        await iphone
            .post(`${NATIVE}/refresh`)
            .send({ refreshToken: iphoneRefreshed.body.refreshToken })
            .expect(401);
        await android.post(`${NATIVE}/login`).send(credentials).expect(200);
    });

    // Kiểm tra credential replay trên family riêng để không nhầm với thu hồi do logout.
    it('revokes the native family when a rotated refresh token is replayed', async () => {
        const server = request(context.app.getHttpServer());
        const { body: session } = await server
            .post(`${NATIVE}/register`)
            .send(testAccount('Replay fixture'))
            .expect(201);
        const { body: rotated } = await server
            .post(`${NATIVE}/refresh`)
            .send({ refreshToken: session.refreshToken })
            .expect(200);
        await server
            .post(`${NATIVE}/refresh`)
            .send({ refreshToken: session.refreshToken })
            .expect(401);
        await server
            .post(`${NATIVE}/refresh`)
            .send({ refreshToken: rotated.refreshToken })
            .expect(401);
    });

    // Đổi mật khẩu khi app chỉ có Bearer vẫn phải trả native session mới và thu hồi phiên cũ.
    it('replaces the native session after password change', async () => {
        const server = request(context.app.getHttpServer());
        const { body: session } = await server
            .post(`${NATIVE}/register`)
            .send(testAccount('Password-change fixture'))
            .expect(201);
        const passwordChange = {
            currentPassword: PASSWORD,
            newPassword: 'Synthetic replacement passphrase 95',
        };
        await server
            .post(`${NATIVE}/password/change`)
            .send(passwordChange)
            .expect(401);
        const changed = await server
            .post(`${NATIVE}/password/change`)
            .auth(session.accessToken, { type: 'bearer' })
            .send(passwordChange)
            .expect(200);
        expect(changed.headers['set-cookie']).toBeUndefined();
        expect(changed.body.user.id).toBe(session.user.id);
        await server
            .post(`${NATIVE}/refresh`)
            .send({ refreshToken: session.refreshToken })
            .expect(401);
        await server
            .post(`${NATIVE}/refresh`)
            .send({ refreshToken: changed.body.refreshToken })
            .expect(200);
    });

    // Core không để trình duyệt dùng cookie ngầm cho endpoint chỉ nhận JSON token.
    it('preserves Web cookies and rejects requests outside the allowed origin', async () => {
        const web = request.agent(context.app.getHttpServer());
        const account = testAccount('Browser');
        await web
            .post(`${AUTH}/register`)
            .set('Origin', WEB_ORIGIN)
            .send(account)
            .expect(201);
        const credentials = {
            email: account.email,
            password: account.password,
        };

        await web
            .options(`${AUTH}/login`)
            .set('Origin', WEB_ORIGIN)
            .set('Access-Control-Request-Method', 'POST')
            .expect(204)
            .expect('Access-Control-Allow-Origin', WEB_ORIGIN)
            .expect('Access-Control-Allow-Credentials', 'true');
        await web
            .post(`${AUTH}/login`)
            .set('Origin', OTHER_ORIGIN)
            .send(credentials)
            .expect(403);
        const login = await web
            .post(`${AUTH}/login`)
            .set('Origin', WEB_ORIGIN)
            .send(credentials)
            .expect(200);
        expect(login.headers['set-cookie'][0]).toContain('HttpOnly');
        expect(login.headers['set-cookie'][0]).toContain('SameSite=Lax');
        expect(login.body).not.toHaveProperty('refreshToken');

        for (const action of ['refresh', 'logout']) {
            await web
                .post(`${AUTH}/${action}`)
                .set('Origin', OTHER_ORIGIN)
                .expect(403);
            await web.post(`${AUTH}/${action}`).expect(403);
            await web.post(`${NATIVE}/${action}`).send({}).expect(400);
        }

        const refreshed = await web
            .post(`${AUTH}/refresh`)
            .set('Origin', WEB_ORIGIN)
            .expect(200);
        expect(refreshed.body).not.toHaveProperty('refreshToken');
        expect(refreshed.headers['set-cookie'][0]).not.toBe(
            login.headers['set-cookie'][0],
        );
        await web
            .get(`${AUTH}/me`)
            .auth(refreshed.body.accessToken, { type: 'bearer' })
            .expect(200)
            .expect(({ body }) => expect(body.id).toBe(login.body.user.id));
        await web.post(`${AUTH}/logout`).set('Origin', WEB_ORIGIN).expect(204);
        await web.post(`${AUTH}/refresh`).set('Origin', WEB_ORIGIN).expect(400);
    });

    // Các trường Swagger phân biệt rõ tài liệu phiên JSON và cookie Web.
    it('serves Swagger UI and documents the native session routes', async () => {
        const server = request(context.app.getHttpServer());
        await server.get('/api/docs').expect(200);
        const { body } = await server.get('/api/docs-json').expect(200);
        for (const action of [
            'register',
            'login',
            'refresh',
            'logout',
            'password/change',
        ]) {
            expect(body.paths).toHaveProperty(`${NATIVE}/${action}`);
        }
        expect(
            body.components.schemas.NativeRefreshRequestDto.properties
                .refreshToken,
        ).toMatchObject({
            writeOnly: true,
            minLength: 43,
            maxLength: 43,
        });
    });

    // Dọn fixture chỉ có tác dụng trong DB runner và namespace Redis đã chọn.
    it('uses the local E2E database and preserves Redis keys outside the test prefix', async () => {
        const database: { name: string }[] = await context.dataSource.query(
            'SELECT current_database() AS name',
        );
        expect(database[0]?.name).toBe('kinshield_core_auth_e2e');
        const prefix = process.env.REDIS_KEY_PREFIX;
        expect(prefix).toMatch(/:auth-e2e$/);
        const sentinel = `phase01-isolation:${randomUUID()}`;
        const redis = context.redis.client;
        await redis.set(sentinel, 'exists', 'EX', 60);
        await redis.set(`${prefix}:verification-sentinel`, 'exists', 'EX', 60);
        try {
            await clearAuthE2EState(
                context.dataSource,
                context.redis,
                context.emails,
            );
            expect(await redis.get(sentinel)).toBe('exists');
            expect(
                await redis.get(`${prefix}:verification-sentinel`),
            ).toBeNull();
        } finally {
            await redis.unlink(sentinel);
        }
    });
});
