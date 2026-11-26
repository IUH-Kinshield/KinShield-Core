// Snapshot bất biến của giao dịch mô phỏng, kèm trạng thái Co-Sign hiện tại.
import {
    Check,
    Column,
    Entity,
    ForeignKey,
    Index,
    PrimaryColumn,
} from 'typeorm';
import { AuthUserEntity } from '@/database/entities/auth/auth-user.entity.js';
import { FamilyEntity } from '@/database/entities/family/family.entity.js';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import type {
    CoSignReason,
    CoSignStatus,
} from '@/modules/co-sign/application/model/co-sign.types.js';

// Unique theo chủ thể và key giữ retry ổn định; transaction ID chặn tạo lại cùng giao dịch bằng key khác.
@Entity({ name: 'co_sign_requests' })
@Index(
    'idx_co_sign_requests_idempotency',
    ['familyId', 'createdBy', 'idempotencyKey'],
    { unique: true },
)
@Index('idx_co_sign_requests_transaction', ['familyId', 'transactionId'], {
    unique: true,
})
@Index('idx_co_sign_requests_family_list', ['familyId', 'createdAt', 'id'])
@Index('idx_co_sign_requests_guardian_list', [
    'familyId',
    'guardianMembershipId',
    'createdAt',
    'id',
])
@Index('idx_co_sign_requests_status_expiry', ['status', 'expiresAt'])
@Check('chk_co_sign_requests_amount', 'amount_vnd > 0')
@Check(
    'chk_co_sign_requests_threshold',
    'threshold_vnd BETWEEN 500000 AND 500000000',
)
@Check('chk_co_sign_requests_risk', 'risk_score BETWEEN 0 AND 100')
@Check(
    'chk_co_sign_requests_reasons',
    "reason_codes <@ ARRAY['AMOUNT_THRESHOLD', 'HIGH_RISK']::text[]",
)
@Check(
    'chk_co_sign_requests_lifecycle',
    `
    (status = 'NOT_REQUIRED' AND guardian_membership_id IS NULL AND expires_at IS NULL
        AND cardinality(reason_codes) = 0 AND decided_at IS NULL AND decided_by_user_id IS NULL AND version = 1)
    OR (guardian_membership_id IS NOT NULL AND expires_at IS NOT NULL AND expires_at > created_at
        AND cardinality(reason_codes) > 0 AND (
            (status = 'PENDING_REVIEW' AND decided_at IS NULL AND decided_by_user_id IS NULL AND version = 1)
            OR (status = 'EXPIRED' AND decided_at IS NOT NULL AND decided_at >= expires_at AND decided_by_user_id IS NULL AND version = 2)
            OR (status IN ('APPROVED', 'BLOCKED', 'CANCELLED') AND decided_at IS NOT NULL
                AND decided_at >= created_at AND decided_at < expires_at AND decided_by_user_id IS NOT NULL AND version = 2)
        ))
`,
)
export class CoSignRequestEntity {
    @PrimaryColumn('uuid')
    id!: string;

    @ForeignKey(() => FamilyEntity, {
        name: 'fk_co_sign_requests_family',
        onDelete: 'CASCADE',
    })
    @Column({ name: 'family_id', type: 'uuid' })
    familyId!: string;

    @ForeignKey(() => AuthUserEntity, {
        name: 'fk_co_sign_requests_creator',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'created_by_user_id', type: 'uuid' })
    createdBy!: string;

    @ForeignKey(() => FamilyMembershipEntity, {
        name: 'fk_co_sign_requests_guardian',
    })
    @Column({ name: 'guardian_membership_id', type: 'uuid', nullable: true })
    guardianMembershipId!: string | null;

    @Column({ name: 'transaction_id', type: 'uuid' })
    transactionId!: string;

    @Column({
        name: 'idempotency_key',
        type: 'varchar',
        length: 128,
        select: false,
    })
    idempotencyKey!: string;

    @Column({ name: 'fingerprint', type: 'varchar', length: 64, select: false })
    fingerprint!: string;

    @Column({ name: 'amount_vnd', type: 'integer' })
    amountVnd!: number;

    @Column({ name: 'recipient_ref', type: 'uuid' })
    recipientRef!: string;

    @Column({ name: 'recipient_label', type: 'varchar', length: 80 })
    recipientLabel!: string;

    @Column({ name: 'recipient_known', type: 'boolean' })
    recipientKnown!: boolean;

    @Column({ name: 'threshold_vnd', type: 'integer' })
    thresholdVnd!: number;

    @Column({ name: 'risk_score', type: 'smallint', nullable: true })
    riskScore!: number | null;

    @Column({ name: 'reason_codes', type: 'text', array: true })
    reasonCodes!: CoSignReason[];

    @Column({ type: 'varchar', length: 16 })
    status!: CoSignStatus;

    @Column({ name: 'created_at', type: 'timestamptz', precision: 3 })
    createdAt!: Date;

    @Column({
        name: 'expires_at',
        type: 'timestamptz',
        precision: 3,
        nullable: true,
    })
    expiresAt!: Date | null;

    @Column({
        name: 'decided_at',
        type: 'timestamptz',
        precision: 3,
        nullable: true,
    })
    decidedAt!: Date | null;

    @ForeignKey(() => AuthUserEntity, {
        name: 'fk_co_sign_requests_decider',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'decided_by_user_id', type: 'uuid', nullable: true })
    decidedBy!: string | null;

    @Column({ type: 'integer' })
    version!: number;
}
