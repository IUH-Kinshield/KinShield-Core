// Phiên Android/iOS dùng token tường minh trong JSON và chung chính sách auth với Web.
import { Body, Controller, Header, HttpCode, Post } from '@nestjs/common';
import { CurrentUser, Public } from '@nestjs/authentication';
import {
    ApiBadRequestResponse,
    ApiBearerAuth,
    ApiCreatedResponse,
    ApiNoContentResponse,
    ApiOkResponse,
    ApiOperation,
    ApiTags,
    ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { AuthWorkflowService } from '@/modules/auth/application/services/workflows/auth-workflow.service.js';
import { AuthSessionService } from '@/modules/auth/application/services/sessions/auth-session.service.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import { ChangePasswordRequestDto } from '@/modules/auth/presentation/dto/requests/change-password-request.dto.js';
import { LoginRequestDto } from '@/modules/auth/presentation/dto/requests/login-request.dto.js';
import { NativeRefreshRequestDto } from '@/modules/auth/presentation/dto/requests/native-refresh-request.dto.js';
import { RegisterRequestDto } from '@/modules/auth/presentation/dto/requests/register-request.dto.js';
import {
    NativeSessionResponseDto,
    NativeTokenResponseDto,
} from '@/modules/auth/presentation/dto/responses/native-session-response.dto.js';
import {
    toAccessTokenResponse,
    toNativeAuthSessionResponse,
} from '@/modules/auth/presentation/mappers/auth-response.mapper.js';

// Không đọc hoặc đặt cookie. Các thao tác refresh và logout chỉ nhận proof trong body.
@ApiTags('Native Authentication')
@Controller('auth/native')
export class NativeAuthController {
    constructor(
        private readonly workflow: AuthWorkflowService,
        private readonly sessions: AuthSessionService,
    ) {}

    // Phát phiên ngay sau đăng ký để thiết bị có thể tiếp tục sang hồ sơ.
    @Public()
    @Post('register')
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 5, ttl: 60 * 60 * 1000 } })
    @ApiOperation({ summary: 'Đăng ký và mở phiên Android/iOS' })
    @ApiCreatedResponse({ type: NativeSessionResponseDto })
    async register(
        @Body() body: RegisterRequestDto,
    ): Promise<NativeSessionResponseDto> {
        const result = await this.workflow.register(body);
        return toNativeAuthSessionResponse(result);
    }

    // Luồng kiểm tra mật khẩu và trạng thái tài khoản dùng chung với Web.
    @Public()
    @Post('login')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 8, ttl: 60_000 } })
    @ApiOperation({ summary: 'Đăng nhập Android/iOS' })
    @ApiOkResponse({ type: NativeSessionResponseDto })
    @ApiUnauthorizedResponse({
        description: 'Thông tin đăng nhập không hợp lệ.',
    })
    async login(
        @Body() body: LoginRequestDto,
    ): Promise<NativeSessionResponseDto> {
        const result = await this.workflow.login(body.email, body.password);
        return toNativeAuthSessionResponse(result);
    }

    // Chỉ xoay khi body có token hợp lệ và family còn hiệu lực.
    @Public()
    @Post('refresh')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @Throttle({ default: { limit: 30, ttl: 60_000 } })
    @ApiOperation({
        summary: 'Làm mới phiên Android/iOS và xoay refresh token',
    })
    @ApiOkResponse({ type: NativeTokenResponseDto })
    @ApiBadRequestResponse({
        description: 'Thiếu refresh token hoặc sai định dạng.',
    })
    @ApiUnauthorizedResponse({
        description: 'Refresh token không còn hiệu lực.',
    })
    async refresh(
        @Body() body: NativeRefreshRequestDto,
    ): Promise<NativeTokenResponseDto> {
        const tokens = await this.sessions.refresh(body.refreshToken);
        return {
            ...toAccessTokenResponse(tokens),
            refreshToken: tokens.refreshToken,
        };
    }

    // Thu hồi family của thiết bị, kể cả khi token vừa xoay trong lúc đăng xuất.
    @Public()
    @Post('logout')
    @HttpCode(204)
    @Throttle({ default: { limit: 30, ttl: 60_000 } })
    @ApiOperation({ summary: 'Đăng xuất thiết bị Android/iOS hiện tại' })
    @ApiNoContentResponse({ description: 'Đã xử lý thu hồi phiên.' })
    @ApiBadRequestResponse({
        description: 'Thiếu refresh token hoặc sai định dạng.',
    })
    async logout(@Body() body: NativeRefreshRequestDto): Promise<void> {
        await this.sessions.signOut(body.refreshToken);
    }

    // Sau khi các phiên cũ bị thu hồi, trả cặp token thay thế theo đúng kênh native.
    @Post('password/change')
    @HttpCode(200)
    @Header('Cache-Control', 'no-store')
    @ApiBearerAuth('access-token')
    @ApiOperation({ summary: 'Đổi mật khẩu và thay phiên Android/iOS' })
    @ApiOkResponse({ type: NativeSessionResponseDto })
    async changePassword(
        @CurrentUser() user: AuthUser,
        @Body() body: ChangePasswordRequestDto,
    ): Promise<NativeSessionResponseDto> {
        const result = await this.workflow.changePassword(
            user.id,
            body.currentPassword,
            body.newPassword,
        );
        return toNativeAuthSessionResponse(result);
    }
}
