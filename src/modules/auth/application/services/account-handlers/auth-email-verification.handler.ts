// Nối callback xác minh tài khoản với repository user và mail port đã cấu hình.
import { Inject, Injectable } from '@nestjs/common';
import {
    AuthenticationRegistry,
    EmailVerificationHandler,
} from '@nestjs/authentication';
import type { EmailVerificationLink } from '@nestjs/authentication';
import { AUTH_EMAIL_PORT } from '@/modules/auth/application/ports/auth-email.port.js';
import type { AuthEmailPort } from '@/modules/auth/application/ports/auth-email.port.js';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';

// Đăng ký handler chính thức của Nest; verify chỉ cập nhật đúng địa chỉ đã nhận token.
@Injectable()
export class AuthEmailVerificationHandler extends EmailVerificationHandler {
    constructor(
        @Inject(AUTH_USER_REPOSITORY)
        private readonly users: AuthUserRepository,
        @Inject(AUTH_EMAIL_PORT)
        private readonly email: AuthEmailPort,
        registry: AuthenticationRegistry,
    ) {
        super();
        registry.registerHandler('emailVerification', this);
    }

    // Chuyển link một lần sang email adapter, không ghi token gốc vào log hoặc database.
    async send(link: EmailVerificationLink): Promise<void> {
        await this.email.sendVerification(link);
    }

    // Cập nhật địa chỉ chỉ khi email chưa bị đổi sau lúc link được phát hành.
    async markVerified(userId: string, email: string): Promise<boolean> {
        return this.users.markEmailVerified(userId, email);
    }
}
