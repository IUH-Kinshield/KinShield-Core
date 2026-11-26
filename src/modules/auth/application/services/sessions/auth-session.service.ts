// Phát access JWT ngắn hạn và xoay refresh family opaque được lưu bền vững.
import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
    AuthenticationError,
    RefreshTokenError,
    TokenService,
} from '@nestjs/authentication';
import type { TokenPair } from '@nestjs/authentication';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';

// Không đưa role/profile vào JWT và kiểm tra trạng thái tài khoản hiện tại ở mỗi lần refresh.
@Injectable()
export class AuthSessionService {
    constructor(
        private readonly tokenService: TokenService,
        @Inject(AUTH_USER_REPOSITORY)
        private readonly users: AuthUserRepository,
    ) {}

    // Gắn một ID phiên ngẫu nhiên vào JWT và claims của refresh family để realtime kiểm tra thu hồi.
    async issue(user: AuthUser): Promise<TokenPair> {
        return this.tokenService.issue(user.id, {
            method: 'password',
            claims: {
                authVersion: user.authVersion,
                authSessionId: randomUUID(),
                amr: ['pwd'],
            },
        });
    }

    // Xoay một lần, đối chiếu version tài khoản với family và trả lỗi chung cho credential refresh sai.
    async refresh(refreshToken: string): Promise<TokenPair> {
        try {
            return await this.tokenService.refresh(refreshToken, {
                claims: async (currentClaims, userId) => {
                    const user = await this.users.findById(userId);
                    if (
                        !user ||
                        user.status !== 'active' ||
                        currentClaims.authVersion !== user.authVersion
                    ) {
                        throw new UnauthorizedException(
                            'Invalid or expired refresh token',
                        );
                    }
                    // Giữ ID sau rotation; phiên cũ được cấp ID ở lần refresh hợp lệ đầu tiên.
                    return typeof currentClaims.authSessionId === 'string'
                        ? currentClaims
                        : { ...currentClaims, authSessionId: randomUUID() };
                },
            });
        } catch (error) {
            // Gộp lỗi token và version cũ thành một response; lỗi database vẫn được đẩy lên để báo sự cố thật.
            if (
                error instanceof RefreshTokenError ||
                error instanceof AuthenticationError ||
                error instanceof UnauthorizedException
            ) {
                throw new UnauthorizedException(
                    'Invalid or expired refresh token',
                );
            }
            throw error;
        }
    }

    // Thu hồi refresh family của thiết bị; lần xác thực realtime tiếp theo sẽ từ chối phiên này.
    async signOut(refreshToken?: string): Promise<void> {
        if (refreshToken) {
            await this.tokenService.revoke(refreshToken);
        }
    }

    // Tăng auth_version trước rồi thu hồi mọi refresh family để cả JWT lẫn refresh cũ đều bị chặn.
    async signOutEverywhere(userId: string): Promise<void> {
        const updated = await this.users.bumpAuthVersion(userId);
        if (!updated) {
            throw new UnauthorizedException(
                'Authenticated account no longer exists',
            );
        }
        await this.tokenService.revokeAll(userId);
    }

    // Đổi credential đã tăng auth_version; chỉ thu hồi các refresh family cũ, không tăng version lần hai.
    async invalidateAfterCredentialChange(userId: string): Promise<void> {
        await this.tokenService.revokeAll(userId);
    }
}
