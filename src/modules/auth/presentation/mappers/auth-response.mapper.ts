// Ánh xạ danh sách trường công khai dùng chung cho cookie Web và phiên native.
import type { TokenPair } from '@nestjs/authentication';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import type { AuthWorkflowResult } from '@/modules/auth/application/types/auth-workflow.type.js';
import type { AuthUserResponseDto } from '@/modules/auth/presentation/dto/responses/auth-user-response.dto.js';

// Chọn đúng trường public để authVersion và trạng thái nội bộ không rời khỏi Core.
export function toAuthUserResponse(user: AuthUser): AuthUserResponseDto {
    return {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        emailVerified: user.emailVerified,
        createdAt: user.createdAt.toISOString(),
    };
}

// Chỉ xuất access JWT và thời hạn để response cookie không lộ refresh credential.
export function toAccessTokenResponse(
    tokens: Pick<TokenPair, 'accessToken' | 'expiresIn'>,
) {
    return {
        accessToken: tokens.accessToken,
        tokenType: 'Bearer' as const,
        expiresIn: tokens.expiresIn,
    };
}

// Ghép cặp dữ liệu công khai sau khi workflow tạo phiên thành công.
export function toAuthSessionResponse(result: AuthWorkflowResult) {
    return {
        ...toAccessTokenResponse(result.tokens),
        user: toAuthUserResponse(result.user),
    };
}

// Chỉ controller native dùng mapper này để trả proof refresh trong body.
export function toNativeAuthSessionResponse(result: AuthWorkflowResult) {
    return {
        ...toAuthSessionResponse(result),
        refreshToken: result.tokens.refreshToken,
    };
}
