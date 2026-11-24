// Hợp đồng user đã xác thực; không chứa password hash hay token nhạy cảm.
export type AuthUserStatus = 'active' | 'disabled';

export type AuthUser = {
    id: string;
    email: string;
    displayName: string;
    emailVerified: boolean;
    status: AuthUserStatus;
    authVersion: number;
    createdAt: Date;
};

export type AuthUserCredentials = AuthUser & {
    passwordHash: string;
};

export type PasswordResetIdentity = {
    id: string;
    email: string;
    passwordHash: string;
};

export type RegisterAuthUser = {
    email: string;
    displayName: string;
    passwordHash: string;
};
