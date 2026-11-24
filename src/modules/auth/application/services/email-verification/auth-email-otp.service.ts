// Phát OTP ngẫu nhiên, ràng buộc với tài khoản/email và chỉ xác minh qua digest dùng một lần.
import { createHmac, randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AUTH_EMAIL_PORT } from '@/modules/auth/application/ports/auth-email.port.js';
import type { AuthEmailPort } from '@/modules/auth/application/ports/auth-email.port.js';
import { EMAIL_VERIFICATION_OTP_STORE } from '@/modules/auth/application/ports/email-verification-otp.store.js';
import type { EmailVerificationOtpStore } from '@/modules/auth/application/ports/email-verification-otp.store.js';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import { normalizeAuthEmail } from '@/modules/auth/application/utils/normalize-auth-email.js';

// Cấp phát, gửi và kiểm tra mã OTP; email chưa xác minh chỉ được đánh dấu sau khi Redis tiêu thụ mã.
@Injectable()
export class AuthEmailOtpService {
    private readonly secret: string;
    private readonly ttlSeconds: number;
    private readonly maxAttempts: number;
    private readonly verificationUrl: string;

    constructor(
        configService: ConfigService,
        @Inject(AUTH_USER_REPOSITORY)
        private readonly users: AuthUserRepository,
        @Inject(EMAIL_VERIFICATION_OTP_STORE)
        private readonly otpStore: EmailVerificationOtpStore,
        @Inject(AUTH_EMAIL_PORT)
        private readonly email: AuthEmailPort,
    ) {
        this.secret = configService.getOrThrow<string>('AUTH_JWT_SECRET');
        this.ttlSeconds = Number(
            configService.getOrThrow<string>('AUTH_EMAIL_OTP_TTL_SECONDS'),
        );
        this.maxAttempts = Number(
            configService.getOrThrow<string>('AUTH_EMAIL_OTP_MAX_ATTEMPTS'),
        );
        this.verificationUrl = configService.getOrThrow<string>(
            'AUTH_EMAIL_VERIFICATION_URL',
        );
    }

    // Thay OTP cũ bằng mã sáu chữ số ngẫu nhiên; chỉ digest có khóa được lưu và TTL bắt đầu trước khi gửi.
    async send(user: AuthUser): Promise<void> {
        if (user.emailVerified) {
            return;
        }

        const email = normalizeAuthEmail(user.email);
        const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
        const subjectDigest = this.digest(`subject:${user.id}`);
        const codeDigest = this.digest(`code:${user.id}:${email}:${code}`);

        await this.otpStore.issue(subjectDigest, codeDigest, this.ttlSeconds);
        await this.email.sendVerificationOtp({
            email,
            code,
            ttlSeconds: this.ttlSeconds,
            verificationUrl: this.verificationUrl,
        });
    }

    // Đồng nhất lỗi email lạ, mã sai, hết hạn và đã dùng; mã đúng bị tiêu thụ nguyên tử trước khi ghi DB.
    async verify(emailInput: string, code: string): Promise<boolean> {
        if (!/^\d{6}$/.test(code)) {
            return false;
        }

        const email = normalizeAuthEmail(emailInput);
        const user = await this.users.findByEmail(email);
        if (!user || user.emailVerified) {
            return false;
        }

        const subjectDigest = this.digest(`subject:${user.id}`);
        const codeDigest = this.digest(`code:${user.id}:${email}:${code}`);
        const result = await this.otpStore.consume(
            subjectDigest,
            codeDigest,
            this.maxAttempts,
        );
        if (result !== 'verified') {
            return false;
        }

        return this.users.markEmailVerified(user.id, user.email);
    }

    // Dùng HMAC domain-separated để key Redis và OTP đã lưu không tiết lộ user id, email hay mã gốc.
    private digest(value: string): string {
        return createHmac('sha256', this.secret).update(value).digest('hex');
    }
}
