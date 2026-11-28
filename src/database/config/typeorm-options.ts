// Dùng chung danh sách entity và migration cho Core runtime và TypeORM CLI.
import type { DataSourceOptions } from 'typeorm';
import { AuthEmailTokenEntity } from '@/database/entities/auth/auth-email-token.entity.js';
import { AuthRefreshTokenEntity } from '@/database/entities/auth/auth-refresh-token.entity.js';
import { AuthRevokedTokenFamilyEntity } from '@/database/entities/auth/auth-revoked-token-family.entity.js';
import { AuthSessionEntity } from '@/database/entities/auth/auth-session.entity.js';
import { AuthUserEntity } from '@/database/entities/auth/auth-user.entity.js';
import { CoSignAuditEventEntity } from '@/database/entities/co-sign/co-sign-audit-event.entity.js';
import { CoSignRequestEntity } from '@/database/entities/co-sign/co-sign-request.entity.js';
import { CallAlertEntity } from '@/database/entities/call-protection/call-alert.entity.js';
import { FamilyEntity } from '@/database/entities/family/family.entity.js';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import { FamilyInvitationEntity } from '@/database/entities/family/family-invitation.entity.js';
import { UserProfileExtrasEntity } from '@/database/entities/profile/user-profile-extras.entity.js';
import { CreateAuthenticationTables1795478400000 } from '@/database/migrations/1795478400000-CreateAuthenticationTables.js';
import { UseOpaqueAuthenticationIdentifiers1795478500000 } from '@/database/migrations/1795478500000-UseOpaqueAuthenticationIdentifiers.js';
import { CreateFamilyPairingTables1795651200000 } from '@/database/migrations/1795651200000-CreateFamilyPairingTables.js';
import { CreateCoSignTables1795651300000 } from '@/database/migrations/1795651300000-CreateCoSignTables.js';
import { CreateCallAlertTables1795737600000 } from '@/database/migrations/1795737600000-CreateCallAlertTables.js';
import { CreateUserProfileExtrasTable1795800000000 } from '@/database/migrations/1795800000000-CreateUserProfileExtrasTable.js';

// Giữ mức xác minh TLS hiện tại của pg nhưng tránh các alias sẽ đổi nghĩa ở phiên bản major tới.
function normalizePostgresSslMode(
    databaseUrl: string | undefined,
): string | undefined {
    if (!databaseUrl) {
        return databaseUrl;
    }

    // Chỉ thay sslmode cũ trong query; giữ nguyên credentials và các tham số kết nối còn lại.
    return databaseUrl.replace(
        /([?&]sslmode=)(?:prefer|require|verify-ca)(?=[&#]|$)/i,
        '$1verify-full',
    );
}

// Dùng chung cấu hình NestJS; local có thể đồng bộ schema, production dùng migration.
export const postgresDataSourceOptions: Extract<
    DataSourceOptions,
    { type: 'postgres' }
> = {
    type: 'postgres',
    url: normalizePostgresSslMode(process.env.DATABASE_URL),
    // Giới hạn chờ lấy kết nối mới khi PostgreSQL không phản hồi.
    connectTimeoutMS: 5_000,
    // Đăng ký tường minh để TypeORM CLI, build production và Vitest cùng nạp đúng module ESM đã biên dịch.
    entities: [
        AuthEmailTokenEntity,
        AuthRefreshTokenEntity,
        AuthRevokedTokenFamilyEntity,
        AuthSessionEntity,
        AuthUserEntity,
        FamilyEntity,
        FamilyMembershipEntity,
        FamilyInvitationEntity,
        CoSignRequestEntity,
        CoSignAuditEventEntity,
        CallAlertEntity,
        UserProfileExtrasEntity,
    ],
    migrations: [
        CreateAuthenticationTables1795478400000,
        UseOpaqueAuthenticationIdentifiers1795478500000,
        CreateFamilyPairingTables1795651200000,
        CreateCoSignTables1795651300000,
        CreateCallAlertTables1795737600000,
        CreateUserProfileExtrasTable1795800000000,
    ],
    synchronize: process.env.TYPEORM_SYNCHRONIZE === 'true',
    // Tự động chạy các migration mới khi ứng dụng khởi động (giống Flyway); có thể tắt qua TYPEORM_MIGRATIONS_RUN=false.
    migrationsRun: process.env.TYPEORM_MIGRATIONS_RUN !== 'false',
};
