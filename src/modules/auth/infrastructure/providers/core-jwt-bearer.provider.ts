// Xác minh JWT theo cấu hình và tải lại tài khoản để chặn user bị khóa hoặc auth version cũ.
import { Inject, Injectable } from '@nestjs/common';
import {
    AuthenticationRegistry,
    JwtBearerProvider,
} from '@nestjs/authentication';
import type { JwtClaims } from '@nestjs/authentication';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';

// JwtBearerProvider tự áp dụng secret, thuật toán, issuer và audience đã cấu hình trong module.
@Injectable()
export class CoreJwtBearerProvider extends JwtBearerProvider<AuthUser> {
    constructor(
        @Inject(AUTH_USER_REPOSITORY)
        private readonly users: AuthUserRepository,
        registry: AuthenticationRegistry,
    ) {
        super();
        registry.registerProvider(this);
    }

    // Từ chối JWT thiếu subject/version, user đã xóa/khóa hoặc token phát trước lần đổi credential.
    protected async validate(claims: JwtClaims): Promise<AuthUser | null> {
        if (
            typeof claims.sub !== 'string' ||
            typeof claims.authVersion !== 'number'
        ) {
            return null;
        }

        const user = await this.users.findById(claims.sub);
        if (
            !user ||
            user.status !== 'active' ||
            user.authVersion !== claims.authVersion
        ) {
            return null;
        }
        return user;
    }
}
