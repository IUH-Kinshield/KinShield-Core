// Port distributed để giới hạn thử password theo email đã chuẩn hóa.
export const LOGIN_ATTEMPT_LIMITER = Symbol('LOGIN_ATTEMPT_LIMITER');

export type LoginAttemptLimiter = {
    consume(email: string): Promise<boolean>;
    reset(email: string): Promise<void>;
};
