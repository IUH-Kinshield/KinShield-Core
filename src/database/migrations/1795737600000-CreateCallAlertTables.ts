import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCallAlertTables1795737600000 implements MigrationInterface {
    name = 'CreateCallAlertTables1795737600000';

    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE call_alerts (
                id uuid PRIMARY KEY,
                family_id uuid NOT NULL,
                source_user_id uuid NOT NULL,
                source_membership_id uuid NOT NULL,
                guardian_membership_id uuid NOT NULL,
                session_id uuid NOT NULL,
                risk_score smallint NOT NULL,
                stage smallint NOT NULL,
                created_at timestamptz(3) NOT NULL,
                CONSTRAINT fk_call_alerts_family FOREIGN KEY (family_id) REFERENCES families (id) ON DELETE CASCADE,
                CONSTRAINT fk_call_alerts_source_user FOREIGN KEY (source_user_id) REFERENCES auth_users (id) ON DELETE RESTRICT,
                CONSTRAINT fk_call_alerts_source_membership FOREIGN KEY (source_membership_id) REFERENCES family_memberships (id) ON DELETE RESTRICT,
                CONSTRAINT fk_call_alerts_guardian_membership FOREIGN KEY (guardian_membership_id) REFERENCES family_memberships (id) ON DELETE RESTRICT,
                CONSTRAINT chk_call_alerts_risk_score CHECK (risk_score BETWEEN 90 AND 100),
                CONSTRAINT chk_call_alerts_stage CHECK (stage BETWEEN 0 AND 4)
            )
        `);
        await queryRunner.query(
            'CREATE UNIQUE INDEX idx_call_alerts_session ON call_alerts (family_id, session_id)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_call_alerts_guardian_inbox ON call_alerts (family_id, guardian_membership_id, created_at, id)',
        );
    }

    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE call_alerts');
    }
}
