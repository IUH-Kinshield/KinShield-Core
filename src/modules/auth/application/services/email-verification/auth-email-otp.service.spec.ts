import { createHmac } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import type { AuthEmailPort } from '@/modules/auth/application/ports/auth-email.port.js';
import type { EmailVerificationOtpStore } from '@/modules/auth/application/ports/email-verification-otp.store.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import { AuthEmailOtpService } from './auth-email-otp.service.js';

const SECRET = 'test-secret-that-is-long-enough-for-hmac-digest';
const testUser: AuthUser = {
    id: 'f6679f08-0e2d-49a2-9673-4d5c0fae9276',
    email: 'user@example.test',
    displayName: 'Test User',
    emailVerified: false,
    status: 'active',
    authVersion: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

// Tạo HMAC giống service để kiểm tra mã hóa mà không cần lưu OTP trong fixture.
function digest(value: string): string {
    return createHmac('sha256', SECRET).update(value).digest('hex');
}

describe('AuthEmailOtpService', () => {
    let target: AuthEmailOtpService;
    let users: Pick<AuthUserRepository, 'findByEmail' | 'markEmailVerified'>;
    let otpStore: Pick<EmailVerificationOtpStore, 'issue' | 'consume'>;
    let email: Pick<AuthEmailPort, 'sendVerificationOtp'>;

    beforeEach(() => {
        users = {
            findByEmail: vi.fn().mockResolvedValue(testUser),
            markEmailVerified: vi.fn().mockResolvedValue(true),
        };
        otpStore = {
            issue: vi.fn().mockResolvedValue(undefined),
            consume: vi.fn().mockResolvedValue('verified'),
        };
        email = { sendVerificationOtp: vi.fn().mockResolvedValue(undefined) };
        const config = {
            getOrThrow: (key: string) =>
                ({
                    AUTH_JWT_SECRET: SECRET,
                    AUTH_EMAIL_OTP_TTL_SECONDS: '600',
                    AUTH_EMAIL_OTP_MAX_ATTEMPTS: '5',
                    AUTH_EMAIL_VERIFICATION_URL:
                        'http://localhost:3000/verify-email',
                })[key],
        } as unknown as ConfigService;

        target = new AuthEmailOtpService(
            config,
            users as AuthUserRepository,
            otpStore as EmailVerificationOtpStore,
            email as AuthEmailPort,
        );
    });

    it('should send a six-digit OTP and store only a keyed digest with TTL', async () => {
        // GIVEN: Một tài khoản chưa xác minh và các port hoạt động bình thường.

        // WHEN: Phát hành mã xác minh.
        await target.send(testUser);

        // THEN: Email nhận mã, Redis nhận digest ràng buộc account/email/code và TTL 10 phút.
        const sent = vi.mocked(email.sendVerificationOtp).mock.calls[0][0];
        const expectedSubjectDigest = digest(`subject:${testUser.id}`);
        expect(sent.email).toBe(testUser.email);
        expect(sent.code).toMatch(/^\d{6}$/);
        expect(sent.ttlSeconds).toBe(600);
        expect(sent.verificationUrl).toBe('http://localhost:3000/verify-email');
        expect(otpStore.issue).toHaveBeenCalledWith(
            expectedSubjectDigest,
            digest(`code:${testUser.id}:${testUser.email}:${sent.code}`),
            600,
        );
    });

    it('should consume the OTP before marking the matching email verified', async () => {
        // GIVEN: Tài khoản chưa xác minh và mã được phát hành cho email hiện tại.
        const code = '042781';

        // WHEN: Người dùng nhập đúng email cùng mã sáu chữ số.
        const verified = await target.verify(' USER@example.test ', code);

        // THEN: Digest dùng cùng email chuẩn hóa, Redis tiêu thụ một lần rồi repository cập nhật đúng user.
        expect(verified).toBe(true);
        expect(otpStore.consume).toHaveBeenCalledWith(
            digest(`subject:${testUser.id}`),
            digest(`code:${testUser.id}:${testUser.email}:${code}`),
            5,
        );
        expect(users.markEmailVerified).toHaveBeenCalledWith(
            testUser.id,
            testUser.email,
        );
    });

    it('should return the same failure result for invalid, expired, or locked OTP', async () => {
        // GIVEN: Redis không chấp nhận mã vì sai, hết hạn hoặc đã khóa.
        vi.mocked(otpStore.consume).mockResolvedValue('locked');

        // WHEN: Gửi một mã có định dạng hợp lệ.
        const verified = await target.verify(testUser.email, '123456');

        // THEN: Không cập nhật database và không phân biệt trạng thái mã trong kết quả.
        expect(verified).toBe(false);
        expect(users.markEmailVerified).not.toHaveBeenCalled();
    });

    it('should reject malformed codes before looking up the account', async () => {
        // GIVEN: Mã có ký tự không phải số hoặc sai độ dài.

        // WHEN: Gửi mã sai định dạng.
        const verified = await target.verify(testUser.email, '12ab');

        // THEN: Từ chối sớm, không truy vấn user hay Redis.
        expect(verified).toBe(false);
        expect(users.findByEmail).not.toHaveBeenCalled();
        expect(otpStore.consume).not.toHaveBeenCalled();
    });

    it('should not send or consume an OTP for an already verified account', async () => {
        // GIVEN: Tài khoản đã xác minh trước request.
        vi.mocked(users.findByEmail).mockResolvedValue({
            ...testUser,
            emailVerified: true,
        });

        // WHEN: Thử xác minh lại bằng một mã có định dạng hợp lệ.
        const verified = await target.verify(testUser.email, '123456');

        // THEN: Không tiêu thụ khóa Redis lần nữa và trả kết quả chung.
        expect(verified).toBe(false);
        expect(otpStore.consume).not.toHaveBeenCalled();
    });
});
