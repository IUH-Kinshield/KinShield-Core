// Điều phối đăng ký, đăng nhập, đổi mật khẩu và không để lỗi gửi email tiết lộ trạng thái tài khoản.
import {
    Inject,
    Injectable,
    Logger,
    UnauthorizedException,
} from '@nestjs/common';
import { PasswordResetService } from '@nestjs/authentication';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import { EMAIL_REQUEST_LIMITER } from '@/modules/auth/application/ports/email-request-limiter.port.js';
import type { EmailRequestLimiter } from '@/modules/auth/application/ports/email-request-limiter.port.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import type {
    AuthRegistrationInput,
    AuthWorkflowResult,
} from '@/modules/auth/application/types/auth-workflow.type.js';
import { AuthCredentialsService } from '@/modules/auth/application/services/credentials/auth-credentials.service.js';
import { AuthEmailOtpService } from '@/modules/auth/application/services/email-verification/auth-email-otp.service.js';
import { AuthSessionService } from '@/modules/auth/application/services/sessions/auth-session.service.js';
import { normalizeAuthEmail } from '@/modules/auth/application/utils/normalize-auth-email.js';

// Kết hợp các service nghiệp vụ; cookie và DTO HTTP vẫn thuộc tầng presentation.
@Injectable()
export class AuthWorkflowService {
    private readonly logger = new Logger(AuthWorkflowService.name);

    constructor(
        private readonly credentials: AuthCredentialsService,
        private readonly sessions: AuthSessionService,
        private readonly emailOtp: AuthEmailOtpService,
        private readonly passwordReset: PasswordResetService,
        @Inject(EMAIL_REQUEST_LIMITER)
        private readonly emailRequests: EmailRequestLimiter,
        @Inject(AUTH_USER_REPOSITORY)
        private readonly users: AuthUserRepository,
    ) {}

    // Tạo tài khoản và phiên trước, sau đó gửi OTP; lỗi SMTP không làm hỏng đăng nhập tự động.
    async register(input: AuthRegistrationInput): Promise<AuthWorkflowResult> {
        const user = await this.credentials.register(input);
        const tokens = await this.sessions.issue(user);

        try {
            await this.emailOtp.send(user);
        } catch {
            // Người dùng vẫn có thể xin mã mới; không ghi email, OTP hay lỗi SMTP vào log.
            this.logger.error(
                'Verification email delivery failed; the user can request another code',
            );
        }

        return { user, tokens };
    }

    // Chỉ phát JWT và cookie refresh sau khi credential cùng trạng thái tài khoản hợp lệ.
    async login(email: string, password: string): Promise<AuthWorkflowResult> {
        const user = await this.credentials.authenticate(email, password);
        const tokens = await this.sessions.issue(user);
        return { user, tokens };
    }

    // Đổi credential, thu hồi refresh family cũ rồi phát phiên mới cho trình duyệt hiện tại.
    async changePassword(
        userId: string,
        currentPassword: string,
        nextPassword: string,
    ): Promise<AuthWorkflowResult> {
        const user = await this.credentials.changePassword(
            userId,
            currentPassword,
            nextPassword,
        );
        await this.sessions.invalidateAfterCredentialChange(user.id);

        const currentUser = await this.users.findById(user.id);
        if (!currentUser) {
            throw new UnauthorizedException(
                'Authenticated account no longer exists',
            );
        }

        const tokens = await this.sessions.issue(currentUser);
        return { user: currentUser, tokens };
    }

    // Chuyển mã OTP đến service xác minh; controller dùng cùng response cho mọi mã không hợp lệ.
    async verifyEmail(email: string, code: string): Promise<boolean> {
        return this.emailOtp.verify(email, code);
    }

    // Giới hạn gửi lại theo tài khoản và giữ response độc lập với kết quả SMTP.
    async resendVerification(user: AuthUser): Promise<void> {
        if (
            user.emailVerified ||
            !(await this.emailRequests.allow('email-verification', user.id))
        ) {
            return;
        }

        try {
            await this.emailOtp.send(user);
        } catch {
            // Không đưa lỗi SMTP hay OTP vào response hoặc log.
            this.logger.error(
                'Verification email delivery failed; the user can request another code later',
            );
        }
    }

    // Giới hạn theo địa chỉ trước khi thư viện xếp lịch tra cứu tài khoản và gửi email.
    async requestPasswordReset(emailInput: string): Promise<void> {
        const email = normalizeAuthEmail(emailInput);
        if (await this.emailRequests.allow('password-reset', email)) {
            this.passwordReset.request(email);
        }
    }
}
