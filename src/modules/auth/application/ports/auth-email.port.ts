// Port gửi mail; application chỉ truyền link đã tạo, không phụ thuộc SMTP client.
import type {
    EmailVerificationLink,
    PasswordResetLink,
} from '@nestjs/authentication';

export const AUTH_EMAIL_PORT = Symbol('AUTH_EMAIL_PORT');

// Dữ liệu tối thiểu để gửi OTP và mở đúng trang frontend nhập mã.
export type AuthEmailVerificationOtp = {
    email: string;
    code: string;
    ttlSeconds: number;
    verificationUrl: string;
};

export type AuthEmailPort = {
    sendVerification(link: EmailVerificationLink): Promise<void>;
    sendVerificationOtp(otp: AuthEmailVerificationOtp): Promise<void>;
    sendPasswordReset(link: PasswordResetLink): Promise<void>;
};
