// Quyền realtime gắn với access JWT và phiên refresh còn hiệu lực.
export const AUTH_REALTIME_ACCESS = Symbol('AUTH_REALTIME_ACCESS');

export type AuthRealtimeIdentity = {
    userId: string;
    sessionId: string;
    authVersion: number;
    expiresAtMs: number;
};

export type AuthRealtimeAccess = {
    verifyRealtime(token: string): Promise<AuthRealtimeIdentity | null>;
};
