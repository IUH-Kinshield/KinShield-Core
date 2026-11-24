// Chuyển ID do authentication package cấp sang text để hỗ trợ mọi store contract string.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class UseOpaqueAuthenticationIdentifiers1795478500000 implements MigrationInterface {
    name = 'UseOpaqueAuthenticationIdentifiers1795478500000';

    // Bỏ FK UUID cũ rồi giữ nguyên giá trị dưới dạng text cho session, refresh và email tokens.
    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'ALTER TABLE auth_sessions DROP CONSTRAINT IF EXISTS auth_sessions_user_id_fkey',
        );
        await queryRunner.query(
            'ALTER TABLE auth_refresh_tokens DROP CONSTRAINT IF EXISTS auth_refresh_tokens_user_id_fkey',
        );
        await queryRunner.query(
            'ALTER TABLE auth_email_tokens DROP CONSTRAINT IF EXISTS auth_email_tokens_user_id_fkey',
        );
        await queryRunner.query(
            'ALTER TABLE auth_sessions ALTER COLUMN user_id TYPE text USING user_id::text',
        );
        await queryRunner.query(
            'ALTER TABLE auth_refresh_tokens ALTER COLUMN family_id TYPE text USING family_id::text',
        );
        await queryRunner.query(
            'ALTER TABLE auth_refresh_tokens ALTER COLUMN user_id TYPE text USING user_id::text',
        );
        await queryRunner.query(
            'ALTER TABLE auth_revoked_refresh_families ALTER COLUMN family_id TYPE text USING family_id::text',
        );
        await queryRunner.query(
            'ALTER TABLE auth_email_tokens ALTER COLUMN user_id TYPE text USING user_id::text',
        );
    }

    // Rollback chỉ thành công nếu dữ liệu vẫn là UUID và còn user cha trong auth_users.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(
            'ALTER TABLE auth_sessions ALTER COLUMN user_id TYPE uuid USING user_id::uuid',
        );
        await queryRunner.query(
            'ALTER TABLE auth_refresh_tokens ALTER COLUMN family_id TYPE uuid USING family_id::uuid',
        );
        await queryRunner.query(
            'ALTER TABLE auth_refresh_tokens ALTER COLUMN user_id TYPE uuid USING user_id::uuid',
        );
        await queryRunner.query(
            'ALTER TABLE auth_revoked_refresh_families ALTER COLUMN family_id TYPE uuid USING family_id::uuid',
        );
        await queryRunner.query(
            'ALTER TABLE auth_email_tokens ALTER COLUMN user_id TYPE uuid USING user_id::uuid',
        );
        await queryRunner.query(`
            ALTER TABLE auth_sessions
            ADD CONSTRAINT auth_sessions_user_id_fkey
            FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
        `);
        await queryRunner.query(`
            ALTER TABLE auth_refresh_tokens
            ADD CONSTRAINT auth_refresh_tokens_user_id_fkey
            FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
        `);
        await queryRunner.query(`
            ALTER TABLE auth_email_tokens
            ADD CONSTRAINT auth_email_tokens_user_id_fkey
            FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
        `);
    }
}
