// Chuẩn hóa danh tính của phiên từ claim đã được provider JWT xác minh.
import { isUUID } from 'class-validator';
import type { AuthRealtimeIdentity } from '@/modules/auth/application/ports/auth-realtime-access.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';

// JWT cũ thiếu mã phiên cần refresh trước khi dùng thao tác kiểm tra quyền theo từng phiên.
// Trả mốc hết hạn riêng để mỗi caller so theo đồng hồ tại thời điểm thực thi.
export function readAuthSessionIdentity(
    user: AuthUser,
    claims: Record<string, unknown> | null | undefined,
): AuthRealtimeIdentity | null {
    const { authSessionId, exp } = claims ?? {};
    if (
        typeof authSessionId !== 'string' ||
        !isUUID(authSessionId, '4') ||
        typeof exp !== 'number' ||
        !Number.isSafeInteger(exp) ||
        !Number.isSafeInteger(exp * 1_000)
    )
        return null;
    return {
        userId: user.id,
        sessionId: authSessionId,
        authVersion: user.authVersion,
        expiresAtMs: exp * 1_000,
    };
}
