// Bổ sung schema Phase 02, dùng auth_users có sẵn làm nguồn danh tính.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateFamilyPairingTables1795651200000 implements MigrationInterface {
    name = 'CreateFamilyPairingTables1795651200000';

    // Tạo gia đình trước membership và lời mời; schema auth chỉ được tham chiếu qua FK.
    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE families (
                id uuid PRIMARY KEY,
                name varchar(120) NOT NULL,
                threshold_vnd integer NOT NULL DEFAULT 5000000,
                created_at timestamptz NOT NULL DEFAULT now(),
                updated_at timestamptz NOT NULL DEFAULT now(),
                CONSTRAINT chk_families_threshold_vnd
                    CHECK (threshold_vnd BETWEEN 500000 AND 500000000)
            )
        `);
        await queryRunner.query(`
            CREATE TABLE family_memberships (
                id uuid PRIMARY KEY,
                family_id uuid NOT NULL,
                user_id uuid NOT NULL,
                role varchar(16) NOT NULL,
                joined_at timestamptz NOT NULL DEFAULT now(),
                revoked_at timestamptz NULL,
                CONSTRAINT fk_family_memberships_family
                    FOREIGN KEY (family_id) REFERENCES families (id) ON DELETE CASCADE,
                CONSTRAINT fk_family_memberships_user
                    FOREIGN KEY (user_id) REFERENCES auth_users (id) ON DELETE RESTRICT,
                CONSTRAINT chk_family_memberships_role CHECK (role IN ('PARENT', 'GUARDIAN'))
            )
        `);
        await queryRunner.query(`
            CREATE UNIQUE INDEX idx_family_memberships_active_user
                ON family_memberships (family_id, user_id) WHERE revoked_at IS NULL
        `);
        await queryRunner.query(`
            CREATE UNIQUE INDEX idx_family_memberships_active_role
                ON family_memberships (family_id, role) WHERE revoked_at IS NULL
        `);
        await queryRunner.query(`
            CREATE TABLE family_invitations (
                id uuid PRIMARY KEY,
                family_id uuid NOT NULL,
                created_by_user_id uuid NOT NULL,
                code_hash varchar(64) NOT NULL,
                created_at timestamptz NOT NULL,
                expires_at timestamptz NOT NULL,
                consumed_at timestamptz NULL,
                consumed_by_user_id uuid NULL,
                revoked_at timestamptz NULL,
                CONSTRAINT fk_family_invitations_family
                    FOREIGN KEY (family_id) REFERENCES families (id) ON DELETE CASCADE,
                CONSTRAINT fk_family_invitations_creator
                    FOREIGN KEY (created_by_user_id) REFERENCES auth_users (id) ON DELETE RESTRICT,
                CONSTRAINT fk_family_invitations_consumer
                    FOREIGN KEY (consumed_by_user_id) REFERENCES auth_users (id) ON DELETE RESTRICT,
                CONSTRAINT chk_family_invitations_expiry CHECK (expires_at > created_at),
                CONSTRAINT chk_family_invitations_consumer
                    CHECK ((consumed_at IS NULL) = (consumed_by_user_id IS NULL)),
                CONSTRAINT chk_family_invitations_status CHECK (consumed_at IS NULL OR revoked_at IS NULL)
            )
        `);
        await queryRunner.query(
            'CREATE UNIQUE INDEX idx_family_invitations_code_hash ON family_invitations (code_hash)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_family_invitations_family ON family_invitations (family_id)',
        );
    }

    // Gỡ bảng phụ thuộc trước; rollback sẽ xóa dữ liệu ghép cặp, giữ nguyên schema auth.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE family_invitations');
        await queryRunner.query('DROP TABLE family_memberships');
        await queryRunner.query('DROP TABLE families');
    }
}
