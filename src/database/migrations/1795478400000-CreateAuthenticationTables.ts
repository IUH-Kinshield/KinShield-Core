// Tạo bảng tài khoản và trạng thái xác thực; rollback chỉ gỡ các bảng auth mới.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAuthenticationTables1795478400000 implements MigrationInterface {
    name = 'CreateAuthenticationTables1795478400000';

    // Tạo các bảng theo thứ tự FK và lập chỉ mục cho tra cứu đăng nhập, rotation, cleanup.
    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE auth_users (
                id uuid PRIMARY KEY,
                email varchar(254) NOT NULL,
                display_name varchar(120) NOT NULL,
                password_hash varchar(255) NOT NULL,
                status varchar(16) NOT NULL DEFAULT 'active',
                email_verified_at timestamptz NULL,
                auth_version integer NOT NULL DEFAULT 1,
                created_at timestamptz NOT NULL DEFAULT now(),
                updated_at timestamptz NOT NULL DEFAULT now(),
                CONSTRAINT chk_auth_users_status CHECK (status IN ('active', 'disabled')),
                CONSTRAINT chk_auth_users_auth_version CHECK (auth_version > 0)
            )
        `);
        await queryRunner.query(
            'CREATE UNIQUE INDEX idx_auth_users_email_unique ON auth_users (email)',
        );

        await queryRunner.query(`
            CREATE TABLE auth_sessions (
                id varchar(64) PRIMARY KEY,
                user_id text NOT NULL,
                created_at timestamptz NOT NULL,
                expires_at timestamptz NOT NULL,
                last_active_at timestamptz NOT NULL,
                mfa varchar(16) NULL,
                metadata jsonb NULL,
                CONSTRAINT chk_auth_sessions_mfa CHECK (mfa IS NULL OR mfa IN ('pending', 'verified'))
            )
        `);
        await queryRunner.query(
            'CREATE INDEX idx_auth_sessions_user_id ON auth_sessions (user_id)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_auth_sessions_expires_at ON auth_sessions (expires_at)',
        );

        await queryRunner.query(`
            CREATE TABLE auth_refresh_tokens (
                id varchar(64) PRIMARY KEY,
                family_id text NOT NULL,
                user_id text NOT NULL,
                created_at timestamptz NOT NULL,
                expires_at timestamptz NOT NULL,
                family_expires_at timestamptz NOT NULL,
                used_at timestamptz NULL,
                claims jsonb NULL
            )
        `);
        await queryRunner.query(
            'CREATE INDEX idx_auth_refresh_tokens_family ON auth_refresh_tokens (family_id)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_auth_refresh_tokens_user ON auth_refresh_tokens (user_id)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_auth_refresh_tokens_family_expiry ON auth_refresh_tokens (family_expires_at)',
        );

        await queryRunner.query(`
            CREATE TABLE auth_revoked_refresh_families (
                family_id text PRIMARY KEY,
                revoked_at timestamptz NOT NULL,
                family_expires_at timestamptz NOT NULL
            )
        `);
        await queryRunner.query(
            'CREATE INDEX idx_auth_revoked_refresh_families_expiry ON auth_revoked_refresh_families (family_expires_at)',
        );

        await queryRunner.query(`
            CREATE TABLE auth_email_tokens (
                id varchar(64) PRIMARY KEY,
                purpose varchar(24) NOT NULL,
                user_id text NOT NULL,
                email varchar(254) NOT NULL,
                fingerprint varchar(64) NULL,
                created_at timestamptz NOT NULL,
                expires_at timestamptz NOT NULL,
                CONSTRAINT chk_auth_email_tokens_purpose CHECK (purpose IN ('password-reset', 'email-verification'))
            )
        `);
        await queryRunner.query(
            'CREATE INDEX idx_auth_email_tokens_user_purpose ON auth_email_tokens (user_id, purpose)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_auth_email_tokens_expiry ON auth_email_tokens (expires_at)',
        );
    }

    // Gỡ phụ thuộc trước bảng users để rollback không để lại auth schema dở dang.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE auth_email_tokens');
        await queryRunner.query('DROP TABLE auth_revoked_refresh_families');
        await queryRunner.query('DROP TABLE auth_refresh_tokens');
        await queryRunner.query('DROP TABLE auth_sessions');
        await queryRunner.query('DROP TABLE auth_users');
    }
}
