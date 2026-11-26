// Bổ sung hai bảng Co-Sign và audit, giữ nguyên dữ liệu auth/family hiện có.
import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateCoSignTables1795651300000 implements MigrationInterface {
    name = 'CreateCoSignTables1795651300000';

    // Tạo request rồi audit theo thứ tự FK. Giữ thời gian chính xác đến mili giây như JavaScript Date.
    // Các index phục vụ retry, đọc theo vai trò và tìm yêu cầu đã quá hạn.
    async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`
            CREATE TABLE co_sign_requests (
                id uuid PRIMARY KEY,
                family_id uuid NOT NULL,
                created_by_user_id uuid NOT NULL,
                guardian_membership_id uuid NULL,
                transaction_id uuid NOT NULL,
                idempotency_key varchar(128) NOT NULL,
                fingerprint varchar(64) NOT NULL,
                amount_vnd integer NOT NULL,
                recipient_ref uuid NOT NULL,
                recipient_label varchar(80) NOT NULL,
                recipient_known boolean NOT NULL,
                threshold_vnd integer NOT NULL,
                risk_score smallint NULL,
                reason_codes text[] NOT NULL,
                status varchar(16) NOT NULL,
                created_at timestamptz(3) NOT NULL,
                expires_at timestamptz(3) NULL,
                decided_at timestamptz(3) NULL,
                decided_by_user_id uuid NULL,
                version integer NOT NULL,
                CONSTRAINT fk_co_sign_requests_family FOREIGN KEY (family_id) REFERENCES families (id) ON DELETE CASCADE,
                CONSTRAINT fk_co_sign_requests_creator FOREIGN KEY (created_by_user_id) REFERENCES auth_users (id) ON DELETE RESTRICT,
                CONSTRAINT fk_co_sign_requests_guardian FOREIGN KEY (guardian_membership_id) REFERENCES family_memberships (id),
                CONSTRAINT fk_co_sign_requests_decider FOREIGN KEY (decided_by_user_id) REFERENCES auth_users (id) ON DELETE RESTRICT,
                CONSTRAINT chk_co_sign_requests_amount CHECK (amount_vnd > 0),
                CONSTRAINT chk_co_sign_requests_threshold CHECK (threshold_vnd BETWEEN 500000 AND 500000000),
                CONSTRAINT chk_co_sign_requests_risk CHECK (risk_score BETWEEN 0 AND 100),
                CONSTRAINT chk_co_sign_requests_reasons CHECK (reason_codes <@ ARRAY['AMOUNT_THRESHOLD', 'HIGH_RISK']::text[]),
                CONSTRAINT chk_co_sign_requests_lifecycle CHECK (
                    (status = 'NOT_REQUIRED' AND guardian_membership_id IS NULL AND expires_at IS NULL
                        AND cardinality(reason_codes) = 0 AND decided_at IS NULL AND decided_by_user_id IS NULL AND version = 1)
                    OR (guardian_membership_id IS NOT NULL AND expires_at IS NOT NULL AND expires_at > created_at
                        AND cardinality(reason_codes) > 0 AND (
                            (status = 'PENDING_REVIEW' AND decided_at IS NULL AND decided_by_user_id IS NULL AND version = 1)
                            OR (status = 'EXPIRED' AND decided_at IS NOT NULL AND decided_at >= expires_at AND decided_by_user_id IS NULL AND version = 2)
                            OR (status IN ('APPROVED', 'BLOCKED', 'CANCELLED') AND decided_at IS NOT NULL
                                AND decided_at >= created_at AND decided_at < expires_at AND decided_by_user_id IS NOT NULL AND version = 2)
                        ))
                )
            )
        `);
        await queryRunner.query(
            'CREATE UNIQUE INDEX idx_co_sign_requests_idempotency ON co_sign_requests (family_id, created_by_user_id, idempotency_key)',
        );
        await queryRunner.query(
            'CREATE UNIQUE INDEX idx_co_sign_requests_transaction ON co_sign_requests (family_id, transaction_id)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_co_sign_requests_family_list ON co_sign_requests (family_id, created_at, id)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_co_sign_requests_guardian_list ON co_sign_requests (family_id, guardian_membership_id, created_at, id)',
        );
        await queryRunner.query(
            'CREATE INDEX idx_co_sign_requests_status_expiry ON co_sign_requests (status, expires_at)',
        );
        await queryRunner.query(`
            CREATE TABLE co_sign_audit_events (
                request_id uuid NOT NULL,
                request_version integer NOT NULL,
                event_type varchar(16) NOT NULL,
                previous_status varchar(16) NULL,
                status varchar(16) NOT NULL,
                actor_user_id uuid NULL,
                occurred_at timestamptz(3) NOT NULL,
                PRIMARY KEY (request_id, request_version),
                CONSTRAINT fk_co_sign_audit_request FOREIGN KEY (request_id) REFERENCES co_sign_requests (id) ON DELETE CASCADE,
                CONSTRAINT fk_co_sign_audit_actor FOREIGN KEY (actor_user_id) REFERENCES auth_users (id) ON DELETE RESTRICT,
                CONSTRAINT chk_co_sign_audit_event CHECK (
                    (event_type = 'CREATED' AND request_version = 1 AND previous_status IS NULL
                        AND status IN ('NOT_REQUIRED', 'PENDING_REVIEW') AND actor_user_id IS NOT NULL)
                    OR (event_type = 'RESOLVED' AND request_version = 2 AND previous_status IS NOT NULL
                        AND previous_status = 'PENDING_REVIEW'
                        AND ((status = 'EXPIRED' AND actor_user_id IS NULL)
                            OR (status IN ('APPROVED', 'BLOCKED', 'CANCELLED') AND actor_user_id IS NOT NULL)))
                )
            )
        `);
    }

    // Gỡ audit trước request; chạy rollback sẽ mất lịch sử Co-Sign của hai bảng này.
    async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query('DROP TABLE co_sign_audit_events');
        await queryRunner.query('DROP TABLE co_sign_requests');
    }
}
