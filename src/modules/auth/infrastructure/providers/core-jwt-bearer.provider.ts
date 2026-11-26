// Xác minh JWT theo cấu hình và tải lại tài khoản để chặn user bị khóa hoặc auth version cũ.
import { Inject, Injectable } from '@nestjs/common';
import {
    AuthenticationError,
    AuthenticationRegistry,
    JwtBearerProvider,
} from '@nestjs/authentication';
import type { JwtClaims } from '@nestjs/authentication';
import { ExecutionContextHost } from '@nestjs/core/internal';
import { isUUID } from 'class-validator';
import type {
    AuthRealtimeAccess,
    AuthRealtimeIdentity,
} from '@/modules/auth/application/ports/auth-realtime-access.js';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import { TypeOrmAuthenticationStore } from '@/modules/auth/infrastructure/authentication-store/typeorm-authentication.store.js';

// JwtBearerProvider tự áp dụng secret, thuật toán, issuer và audience đã cấu hình trong module.
@Injectable()
export class CoreJwtBearerProvider
    extends JwtBearerProvider<AuthUser>
    implements AuthRealtimeAccess
{
    constructor(
        @Inject(AUTH_USER_REPOSITORY)
        private readonly users: AuthUserRepository,
        registry: AuthenticationRegistry,
        private readonly store: TypeOrmAuthenticationStore,
    ) {
        super();
        registry.registerProvider(this);
    }

    // Xác thực chữ ký, issuer, audience và authVersion dùng chung với HTTP.
    // Chỉ giữ danh tính từ JWT đã ký để adapter kiểm tra trạng thái DB tại lúc phát.
    // JWT cũ cần refresh để có ID phiên. Lỗi DB được giữ riêng với JWT không hợp lệ.
    async verifyRealtime(token: string): Promise<AuthRealtimeIdentity | null> {
        const context = new ExecutionContextHost([
            { handshake: { auth: { token } } },
        ]);
        context.setType('ws');

        try {
            const auth = await this.authenticate(context);
            if (!auth || auth.mfa === 'pending') return null;
            const { authSessionId, exp } = auth.session ?? {};
            // Socket từ chối ngay tại exp dù verifier chung có thể có dung sai đồng hồ.
            if (
                typeof authSessionId !== 'string' ||
                !isUUID(authSessionId, '4') ||
                typeof exp !== 'number' ||
                !Number.isSafeInteger(exp) ||
                exp * 1_000 <= Date.now()
            )
                return null;
            const identity = {
                userId: auth.user.id,
                sessionId: authSessionId,
                authVersion: auth.user.authVersion,
                expiresAtMs: exp * 1_000,
            };
            // Chỉ cấp subscription cho JWT có refresh family vẫn active ở thời điểm kết nối.
            return (await this.store.isRealtimeSessionActive(identity))
                ? identity
                : null;
        } catch (error) {
            if (error instanceof AuthenticationError) return null;
            throw error;
        }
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
