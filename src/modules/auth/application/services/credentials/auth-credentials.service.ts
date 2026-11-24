// Thực thi tạo tài khoản, lỗi đăng nhập tổng quát và đổi mật khẩu qua repository port.
import {
    BadRequestException,
    ConflictException,
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    UnauthorizedException,
} from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import { LOGIN_ATTEMPT_LIMITER } from '@/modules/auth/application/ports/login-attempt-limiter.port.js';
import type { LoginAttemptLimiter } from '@/modules/auth/application/ports/login-attempt-limiter.port.js';
import { DuplicateAuthEmailError } from '@/modules/auth/application/errors/duplicate-auth-email.error.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import type { AuthRegistrationInput } from '@/modules/auth/application/types/auth-workflow.type.js';
import { normalizeAuthEmail } from '@/modules/auth/application/utils/normalize-auth-email.js';

// Giữ chính sách mật khẩu và trạng thái tài khoản độc lập với HTTP và TypeORM.
@Injectable()
export class AuthCredentialsService {
    constructor(
        @Inject(AUTH_USER_REPOSITORY)
        private readonly users: AuthUserRepository,
        @Inject(LOGIN_ATTEMPT_LIMITER)
        private readonly attempts: LoginAttemptLimiter,
        private readonly passwordHasher: PasswordHasher,
    ) {}

    // Băm trước khi insert để password gốc không đi vào repository hay database.
    async register(input: AuthRegistrationInput): Promise<AuthUser> {
        this.assertPasswordPolicy(input.password);
        const email = normalizeAuthEmail(input.email);
        const displayName = input.displayName.trim().normalize('NFC');
        // Tên chỉ được trim sau DTO validation; từ chối tên toàn khoảng trắng thay vì lưu hồ sơ rỗng.
        if (!displayName) {
            throw new BadRequestException('Display name cannot be empty');
        }
        const passwordHash = await this.passwordHasher.hash(input.password);

        try {
            return await this.users.create({
                email,
                displayName,
                passwordHash,
            });
        } catch (error) {
            // Unique index xử lý hai request đồng thời; chỉ lỗi domain tương ứng mới thành HTTP 409.
            if (error instanceof DuplicateAuthEmailError) {
                throw new ConflictException(
                    'An account already exists for this email address',
                );
            }
            throw error;
        }
    }

    // Vẫn so sánh password với hash giả khi email lạ để lỗi tài khoản sai có cùng hình thức.
    async authenticate(
        emailInput: string,
        password: string,
    ): Promise<AuthUser> {
        const email = normalizeAuthEmail(emailInput);
        // Chặn trước DB và scrypt khi đã vượt hạn mức để giảm tải cho tài khoản bị dò mật khẩu.
        if (!(await this.attempts.consume(email))) {
            throw new HttpException(
                'Too many login attempts. Try again later.',
                HttpStatus.TOO_MANY_REQUESTS,
            );
        }

        const credentials = await this.users.findCredentialsByEmail(email);
        const passwordMatches = await this.passwordHasher.verify(
            password,
            credentials?.passwordHash,
        );
        // Gộp email lạ, password sai và account bị khóa thành cùng lỗi để tránh dò tài khoản.
        if (
            !passwordMatches ||
            !credentials ||
            credentials.status !== 'active'
        ) {
            throw new UnauthorizedException('Invalid email or password');
        }

        // Chỉ nâng chi phí scrypt sau khi password đúng và dùng compare-and-set để không ghi đè thay đổi đồng thời.
        if (this.passwordHasher.needsRehash(credentials.passwordHash)) {
            const nextHash = await this.passwordHasher.hash(password);
            const rehashed = await this.users.updatePasswordHashIfUnchanged(
                credentials.id,
                credentials.passwordHash,
                nextHash,
            );
            if (!rehashed) {
                // Một lần đổi credential đã thắng race; xác thực lại hash mới để password cũ không nhận phiên.
                const latest = await this.users.findCredentialsById(
                    credentials.id,
                );
                if (
                    !latest ||
                    latest.status !== 'active' ||
                    !(await this.passwordHasher.verify(
                        password,
                        latest.passwordHash,
                    ))
                ) {
                    throw new UnauthorizedException(
                        'Invalid email or password',
                    );
                }
                await this.attempts.reset(email);
                return this.stripCredentials(latest);
            }
        }

        await this.attempts.reset(email);
        return this.stripCredentials(credentials);
    }

    // Yêu cầu password hiện tại và đổi hash/version nguyên tử để access JWT cũ mất hiệu lực.
    async changePassword(
        userId: string,
        currentPassword: string,
        nextPassword: string,
    ): Promise<AuthUser> {
        const credentials = await this.users.findCredentialsById(userId);
        // Kiểm tra trạng thái trước verify để tài khoản bị khóa không thể đổi credential.
        if (!credentials || credentials.status !== 'active') {
            throw new UnauthorizedException('Invalid current password');
        }

        const currentMatches = await this.passwordHasher.verify(
            currentPassword,
            credentials.passwordHash,
        );
        // Không cho đổi password nếu credential hiện tại sai hoặc đã bị thay bởi request khác.
        if (!currentMatches) {
            throw new UnauthorizedException('Invalid current password');
        }

        this.assertPasswordPolicy(nextPassword);
        // So sánh với hash hiện tại để không tạo phiên mới khi password thực tế không đổi.
        if (
            await this.passwordHasher.verify(
                nextPassword,
                credentials.passwordHash,
            )
        ) {
            throw new BadRequestException(
                'New password must differ from the current password',
            );
        }

        const nextHash = await this.passwordHasher.hash(nextPassword);
        const changed = await this.users.changePasswordHashIfUnchanged(
            credentials.id,
            credentials.passwordHash,
            nextHash,
        );
        // Compare-and-set phát hiện request khác thắng trước và buộc client xác thực lại.
        if (!changed) {
            throw new ConflictException('Credentials changed; sign in again');
        }

        const user = await this.users.findById(credentials.id);
        // Đọc hồ sơ lại để session mới mang authVersion vừa tăng trong database.
        if (!user) {
            throw new UnauthorizedException('Invalid current password');
        }
        return user;
    }

    // Yêu cầu passphrase dài, không ép nhóm ký tự và giữ đầu vào trong giới hạn 4 KiB của scrypt.
    private assertPasswordPolicy(password: string): void {
        const characters = Array.from(password).length;
        if (
            characters < 15 ||
            characters > 1024 ||
            Buffer.byteLength(password, 'utf8') > 4096
        ) {
            throw new BadRequestException(
                'Password must contain between 15 and 1024 characters',
            );
        }
    }

    // Loại password hash trước khi object user có thể tới controller.
    private stripCredentials(
        credentials: AuthUser & { passwordHash: string },
    ): AuthUser {
        const { passwordHash: _passwordHash, ...user } = credentials;
        return user;
    }
}
