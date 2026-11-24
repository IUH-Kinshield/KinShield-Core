// Giữ mọi truy vấn tài khoản/password ở infrastructure; password hash chỉ lộ qua truy vấn được chọn.
import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuthUserEntity } from '@/database/entities/auth/auth-user.entity.js';
import { DuplicateAuthEmailError } from '@/modules/auth/application/errors/duplicate-auth-email.error.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import type {
    AuthUser,
    AuthUserCredentials,
    PasswordResetIdentity,
    RegisterAuthUser,
} from '@/modules/auth/application/types/auth-user.type.js';

// Cung cấp truy vấn và cập nhật tài khoản theo hợp đồng của application.
@Injectable()
export class TypeOrmAuthUserRepository implements AuthUserRepository {
    constructor(
        @InjectRepository(AuthUserEntity)
        private readonly users: Repository<AuthUserEntity>,
    ) {}

    // Chỉ unique constraint của PostgreSQL quyết định email có thể tạo đồng thời hay không.
    async create(input: RegisterAuthUser): Promise<AuthUser> {
        const now = new Date();
        const entity = this.users.create({
            id: randomUUID(),
            email: input.email,
            displayName: input.displayName,
            passwordHash: input.passwordHash,
            status: 'active',
            emailVerifiedAt: null,
            authVersion: 1,
            createdAt: now,
            updatedAt: now,
        });

        try {
            await this.users.insert(entity);
        } catch (error) {
            // Hai request cùng email có thể qua validation; lỗi unique được đổi thành xung đột nghiệp vụ.
            if (this.isUniqueViolation(error)) {
                throw new DuplicateAuthEmailError();
            }
            throw error;
        }

        return this.toAuthUser(entity);
    }

    // Tải hồ sơ công khai cho JWT guard; cột password_hash bị loại mặc định khỏi SELECT.
    async findById(id: string): Promise<AuthUser | null> {
        const user = await this.users.findOne({ where: { id } });
        return user ? this.toAuthUser(user) : null;
    }

    // Chỉ trả hồ sơ an toàn của tài khoản đang hoạt động để OTP không chạm vào password hash.
    async findByEmail(email: string): Promise<AuthUser | null> {
        const user = await this.users.findOne({
            where: { email, status: 'active' },
        });
        return user ? this.toAuthUser(user) : null;
    }

    // Đọc password hash riêng để login có thể so sánh hằng thời gian.
    async findCredentialsByEmail(
        email: string,
    ): Promise<AuthUserCredentials | null> {
        const user = await this.users
            .createQueryBuilder('auth_user')
            .addSelect('auth_user.passwordHash')
            .where('auth_user.email = :email', { email })
            .getOne();
        return user ? this.toCredentials(user) : null;
    }

    // Đọc credential theo id để đổi mật khẩu mà không đưa hash ra khỏi application flow.
    async findCredentialsById(id: string): Promise<AuthUserCredentials | null> {
        const user = await this.users
            .createQueryBuilder('auth_user')
            .addSelect('auth_user.passwordHash')
            .where('auth_user.id = :id', { id })
            .getOne();
        return user ? this.toCredentials(user) : null;
    }

    // Trả đúng dữ liệu mà reset handler cần để ràng buộc token với email và hash hiện tại.
    async findPasswordResetIdentity(
        email: string,
    ): Promise<PasswordResetIdentity | null> {
        const user = await this.users
            .createQueryBuilder('auth_user')
            .addSelect('auth_user.passwordHash')
            .where('auth_user.email = :email', { email })
            .andWhere('auth_user.status = :status', { status: 'active' })
            .getOne();
        return user
            ? {
                  id: user.id,
                  email: user.email,
                  passwordHash: user.passwordHash,
              }
            : null;
    }

    // Chỉ xác minh khi user và email hiện tại vẫn khớp với email đã nhận link.
    async markEmailVerified(id: string, email: string): Promise<boolean> {
        const result = await this.users
            .createQueryBuilder()
            .update(AuthUserEntity)
            .set({
                emailVerifiedAt: () => 'COALESCE(email_verified_at, NOW())',
                updatedAt: () => 'NOW()',
            })
            .where('id = :id', { id })
            .andWhere('email = :email', { email })
            .execute();
        return result.affected === 1;
    }

    // Rehash khi chi phí scrypt tăng nhưng không ghi đè password đổi đồng thời.
    async updatePasswordHashIfUnchanged(
        id: string,
        currentHash: string,
        nextHash: string,
    ): Promise<boolean> {
        const result = await this.users
            .createQueryBuilder()
            .update(AuthUserEntity)
            .set({ passwordHash: nextHash, updatedAt: () => 'NOW()' })
            .where('id = :id', { id })
            .andWhere('password_hash = :currentHash', { currentHash })
            .execute();
        return result.affected === 1;
    }

    // Password change cạnh tranh chỉ được một request commit; cùng câu lệnh tăng version JWT.
    async changePasswordHashIfUnchanged(
        id: string,
        currentHash: string,
        nextHash: string,
    ): Promise<boolean> {
        const result = await this.users
            .createQueryBuilder()
            .update(AuthUserEntity)
            .set({
                passwordHash: nextHash,
                authVersion: () => 'auth_version + 1',
                updatedAt: () => 'NOW()',
            })
            .where('id = :id', { id })
            .andWhere('password_hash = :currentHash', { currentHash })
            .execute();
        return result.affected === 1;
    }

    // Password reset luôn tăng phiên bản auth để JWT đã phát không còn hợp lệ.
    async updatePasswordAndBumpAuthVersion(
        id: string,
        passwordHash: string,
    ): Promise<void> {
        await this.users
            .createQueryBuilder()
            .update(AuthUserEntity)
            .set({
                passwordHash,
                authVersion: () => 'auth_version + 1',
                updatedAt: () => 'NOW()',
            })
            .where('id = :id', { id })
            .execute();
    }

    // Tăng auth_version trước khi logout-all để mọi access token cũ bị từ chối tức thì.
    async bumpAuthVersion(id: string): Promise<boolean> {
        const result = await this.users
            .createQueryBuilder()
            .update(AuthUserEntity)
            .set({
                authVersion: () => 'auth_version + 1',
                updatedAt: () => 'NOW()',
            })
            .where('id = :id', { id })
            .execute();
        return result.affected === 1;
    }

    // Chỉ chuyển lỗi driver có mã PostgreSQL 23505; lỗi hạ tầng khác phải được giữ nguyên.
    private isUniqueViolation(error: unknown): boolean {
        if (typeof error !== 'object' || error === null) {
            return false;
        }
        const driverError = Reflect.get(error, 'driverError');
        return (
            typeof driverError === 'object' &&
            driverError !== null &&
            Reflect.get(driverError, 'code') === '23505'
        );
    }

    // Chỉ trả hồ sơ an toàn; boolean xác minh được tính từ timestamp dữ liệu.
    private toAuthUser(user: AuthUserEntity): AuthUser {
        return {
            id: user.id,
            email: user.email,
            displayName: user.displayName,
            emailVerified: user.emailVerifiedAt !== null,
            status: user.status,
            authVersion: user.authVersion,
            createdAt: user.createdAt,
        };
    }

    // Dùng riêng cho login và password reset; hash không đi vào DTO hoặc JWT.
    private toCredentials(user: AuthUserEntity): AuthUserCredentials {
        return {
            ...this.toAuthUser(user),
            passwordHash: user.passwordHash,
        };
    }
}
