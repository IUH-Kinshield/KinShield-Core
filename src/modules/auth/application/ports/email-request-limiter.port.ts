// Port giới hạn gửi link theo tài khoản, dùng chung giữa các bản Core.
export type EmailLinkPurpose = 'email-verification' | 'password-reset';

export const EMAIL_REQUEST_LIMITER = Symbol('EMAIL_REQUEST_LIMITER');

export type EmailRequestLimiter = {
    allow(purpose: EmailLinkPurpose, subject: string): Promise<boolean>;
};
