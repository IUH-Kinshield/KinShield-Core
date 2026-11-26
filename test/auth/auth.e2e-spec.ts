// Kiểm tra hợp đồng HTTP auth trên PostgreSQL và Redis thật nhưng được cô lập khỏi hạ tầng local.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { AuthE2EApplication } from '../helpers/auth-e2e.helper.js';
import {
    clearAuthE2EState,
    createAuthEmailCapture,
    createAuthE2EApplication,
    waitForCondition,
    waitForValue,
} from '../helpers/auth-e2e.helper.js';

const API_ORIGIN = 'http://localhost:3000';
const AUTH_PATH = '/api/auth';
const REFRESH_COOKIE = 'kinshield_refresh';
const PASSWORD = 'A correct horse battery staple 27';
const NEW_PASSWORD = 'A different horse battery staple 29';

type RegistrationBody = {
    email: string;
    displayName: string;
    password: string;
};

type RefreshTokenRow = {
    family_id: string;
    used_at: Date | null;
};

type AuthUserRow = {
    auth_version: number;
    email_verified_at: Date | null;
    password_hash: string;
};

// Cấp email riêng cho từng test để tác vụ reset chạy nền không ảnh hưởng case khác.
function createRegistrationBody(): RegistrationBody {
    return {
        email: `user-${randomUUID()}@example.test`,
        displayName: 'KinShield Test User',
        password: PASSWORD,
    };
}

// Lấy cặp Set-Cookie đầu tiên để không gửi thuộc tính cookie ngược lại thành request header.
function cookiePair(response: request.Response): string {
    const header = response.headers['set-cookie'];
    const firstHeader = Array.isArray(header) ? header[0] : header;
    if (!firstHeader) {
        throw new Error('Expected refresh cookie in the response');
    }
    return firstHeader.split(';', 1)[0];
}

// Chỉ đọc giá trị opaque từ refresh cookie host-only.
function cookieValue(pair: string): string {
    const separator = pair.indexOf('=');
    return pair.slice(separator + 1);
}

// Băm refresh token thành base64url như auth package để kiểm tra khóa persisted.
function hashRefreshToken(token: string): string {
    return createHash('sha256').update(token).digest('base64url');
}

// Tạo access token ký hợp lệ nhưng đã hết hạn để kiểm tra ranh giới xác minh.
function createExpiredAccessToken(userId: string, authVersion: number): string {
    const header = Buffer.from(
        JSON.stringify({ alg: 'HS256', typ: 'at+jwt' }),
    ).toString('base64url');
    const now = Math.floor(Date.now() / 1000);
    const payload = Buffer.from(
        JSON.stringify({
            iss: process.env.AUTH_JWT_ISSUER,
            aud: process.env.AUTH_JWT_AUDIENCE,
            sub: userId,
            authVersion,
            iat: now - 120,
            exp: now - 60,
        }),
    ).toString('base64url');
    const unsigned = `${header}.${payload}`;
    const signature = createHmac('sha256', process.env.AUTH_JWT_SECRET ?? '')
        .update(unsigned)
        .digest('base64url');
    return `${unsigned}.${signature}`;
}

// Đọc refresh family để assertion database mà không để lộ nội dung token.
async function findRefreshTokenRow(
    context: AuthE2EApplication,
    token: string,
): Promise<RefreshTokenRow> {
    const [row] = (await context.dataSource.query(
        'SELECT family_id, used_at FROM auth_refresh_tokens WHERE id = $1',
        [hashRefreshToken(token)],
    )) as RefreshTokenRow[];
    if (!row) {
        throw new Error('Expected refresh token row');
    }
    return row;
}

// Tìm đúng OTP key trong namespace cô lập; test không đọc hay in mã xác minh.
async function findEmailOtpKey(context: AuthE2EApplication): Promise<string> {
    const namespace = process.env.REDIS_KEY_PREFIX;
    if (!namespace) {
        throw new Error('REDIS_KEY_PREFIX must isolate auth E2E keys');
    }

    let cursor = '0';
    const keys: string[] = [];
    do {
        const [nextCursor, batch] = await context.redis.client.scan(
            cursor,
            'MATCH',
            `${namespace}:auth:email-verification-otp:*`,
            'COUNT',
            100,
        );
        keys.push(...batch);
        cursor = nextCursor;
    } while (cursor !== '0');

    if (keys.length !== 1) {
        throw new Error('Expected exactly one email verification OTP key');
    }
    return keys[0];
}

describe('Auth API (e2e)', () => {
    let context: AuthE2EApplication;
    let app: INestApplication;

    beforeAll(async () => {
        context = await createAuthE2EApplication(createAuthEmailCapture());
        app = context.app;
    }, 60_000);

    afterAll(async () => {
        await app?.close();
    }, 30_000);

    beforeEach(async () => {
        await clearAuthE2EState(
            context.dataSource,
            context.redis,
            context.emails,
        );
    });

    it('should register and sign in immediately while storing only a password hash', async () => {
        // GIVEN: Email mới, tên hiển thị và passphrase dài.
        const body = createRegistrationBody();

        // WHEN: Đăng ký từ frontend origin được cho phép.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);

        // THEN: API trả access token và DTO user an toàn; refresh chỉ nằm trong cookie HttpOnly.
        expect(response.body).toMatchObject({
            tokenType: 'Bearer',
            expiresIn: 900,
            user: {
                email: body.email,
                displayName: body.displayName,
                emailVerified: false,
            },
        });
        expect(response.body.accessToken).toEqual(expect.any(String));
        expect(response.body).not.toHaveProperty('refreshToken');
        expect(response.body.user).not.toHaveProperty('passwordHash');

        const cookie = response.headers['set-cookie'][0] as string;
        expect(cookie).toContain(`${REFRESH_COOKIE}=`);
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Lax');
        expect(cookie).toContain('Path=/api/auth');
        expect(cookie).toContain('Max-Age=2592000');
        expect(cookie).not.toContain('Secure');

        // THEN: PostgreSQL lưu kết quả scrypt và email xác minh đầu tiên được ghi nhận.
        const [user] = (await context.dataSource.query(
            'SELECT auth_version, email_verified_at, password_hash FROM auth_users WHERE email = $1',
            [body.email],
        )) as AuthUserRow[];
        expect(user.auth_version).toBe(1);
        expect(user.email_verified_at).toBeNull();
        expect(user.password_hash).toMatch(/^\$scrypt\$/);
        expect(user.password_hash).not.toBe(body.password);
        expect(context.emails.emails.verificationCodes).toHaveLength(1);
        expect(context.emails.emails.verificationCodes[0].code).toMatch(
            /^\d{6}$/,
        );

        // THEN: Redis chỉ giữ digest có TTL ngắn, không giữ mã OTP đọc được.
        const otpKey = await findEmailOtpKey(context);
        const otpDigest = await context.redis.client.hget(otpKey, 'digest');
        const otpTtl = await context.redis.client.ttl(otpKey);
        expect(otpDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(otpDigest).not.toBe(
            context.emails.emails.verificationCodes[0].code,
        );
        expect(otpTtl).toBeGreaterThan(0);
        expect(otpTtl).toBeLessThanOrEqual(600);
    });

    it('should reject case-insensitive duplicate email registration', async () => {
        // GIVEN: Tài khoản đã đăng ký bằng email chuẩn hóa.
        const body = createRegistrationBody();
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);

        // WHEN: Đăng ký lại email đó nhưng đổi kiểu chữ.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send({ ...body, email: body.email.toUpperCase() })
            .expect(409);

        // THEN: Unique index ngăn tạo tài khoản thứ hai.
        expect(response.body.message).toContain('already exists');
        const [{ count }] = (await context.dataSource.query(
            'SELECT COUNT(*)::int AS count FROM auth_users',
        )) as Array<{ count: number }>;
        expect(count).toBe(1);
    });

    it('should reject a passphrase shorter than the account policy', async () => {
        // GIVEN: Dữ liệu đăng ký có password quá ngắn.
        const body = { ...createRegistrationBody(), password: 'TooShort12345' };

        // WHEN: Gửi request đăng ký không hợp lệ.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(400);

        // THEN: Validation từ chối trước khi tạo user.
        expect(response.body.message).toEqual(
            expect.arrayContaining([expect.stringContaining('password')]),
        );
        const [{ count }] = (await context.dataSource.query(
            'SELECT COUNT(*)::int AS count FROM auth_users',
        )) as Array<{ count: number }>;
        expect(count).toBe(0);
    });

    it('should reject cookie-setting requests from an untrusted origin', async () => {
        // GIVEN: Dữ liệu đăng ký hợp lệ nhưng không có browser origin đáng tin.
        const body = createRegistrationBody();

        // WHEN: Đăng ký mà thiếu Origin được cho phép.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .send(body)
            .expect(403);

        // THEN: Bảo vệ login-CSRF từ chối trước khi tạo tài khoản.
        expect(response.body.message).toBe('Request origin is not allowed');
        const [{ count }] = (await context.dataSource.query(
            'SELECT COUNT(*)::int AS count FROM auth_users',
        )) as Array<{ count: number }>;
        expect(count).toBe(0);
    });

    it('should login with normalized email and issue a new refresh family', async () => {
        // GIVEN: Tài khoản đã đăng ký cùng password hợp lệ.
        const body = createRegistrationBody();
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);

        // WHEN: Đăng nhập bằng email viết hoa.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/login`)
            .set('Origin', API_ORIGIN)
            .send({ email: body.email.toUpperCase(), password: body.password })
            .expect(200);

        // THEN: API phát access token mới và refresh cookie chỉ thuộc host hiện tại.
        expect(response.body).toMatchObject({
            tokenType: 'Bearer',
            expiresIn: 900,
            user: { email: body.email, emailVerified: false },
        });
        expect(response.body.accessToken).toEqual(expect.any(String));
        expect(response.headers['set-cookie'][0]).toContain('HttpOnly');
    });

    it('should return the current account for a valid access JWT', async () => {
        // GIVEN: Đăng ký mới đã trả access token được ký.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);

        // WHEN: Gọi endpoint tài khoản hiện tại bằng token đó.
        const response = await request(app.getHttpServer())
            .get(`${AUTH_PATH}/me`)
            .set('Authorization', `Bearer ${registration.body.accessToken}`)
            .expect(200);

        // THEN: Dữ liệu mới được lấy từ PostgreSQL và không có trường credential trong response.
        expect(response.body).toMatchObject({
            id: registration.body.user.id,
            email: body.email,
            displayName: body.displayName,
            emailVerified: false,
        });
        expect(response.body).not.toHaveProperty('passwordHash');
    });

    it('should reject protected routes without an access token', async () => {
        // GIVEN: Request không có Authorization header.

        // WHEN: Gọi endpoint tài khoản được bảo vệ.
        const response = await request(app.getHttpServer())
            .get(`${AUTH_PATH}/me`)
            .expect(401);

        // THEN: Authentication guard toàn cục từ chối request chưa đăng nhập.
        expect(response.body.statusCode).toBe(401);
    });

    it('should reject a malformed access token', async () => {
        // GIVEN: Token không phải JWT được ký hợp lệ.

        // WHEN: Gọi endpoint được bảo vệ bằng token sai định dạng.
        const response = await request(app.getHttpServer())
            .get(`${AUTH_PATH}/me`)
            .set('Authorization', 'Bearer not.a.jwt')
            .expect(401);

        // THEN: API không trả chi tiết token lỗi cho caller.
        expect(response.body.statusCode).toBe(401);
    });

    it('should reject an expired JWT even when its signature is valid', async () => {
        // GIVEN: Tài khoản thật và JWT ký đúng nhưng exp đã ở quá khứ.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const expiredToken = createExpiredAccessToken(
            registration.body.user.id,
            1,
        );

        // WHEN: Gọi endpoint được bảo vệ bằng token hết hạn.
        const response = await request(app.getHttpServer())
            .get(`${AUTH_PATH}/me`)
            .set('Authorization', `Bearer ${expiredToken}`)
            .expect(401);

        // THEN: Kiểm tra exp từ chối token trước khi trả dữ liệu user.
        expect(response.body.statusCode).toBe(401);
    });

    it('should rotate a refresh token and mark its predecessor as used', async () => {
        // GIVEN: Trình duyệt đã đăng nhập đang giữ refresh cookie ban đầu.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const oldCookie = cookiePair(registration);
        const oldToken = cookieValue(oldCookie);

        // WHEN: Gửi refresh cookie HttpOnly ban đầu để làm mới phiên.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/refresh`)
            .set('Origin', API_ORIGIN)
            .set('Cookie', oldCookie)
            .expect(200);

        // THEN: Cookie nhận token mới và token tiền nhiệm được đánh dấu đã dùng nguyên tử.
        const newCookie = cookiePair(response);
        expect(cookieValue(newCookie)).not.toBe(oldToken);
        expect(response.body).toMatchObject({
            tokenType: 'Bearer',
            expiresIn: 900,
        });
        const oldTokenRow = await findRefreshTokenRow(context, oldToken);
        expect(oldTokenRow.used_at).toBeInstanceOf(Date);
        const newTokenRow = await findRefreshTokenRow(
            context,
            cookieValue(newCookie),
        );
        expect(newTokenRow.family_id).toBe(oldTokenRow.family_id);
    });

    it('should revoke the whole refresh family when a rotated token is replayed', async () => {
        // GIVEN: Refresh token ban đầu đã tạo token kế nhiệm.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const originalCookie = cookiePair(registration);
        const originalToken = cookieValue(originalCookie);
        const successor = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/refresh`)
            .set('Origin', API_ORIGIN)
            .set('Cookie', originalCookie)
            .expect(200);
        const family = await findRefreshTokenRow(context, originalToken);

        // WHEN: Gửi lại token đã được sử dụng.
        const replay = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/refresh`)
            .set('Origin', API_ORIGIN)
            .set('Cookie', originalCookie)
            .expect(401);

        // THEN: Dùng lại token thu hồi cả family, kể cả token kế nhiệm đã lưu trước đó.
        expect(replay.body.statusCode).toBe(401);
        const revokedFamilies = (await context.dataSource.query(
            'SELECT family_id FROM auth_revoked_refresh_families WHERE family_id = $1',
            [family.family_id],
        )) as Array<{ family_id: string }>;
        expect(revokedFamilies).toHaveLength(1);
        const successorCookie = cookiePair(successor);
        expect(cookieValue(successorCookie)).not.toBe(originalToken);
    });

    it('should reject a refresh successor after its family token was replayed', async () => {
        // GIVEN: Refresh family có token kế nhiệm và token gốc đã bị gửi lại.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const originalCookie = cookiePair(registration);
        const successor = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/refresh`)
            .set('Origin', API_ORIGIN)
            .set('Cookie', originalCookie)
            .expect(200);
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/refresh`)
            .set('Origin', API_ORIGIN)
            .set('Cookie', originalCookie)
            .expect(401);

        // WHEN: Client thử refresh bằng token kế nhiệm từng hợp lệ.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/refresh`)
            .set('Origin', API_ORIGIN)
            .set('Cookie', cookiePair(successor))
            .expect(401);

        // THEN: Marker replay ở cấp family vô hiệu mọi refresh token con.
        expect(response.body.statusCode).toBe(401);
    });

    it('should allow one concurrent refresh and revoke the family after reuse', async () => {
        // GIVEN: Hai request cùng giữ refresh cookie chưa dùng.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const originalCookie = cookiePair(registration);

        // WHEN: Cả hai request cùng xoay token một lần.
        const responses = await Promise.all(
            Array.from({ length: 2 }, () =>
                request(app.getHttpServer())
                    .post(`${AUTH_PATH}/refresh`)
                    .set('Origin', API_ORIGIN)
                    .set('Cookie', originalCookie),
            ),
        );

        // THEN: Compare-and-set chỉ cho một request thắng; phát hiện replay sẽ thu hồi cả token kế nhiệm.
        expect(
            responses
                .map(({ status }) => status)
                .sort((first, second) => first - second),
        ).toEqual([200, 401]);
        const winner = responses.find(({ status }) => status === 200);
        if (!winner) {
            throw new Error('Expected one request to win refresh rotation');
        }
        const successorCookie = cookiePair(winner);
        const successorResponse = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/refresh`)
            .set('Origin', API_ORIGIN)
            .set('Cookie', successorCookie)
            .expect(401);
        expect(successorResponse.body.statusCode).toBe(401);
    });

    it('should revoke the current family and clear the refresh cookie on logout', async () => {
        // GIVEN: Trình duyệt đã đăng nhập đang giữ refresh cookie còn hiệu lực.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const refreshCookie = cookiePair(registration);
        const refreshToken = cookieValue(refreshCookie);
        const tokenRow = await findRefreshTokenRow(context, refreshToken);

        // WHEN: Đăng xuất bằng cookie đó.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/logout`)
            .set('Origin', API_ORIGIN)
            .set('Cookie', refreshCookie)
            .expect(204);

        // THEN: Marker family được lưu và trình duyệt nhận lệnh xóa cookie.
        const deletionCookie = response.headers['set-cookie'][0] as string;
        expect(deletionCookie).toContain(`${REFRESH_COOKIE}=`);
        expect(deletionCookie).toContain('Expires=Thu, 01 Jan 1970');
        const revoked = (await context.dataSource.query(
            'SELECT family_id FROM auth_revoked_refresh_families WHERE family_id = $1',
            [tokenRow.family_id],
        )) as Array<{ family_id: string }>;
        expect(revoked).toHaveLength(1);
    });

    it('should verify an email using the captured OTP exactly once', async () => {
        // GIVEN: Đăng ký đã gửi OTP tới email đang lưu trên tài khoản.
        const body = createRegistrationBody();
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const otp = context.emails.emails.verificationCodes[0];

        // WHEN: Gửi email cùng OTP bằng POST tới endpoint xác minh.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/email/verify`)
            .send({ email: body.email, code: otp.code })
            .expect(200);

        // THEN: Email tài khoản được xác minh, key Redis bị xóa và mã không thể phát lại.
        expect(response.body).toEqual({ emailVerified: true });
        const [user] = (await context.dataSource.query(
            'SELECT email_verified_at FROM auth_users WHERE email = $1',
            [body.email],
        )) as Array<{ email_verified_at: Date | null }>;
        expect(user.email_verified_at).toBeInstanceOf(Date);

        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/email/verify`)
            .send({ email: body.email, code: otp.code })
            .expect(400);
    });

    it('should reject an OTP after its Redis TTL expires', async () => {
        // GIVEN: Tài khoản đã đăng ký và mã còn trong Redis.
        const body = createRegistrationBody();
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const otp = context.emails.emails.verificationCodes[0];
        const otpKey = await findEmailOtpKey(context);
        await context.redis.client.pexpire(otpKey, 1_000);
        await waitForCondition(async () => {
            return (await context.redis.client.exists(otpKey)) === 0;
        });

        // WHEN: Gửi OTP sau khi Redis đã hết hạn key.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/email/verify`)
            .send({ email: body.email, code: otp.code })
            .expect(400);

        // THEN: Hết hạn và mã sai có cùng response công khai.
        expect(response.body.message).toBe(
            'Verification code is invalid or expired',
        );
    });

    it('should resend an OTP to the authenticated unverified account', async () => {
        // GIVEN: Đăng ký đã tạo phiên và gửi OTP đầu tiên.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);

        // WHEN: Chủ phiên yêu cầu gửi lại mã xác minh.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/email/verification`)
            .set('Authorization', `Bearer ${registration.body.accessToken}`)
            .expect(202);

        // THEN: API giữ phản hồi chung, gửi mã mới tới cùng email và mã mới xác minh được.
        expect(response.body.message).toBe(
            'If the account needs verification, a code will be sent.',
        );
        expect(context.emails.emails.verificationCodes).toHaveLength(2);
        const resentOtp = context.emails.emails.verificationCodes[1];
        expect(resentOtp.email).toBe(body.email);
        expect(resentOtp.code).toMatch(/^\d{6}$/);
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/email/verify`)
            .send({ email: body.email, code: resentOtp.code })
            .expect(200);
    });

    it('should lock the OTP after the configured number of wrong attempts', async () => {
        // GIVEN: Tài khoản có OTP đang hoạt động.
        const body = createRegistrationBody();
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const otp = context.emails.emails.verificationCodes[0];
        const wrongCode = `${otp.code.slice(0, 5)}${(Number(otp.code[5]) + 1) % 10}`;

        // WHEN: Nhập sai năm lần rồi thử lại mã đúng đã gửi.
        for (let attempt = 0; attempt < 5; attempt += 1) {
            await request(app.getHttpServer())
                .post(`${AUTH_PATH}/email/verify`)
                .send({ email: body.email, code: wrongCode })
                .expect(400);
        }
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/email/verify`)
            .send({ email: body.email, code: otp.code })
            .expect(400);

        // THEN: Ngưỡng khóa được áp dụng và email vẫn chưa xác minh.
        expect(response.body.message).toBe(
            'Verification code is invalid or expired',
        );
        const [user] = (await context.dataSource.query(
            'SELECT email_verified_at FROM auth_users WHERE email = $1',
            [body.email],
        )) as Array<{ email_verified_at: Date | null }>;
        expect(user.email_verified_at).toBeNull();
    });

    it('should answer the same way for an unknown password-reset email', async () => {
        // GIVEN: Không có tài khoản cho email được gửi lên.
        const email = `unknown-${randomUUID()}@example.test`;

        // WHEN: Xin đặt lại mật khẩu.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/forgot`)
            .send({ email })
            .expect(202);

        // THEN: Response giữ nội dung chung và không có email nào được gửi.
        expect(response.body).toEqual({
            message:
                'If the account exists, instructions will be sent to its email address.',
        });
        expect(context.emails.emails.passwordResetLinks).toHaveLength(0);
    });

    it('should queue a reset email without revealing the account', async () => {
        // GIVEN: Tài khoản tồn tại và có thể khôi phục mật khẩu.
        const body = createRegistrationBody();
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);

        // WHEN: Xin reset cho email của tài khoản.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/forgot`)
            .send({ email: body.email })
            .expect(202);

        // THEN: API trả thông báo chung và handler nền gửi link có hạn một giờ.
        expect(response.body).toEqual({
            message:
                'If the account exists, instructions will be sent to its email address.',
        });
        const link = await waitForValue(
            () => context.emails.emails.passwordResetLinks[0],
        );
        expect(link.email).toBe(body.email);
        expect(new URL(link.url).searchParams.get('token')).toBeTruthy();
    });

    it('should reset the password, verify the proven email and revoke refresh families', async () => {
        // GIVEN: User đã đăng ký, còn refresh family và có link reset gửi nền.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const family = await findRefreshTokenRow(
            context,
            cookieValue(cookiePair(registration)),
        );
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/forgot`)
            .send({ email: body.email })
            .expect(202);
        const resetLink = await waitForValue(
            () => context.emails.emails.passwordResetLinks[0],
        );
        const resetToken = new URL(resetLink.url).searchParams.get('token');

        // WHEN: POST token dùng một lần cùng passphrase mới.
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/reset`)
            .send({ token: resetToken, password: NEW_PASSWORD })
            .expect(204);

        // THEN: Auth version, xác minh email và thu hồi family đã được lưu.
        const [user] = (await context.dataSource.query(
            'SELECT auth_version, email_verified_at FROM auth_users WHERE email = $1',
            [body.email],
        )) as Array<{ auth_version: number; email_verified_at: Date | null }>;
        expect(user.auth_version).toBe(2);
        expect(user.email_verified_at).toBeInstanceOf(Date);
        const revoked = (await context.dataSource.query(
            'SELECT family_id FROM auth_revoked_refresh_families WHERE family_id = $1',
            [family.family_id],
        )) as Array<{ family_id: string }>;
        expect(revoked).toHaveLength(1);
    });

    it('should accept the new password and reject the old password after reset', async () => {
        // GIVEN: User đã reset mật khẩu bằng link email được ghi nhận.
        const body = createRegistrationBody();
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/forgot`)
            .send({ email: body.email })
            .expect(202);
        const resetLink = await waitForValue(
            () => context.emails.emails.passwordResetLinks[0],
        );
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/reset`)
            .send({
                token: new URL(resetLink.url).searchParams.get('token'),
                password: NEW_PASSWORD,
            })
            .expect(204);

        // WHEN: Đăng nhập bằng passphrase mới.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/login`)
            .set('Origin', API_ORIGIN)
            .send({ email: body.email, password: NEW_PASSWORD })
            .expect(200);

        // THEN: Credential mới được chấp nhận và tạo phiên mới.
        expect(response.body.user.email).toBe(body.email);
        expect(response.body.accessToken).toEqual(expect.any(String));
    });

    it('should reject the previous password after reset', async () => {
        // GIVEN: User đã reset mật khẩu bằng email link dùng một lần.
        const body = createRegistrationBody();
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/forgot`)
            .send({ email: body.email })
            .expect(202);
        const resetLink = await waitForValue(
            () => context.emails.emails.passwordResetLinks[0],
        );
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/reset`)
            .send({
                token: new URL(resetLink.url).searchParams.get('token'),
                password: NEW_PASSWORD,
            })
            .expect(204);

        // WHEN: Đăng nhập bằng password cũ đã bị thay thế.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/login`)
            .set('Origin', API_ORIGIN)
            .send({ email: body.email, password: body.password })
            .expect(401);

        // THEN: Lỗi credential chung không chỉ ra email hay password sai.
        expect(response.body.message).toBe('Invalid email or password');
    });

    it('should change a password and issue a replacement browser session', async () => {
        // GIVEN: Tài khoản đã xác thực có một refresh family.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const oldCookie = cookiePair(registration);
        const oldFamily = await findRefreshTokenRow(
            context,
            cookieValue(oldCookie),
        );

        // WHEN: Đổi mật khẩu bằng password hiện tại và access JWT bearer.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/change`)
            .set('Authorization', `Bearer ${registration.body.accessToken}`)
            .send({ currentPassword: body.password, newPassword: NEW_PASSWORD })
            .expect(200);

        // THEN: User nhận phiên mới và family trước đó bị thu hồi.
        expect(response.body.user.email).toBe(body.email);
        expect(response.body.accessToken).toEqual(expect.any(String));
        const newCookie = cookiePair(response);
        expect(cookieValue(newCookie)).not.toBe(cookieValue(oldCookie));
        const revoked = (await context.dataSource.query(
            'SELECT family_id FROM auth_revoked_refresh_families WHERE family_id = $1',
            [oldFamily.family_id],
        )) as Array<{ family_id: string }>;
        expect(revoked).toHaveLength(1);
    });

    it('should reject an old access JWT after password change', async () => {
        // GIVEN: Đổi mật khẩu đã tăng auth_version của tài khoản.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        await request(app.getHttpServer())
            .post(`${AUTH_PATH}/password/change`)
            .set('Authorization', `Bearer ${registration.body.accessToken}`)
            .send({ currentPassword: body.password, newPassword: NEW_PASSWORD })
            .expect(200);

        // WHEN: Dùng access token phát trước lần đổi credential.
        const response = await request(app.getHttpServer())
            .get(`${AUTH_PATH}/me`)
            .set('Authorization', `Bearer ${registration.body.accessToken}`)
            .expect(401);

        // THEN: JWT guard đọc lại auth_version và từ chối claim cũ ngay lập tức.
        expect(response.body.statusCode).toBe(401);
    });

    it('should revoke every device and increment auth version on logout-all', async () => {
        // GIVEN: Tài khoản đã xác thực có refresh family còn hiệu lực.
        const body = createRegistrationBody();
        const registration = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/register`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(201);
        const family = await findRefreshTokenRow(
            context,
            cookieValue(cookiePair(registration)),
        );

        // WHEN: Gọi logout-all bằng bearer token của tài khoản.
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/logout-all`)
            .set('Authorization', `Bearer ${registration.body.accessToken}`)
            .expect(204);

        // THEN: Family bị thu hồi và auth_version đổi để vô hiệu access token hiện tại.
        expect(response.headers['set-cookie'][0]).toContain(
            'Expires=Thu, 01 Jan 1970',
        );
        const [user] = (await context.dataSource.query(
            'SELECT auth_version FROM auth_users WHERE email = $1',
            [body.email],
        )) as Array<{ auth_version: number }>;
        expect(user.auth_version).toBe(2);
        const revoked = (await context.dataSource.query(
            'SELECT family_id FROM auth_revoked_refresh_families WHERE family_id = $1',
            [family.family_id],
        )) as Array<{ family_id: string }>;
        expect(revoked).toHaveLength(1);
    });

    it('should document auth endpoints and token security schemes in Swagger', async () => {
        // GIVEN: Swagger được khởi tạo bởi HTTP bootstrap dùng chung với production.

        // WHEN: Lấy OpenAPI document đã sinh.
        const response = await request(app.getHttpServer())
            .get('/api/docs-json')
            .expect(200);

        // THEN: Tài liệu có auth route cùng cơ chế bearer access và cookie refresh.
        expect(response.body.paths).toHaveProperty(`${AUTH_PATH}/register`);
        expect(response.body.paths).toHaveProperty(`${AUTH_PATH}/refresh`);
        expect(
            response.body.components.schemas.VerifyEmailRequestDto,
        ).toMatchObject({
            required: ['email', 'code'],
            properties: {
                email: { format: 'email' },
                code: { minLength: 6, maxLength: 6 },
            },
        });
        expect(response.body.paths[`${AUTH_PATH}/me`].get.security).toEqual([
            { 'access-token': [] },
        ]);
        expect(response.body.components.securitySchemes).toMatchObject({
            'access-token': {
                type: 'http',
                scheme: 'bearer',
                bearerFormat: 'JWT',
            },
            'refresh-token-cookie': { type: 'apiKey', in: 'cookie' },
        });
    });

    // Phản hồi login Web báo đúng số giây chờ khi vượt giới hạn đăng nhập.
    it('should rate-limit repeated login attempts from one IP', async () => {
        // GIVEN: Email chưa có user và Redis DB dành riêng đã được dọn.
        const email = `throttled-${randomUUID()}@example.test`;
        const body = { email, password: PASSWORD };

        // WHEN: Gửi nhiều lần đăng nhập hơn ngân sách theo IP của route.
        for (let attempt = 0; attempt < 8; attempt += 1) {
            await request(app.getHttpServer())
                .post(`${AUTH_PATH}/login`)
                .set('Origin', API_ORIGIN)
                .send(body)
                .expect(401);
        }
        const response = await request(app.getHttpServer())
            .post(`${AUTH_PATH}/login`)
            .set('Origin', API_ORIGIN)
            .send(body)
            .expect(429)
            .expect('Retry-After', '60');

        // THEN: Distributed throttler chặn request tiếp theo và trả thời gian chờ theo giây.
        expect(response.body.statusCode).toBe(429);
    });
});
