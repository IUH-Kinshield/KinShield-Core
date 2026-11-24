// Port dùng để phát hành và tiêu thụ OTP xác minh trong kho Redis có TTL.
export type EmailVerificationOtpResult = 'verified' | 'invalid' | 'locked';

export const EMAIL_VERIFICATION_OTP_STORE = Symbol(
    'EMAIL_VERIFICATION_OTP_STORE',
);

export type EmailVerificationOtpStore = {
    issue(
        subjectDigest: string,
        codeDigest: string,
        ttlSeconds: number,
    ): Promise<void>;
    consume(
        subjectDigest: string,
        codeDigest: string,
        maxAttempts: number,
    ): Promise<EmailVerificationOtpResult>;
};
