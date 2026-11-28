// Bổ sung bảng user_profile_extras độc lập để đồng bộ ảnh đại diện & tùy chọn an toàn giữa Web và Mobile.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateUserProfileExtrasTable1795800000000
    implements MigrationInterface
{
    name = 'CreateUserProfileExtrasTable1795800000000';

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE user_profile_extras (
                user_id uuid PRIMARY KEY,
                nickname varchar(120) NOT NULL DEFAULT '',
                family_role varchar(32) NOT NULL DEFAULT 'Con cái',
                phone varchar(32) NOT NULL DEFAULT '',
                safety_note varchar(300) NOT NULL DEFAULT '',
                avatar_data_url text NULL,
                avatar_preset_id varchar(32) NULL DEFAULT 'shield',
                avatar_frame varchar(16) NOT NULL DEFAULT 'rose',
                preferences jsonb NOT NULL DEFAULT '{"largeTextMode":false,"voiceAlertsEnabled":true,"blockOtpInCalls":true,"coSignAlertEnabled":true,"coSignThresholdVnd":5000000}'::jsonb,
                emergency_contacts jsonb NOT NULL DEFAULT '[]'::jsonb,
                trusted_accounts jsonb NOT NULL DEFAULT '[]'::jsonb,
                acknowledged_rule_ids text[] NOT NULL DEFAULT ARRAY[]::text[],
                activity_log jsonb NOT NULL DEFAULT '[]'::jsonb,
                updated_at timestamptz(3) NOT NULL DEFAULT now(),
                CONSTRAINT fk_user_profile_extras_user FOREIGN KEY (user_id) REFERENCES auth_users (id) ON DELETE CASCADE,
                CONSTRAINT chk_user_profile_extras_frame CHECK (avatar_frame IN ('rose', 'butter', 'sage', 'sky'))
            )
        `);
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE user_profile_extras');
    }
}
