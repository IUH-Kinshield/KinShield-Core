// Nối luồng reset mật khẩu với application port mà không để lộ chi tiết lưu trữ.
import { Inject, Injectable } from '@nestjs/common';
import {
    AuthenticationRegistry,
    PasswordResetHandler,
} from '@nestjs/authentication';
import type {
    PasswordResetAccount,
    PasswordResetLink,
} from '@nestjs/authentication';
import { AUTH_EMAIL_PORT } from '@/modules/auth/application/ports/auth-email.port.js';
import type { AuthEmailPort } from '@/modules/auth/application/ports/auth-email.port.js';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';

// PasswordResetService dùng handler này để ràng buộc link với email/hash hiện tại và thu hồi phiên.
@Injectable()
export class AuthPasswordResetHandler extends PasswordResetHandler {
    constructor(
        @Inject(AUTH_USER_REPOSITORY)
        private readonly users: AuthUserRepository,
        @Inject(AUTH_EMAIL_PORT)
        private readonly email: AuthEmailPort,
        registry: AuthenticationRegistry,
    ) {
        super();
        registry.registerHandler('passwordReset', this);
    }

    // Chỉ trả thông tin tài khoản cần cho reset; email không tồn tại vẫn không lộ ra ngoài.
    async findUser(email: string): Promise<PasswordResetAccount | null> {
        return this.users.findPasswordResetIdentity(email);
    }

    // Gửi link token đến đúng email hiện được lưu trên tài khoản.
    async send(link: PasswordResetLink): Promise<void> {
        await this.email.sendPasswordReset(link);
    }

    // Lưu hash mới và tăng version nguyên tử để access JWT đã phát bị vô hiệu.
    async updatePassword(userId: string, passwordHash: string): Promise<void> {
        await this.users.updatePasswordAndBumpAuthVersion(userId, passwordHash);
    }
}
