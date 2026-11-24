// Port tài khoản auth; các truy vấn và cập nhật password nằm trong infrastructure.
import type {
    AuthUser,
    AuthUserCredentials,
    PasswordResetIdentity,
    RegisterAuthUser,
} from '@/modules/auth/application/types/auth-user.type.js';

export const AUTH_USER_REPOSITORY = Symbol('AUTH_USER_REPOSITORY');

export type AuthUserRepository = {
    create(input: RegisterAuthUser): Promise<AuthUser>;
    findById(id: string): Promise<AuthUser | null>;
    findByEmail(email: string): Promise<AuthUser | null>;
    findCredentialsByEmail(email: string): Promise<AuthUserCredentials | null>;
    findCredentialsById(id: string): Promise<AuthUserCredentials | null>;
    findPasswordResetIdentity(
        email: string,
    ): Promise<PasswordResetIdentity | null>;
    markEmailVerified(id: string, email: string): Promise<boolean>;
    updatePasswordHashIfUnchanged(
        id: string,
        currentHash: string,
        nextHash: string,
    ): Promise<boolean>;
    changePasswordHashIfUnchanged(
        id: string,
        currentHash: string,
        nextHash: string,
    ): Promise<boolean>;
    updatePasswordAndBumpAuthVersion(
        id: string,
        passwordHash: string,
    ): Promise<void>;
    bumpAuthVersion(id: string): Promise<boolean>;
};
