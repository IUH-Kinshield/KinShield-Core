// Công khai các luồng auth bằng DTO tường minh, Swagger và cookie-only cho refresh token.
import {
    BadRequestException,
    Body,
    Controller,
    Get,
    HttpCode,
    Post,
    Req,
    Res,
    UseGuards,
} from '@nestjs/common';
import {
    ApiAcceptedResponse,
    ApiBadRequestResponse,
    ApiBearerAuth,
    ApiBody,
    ApiCookieAuth,
    ApiCreatedResponse,
    ApiNoContentResponse,
    ApiOkResponse,
    ApiOperation,
    ApiTags,
    ApiTooManyRequestsResponse,
    ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import {
    CurrentUser,
    PasswordResetService,
    Public,
} from '@nestjs/authentication';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import type { AuthWorkflowResult } from '@/modules/auth/application/types/auth-workflow.type.js';
import type { TokenPair } from '@nestjs/authentication';
import { AuthWorkflowService } from '@/modules/auth/application/services/workflows/auth-workflow.service.js';
import { AuthSessionService } from '@/modules/auth/application/services/sessions/auth-session.service.js';
import { AuthCookieOriginGuard } from '@/modules/auth/presentation/guards/auth-cookie-origin.guard.js';
import {
    AUTH_REFRESH_COOKIE_NAME,
    AUTH_REFRESH_COOKIE_PATH,
    AUTH_REFRESH_COOKIE_TTL_MS,
} from '@/modules/auth/presentation/constants/auth-cookie.constants.js';
import { RegisterRequestDto } from '@/modules/auth/presentation/dto/requests/register-request.dto.js';
import { LoginRequestDto } from '@/modules/auth/presentation/dto/requests/login-request.dto.js';
import { VerifyEmailRequestDto } from '@/modules/auth/presentation/dto/requests/verify-email-request.dto.js';
import { ForgotPasswordRequestDto } from '@/modules/auth/presentation/dto/requests/forgot-password-request.dto.js';
import { ResetPasswordRequestDto } from '@/modules/auth/presentation/dto/requests/reset-password-request.dto.js';
import { ChangePasswordRequestDto } from '@/modules/auth/presentation/dto/requests/change-password-request.dto.js';
import { AuthSessionResponseDto } from '@/modules/auth/presentation/dto/responses/auth-session-response.dto.js';
import { AuthUserResponseDto } from '@/modules/auth/presentation/dto/responses/auth-user-response.dto.js';
import { AccessTokenResponseDto } from '@/modules/auth/presentation/dto/responses/access-token-response.dto.js';
import { AcceptedMessageResponseDto } from '@/modules/auth/presentation/dto/responses/accepted-message-response.dto.js';
import { EmailVerifiedResponseDto } from '@/modules/auth/presentation/dto/responses/email-verified-response.dto.js';

// Auth mặc định bảo vệ route; từng điểm vào công khai được đánh dấu riêng.
@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
    constructor(
        private readonly workflow: AuthWorkflowService,
        private readonly sessions: AuthSessionService,
        private readonly passwordReset: PasswordResetService,
    ) {}

    // Đăng ký và đăng nhập trong một lần; lỗi gửi OTP không làm mất phiên vừa tạo.
    @Public()
    @Post('register')
    @UseGuards(AuthCookieOriginGuard)
    @Throttle({ default: { limit: 5, ttl: 60 * 60 * 1000 } })
    @ApiOperation({ summary: 'Đăng ký và đăng nhập ngay' })
    @ApiCreatedResponse({ type: AuthSessionResponseDto })
    @ApiTooManyRequestsResponse({
        description: 'Đã vượt giới hạn đăng ký từ IP này.',
    })
    async register(
        @Body() body: RegisterRequestDto,
        @Res({ passthrough: true }) response: Response,
    ): Promise<AuthSessionResponseDto> {
        const result = await this.workflow.register(body);
        this.setRefreshCookie(response, result.tokens.refreshToken);
        return this.toSessionResponse(result);
    }

    // Chỉ phát credential sau khi password đúng và tài khoản đang hoạt động.
    @Public()
    @Post('login')
    @HttpCode(200)
    @UseGuards(AuthCookieOriginGuard)
    @Throttle({ default: { limit: 8, ttl: 60_000 } })
    @ApiOperation({ summary: 'Đăng nhập bằng email và mật khẩu' })
    @ApiOkResponse({ type: AuthSessionResponseDto })
    @ApiUnauthorizedResponse({
        description: 'Email hoặc mật khẩu không hợp lệ.',
    })
    @ApiTooManyRequestsResponse({ description: 'Đã vượt giới hạn đăng nhập.' })
    async login(
        @Body() body: LoginRequestDto,
        @Res({ passthrough: true }) response: Response,
    ): Promise<AuthSessionResponseDto> {
        const result = await this.workflow.login(body.email, body.password);
        this.setRefreshCookie(response, result.tokens.refreshToken);
        return this.toSessionResponse(result);
    }

    // Xoay refresh token dùng một lần từ cookie HttpOnly và từ chối family bị phát lại.
    @Public()
    @Post('refresh')
    @HttpCode(200)
    @UseGuards(AuthCookieOriginGuard)
    @Throttle({ default: { limit: 30, ttl: 60_000 } })
    @ApiCookieAuth('refresh-token-cookie')
    @ApiOperation({ summary: 'Làm mới access token và xoay refresh token' })
    @ApiOkResponse({ type: AccessTokenResponseDto })
    @ApiUnauthorizedResponse({
        description: 'Refresh token không hợp lệ, hết hạn hoặc đã bị dùng.',
    })
    async refresh(
        @Req() request: Request,
        @Res({ passthrough: true }) response: Response,
    ): Promise<AccessTokenResponseDto> {
        const refreshToken = request.cookies?.[AUTH_REFRESH_COOKIE_NAME] as
            string | undefined;
        // Thiếu cookie là request sai hình thức; token có mặt nhưng sai sẽ bị service trả 401.
        if (!refreshToken) {
            throw new BadRequestException('Refresh cookie is required');
        }

        const tokens = await this.sessions.refresh(refreshToken);
        this.setRefreshCookie(response, tokens.refreshToken);
        return this.toAccessTokenResponse(tokens);
    }

    // Thu hồi family của thiết bị được gửi lên; thiếu cookie vẫn trả kết quả đăng xuất giống nhau.
    @Public()
    @Post('logout')
    @HttpCode(204)
    @UseGuards(AuthCookieOriginGuard)
    @ApiCookieAuth('refresh-token-cookie')
    @ApiOperation({ summary: 'Đăng xuất thiết bị hiện tại' })
    @ApiNoContentResponse({
        description: 'Đã xóa refresh cookie và thu hồi family nếu có.',
    })
    async logout(
        @Req() request: Request,
        @Res({ passthrough: true }) response: Response,
    ): Promise<void> {
        const refreshToken = request.cookies?.[AUTH_REFRESH_COOKIE_NAME] as
            string | undefined;
        await this.sessions.signOut(refreshToken);
        this.clearRefreshCookie(response);
    }

    // Trả trạng thái lấy từ database qua bearer guard, không dùng profile cũ nằm trong JWT.
    @Get('me')
    @ApiBearerAuth('access-token')
    @ApiOperation({ summary: 'Lấy tài khoản đang đăng nhập' })
    @ApiOkResponse({ type: AuthUserResponseDto })
    @ApiUnauthorizedResponse({
        description: 'Thiếu hoặc access token không hợp lệ.',
    })
    me(@CurrentUser() user: AuthUser): AuthUserResponseDto {
        return this.toUserResponse(user);
    }

    // Chỉ nhận mã qua POST; mã sai, hết hạn, bị khóa và email lạ cùng một lỗi công khai.
    @Public()
    @Post('email/verify')
    @HttpCode(200)
    @Throttle({ default: { limit: 20, ttl: 60 * 60 * 1000 } })
    @ApiOperation({ summary: 'Xác minh địa chỉ email' })
    @ApiOkResponse({ type: EmailVerifiedResponseDto })
    @ApiBadRequestResponse({
        description: 'Mã OTP không hợp lệ, đã hết hạn hoặc vượt số lần thử.',
    })
    async verifyEmail(
        @Body() body: VerifyEmailRequestDto,
    ): Promise<EmailVerifiedResponseDto> {
        const verified = await this.workflow.verifyEmail(body.email, body.code);
        // Email không tồn tại, mã sai, hết hạn, đã dùng hoặc bị khóa đều không lộ trạng thái nội bộ.
        if (!verified) {
            throw new BadRequestException(
                'Verification code is invalid or expired',
            );
        }
        return { emailVerified: true };
    }

    // Chỉ gửi lại OTP cho tài khoản đang đăng nhập và không tiết lộ chi tiết SMTP.
    @Post('email/verification')
    @HttpCode(202)
    @Throttle({ default: { limit: 3, ttl: 60 * 60 * 1000 } })
    @ApiBearerAuth('access-token')
    @ApiOperation({ summary: 'Gửi lại mã OTP xác minh email' })
    @ApiAcceptedResponse({ type: AcceptedMessageResponseDto })
    async resendVerification(
        @CurrentUser() user: AuthUser,
    ): Promise<AcceptedMessageResponseDto> {
        // Người dùng đang đăng nhập có thể biết trạng thái email của chính họ.
        if (user.emailVerified) {
            return { message: 'Email address is already verified.' };
        }

        await this.workflow.resendVerification(user);
        return {
            message: 'If the account needs verification, a code will be sent.',
        };
    }

    // Nhận mọi email đúng cú pháp rồi trả ngay trước khi thư viện tra cứu tài khoản.
    @Public()
    @Post('password/forgot')
    @HttpCode(202)
    @Throttle({ default: { limit: 5, ttl: 60 * 60 * 1000 } })
    @ApiOperation({ summary: 'Yêu cầu đặt lại mật khẩu' })
    @ApiAcceptedResponse({ type: AcceptedMessageResponseDto })
    @ApiTooManyRequestsResponse({
        description: 'Đã vượt giới hạn yêu cầu đặt lại mật khẩu.',
    })
    async forgotPassword(
        @Body() body: ForgotPasswordRequestDto,
    ): Promise<AcceptedMessageResponseDto> {
        await this.workflow.requestPasswordReset(body.email);
        return {
            message:
                'If the account exists, instructions will be sent to its email address.',
        };
    }

    // Reset tiêu thụ link một lần, đổi hash và thu hồi refresh family qua PasswordResetService.
    @Public()
    @Post('password/reset')
    @HttpCode(204)
    @Throttle({ default: { limit: 10, ttl: 60 * 60 * 1000 } })
    @ApiOperation({ summary: 'Đặt mật khẩu mới từ email' })
    @ApiNoContentResponse({ description: 'Mật khẩu đã được cập nhật.' })
    async resetPassword(@Body() body: ResetPasswordRequestDto): Promise<void> {
        const result = await this.passwordReset.reset(
            body.token,
            body.password,
        );
        // Token sai, hết hạn, đã dùng hoặc credential đã đổi đều không cập nhật password.
        if (!result) {
            throw new BadRequestException('Reset link is invalid or expired');
        }
    }

    // Kiểm tra password hiện tại, tăng auth version, thu hồi thiết bị cũ rồi đăng nhập lại trình duyệt này.
    @Post('password/change')
    @HttpCode(200)
    @ApiBearerAuth('access-token')
    @ApiOperation({ summary: 'Đổi mật khẩu khi đã đăng nhập' })
    @ApiBody({ type: ChangePasswordRequestDto })
    @ApiOkResponse({ type: AuthSessionResponseDto })
    async changePassword(
        @CurrentUser() user: AuthUser,
        @Body() body: ChangePasswordRequestDto,
        @Res({ passthrough: true }) response: Response,
    ): Promise<AuthSessionResponseDto> {
        const result = await this.workflow.changePassword(
            user.id,
            body.currentPassword,
            body.newPassword,
        );
        this.setRefreshCookie(response, result.tokens.refreshToken);
        return this.toSessionResponse(result);
    }

    // Tăng auth version để chặn access token cũ và thu hồi mọi refresh family đã lưu.
    @Post('logout-all')
    @HttpCode(204)
    @ApiBearerAuth('access-token')
    @ApiOperation({ summary: 'Đăng xuất khỏi mọi thiết bị' })
    @ApiNoContentResponse({ description: 'Mọi phiên hiện có đã bị thu hồi.' })
    async logoutEverywhere(
        @CurrentUser() user: AuthUser,
        @Res({ passthrough: true }) response: Response,
    ): Promise<void> {
        await this.sessions.signOutEverywhere(user.id);
        this.clearRefreshCookie(response);
    }

    // Chỉ đặt refresh token opaque; giới hạn cookie vào auth path và bỏ Domain để cookie chỉ thuộc host.
    private setRefreshCookie(response: Response, refreshToken: string): void {
        response.cookie(AUTH_REFRESH_COOKIE_NAME, refreshToken, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: AUTH_REFRESH_COOKIE_PATH,
            maxAge: AUTH_REFRESH_COOKIE_TTL_MS,
        });
    }

    // Dùng cùng path và thuộc tính bảo mật khi xóa cookie để trình duyệt gỡ đúng cookie cũ.
    private clearRefreshCookie(response: Response): void {
        response.clearCookie(AUTH_REFRESH_COOKIE_NAME, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: AUTH_REFRESH_COOKIE_PATH,
        });
    }

    // Chỉ trả các trường user đã công bố; status nội bộ và auth version không rời khỏi API.
    private toUserResponse(user: AuthUser): AuthUserResponseDto {
        return {
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            emailVerified: user.emailVerified,
            createdAt: user.createdAt.toISOString(),
        };
    }

    // Chỉ chọn access token và thời hạn; refresh credential không được đưa vào JSON.
    private toAccessTokenResponse(
        tokens: Pick<TokenPair, 'accessToken' | 'expiresIn'>,
    ): AccessTokenResponseDto {
        return {
            accessToken: tokens.accessToken,
            tokenType: 'Bearer',
            expiresIn: tokens.expiresIn,
        };
    }

    // Dùng cùng một response công khai cho đăng ký, đăng nhập và đổi mật khẩu.
    private toSessionResponse(
        result: AuthWorkflowResult,
    ): AuthSessionResponseDto {
        const accessToken = this.toAccessTokenResponse(result.tokens);
        return {
            accessToken: accessToken.accessToken,
            tokenType: accessToken.tokenType,
            expiresIn: accessToken.expiresIn,
            user: this.toUserResponse(result.user),
        };
    }
}
