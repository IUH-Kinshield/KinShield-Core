// Audit chỉ lưu trạng thái, người tác động và thời điểm, không sao chép dữ liệu giao dịch.
import { Check, Column, Entity, ForeignKey, PrimaryColumn } from 'typeorm';
import { AuthUserEntity } from '@/database/entities/auth/auth-user.entity.js';
import { CoSignRequestEntity } from '@/database/entities/co-sign/co-sign-request.entity.js';
import type { CoSignStatus } from '@/modules/co-sign/application/model/co-sign.types.js';

// Khóa ghép bảo vệ mỗi version chỉ có một sự kiện, kể cả khi lệnh quyết định được thử lại.
@Entity({ name: 'co_sign_audit_events' })
@Check(
    'chk_co_sign_audit_event',
    `
    (event_type = 'CREATED' AND request_version = 1 AND previous_status IS NULL
        AND status IN ('NOT_REQUIRED', 'PENDING_REVIEW') AND actor_user_id IS NOT NULL)
    OR (event_type = 'RESOLVED' AND request_version = 2 AND previous_status IS NOT NULL
        AND previous_status = 'PENDING_REVIEW'
        AND ((status = 'EXPIRED' AND actor_user_id IS NULL)
            OR (status IN ('APPROVED', 'BLOCKED', 'CANCELLED') AND actor_user_id IS NOT NULL)))
`,
)
export class CoSignAuditEventEntity {
    @ForeignKey(() => CoSignRequestEntity, {
        name: 'fk_co_sign_audit_request',
        onDelete: 'CASCADE',
    })
    @PrimaryColumn({ name: 'request_id', type: 'uuid' })
    requestId!: string;

    @PrimaryColumn({ name: 'request_version', type: 'integer' })
    requestVersion!: number;

    @Column({ name: 'event_type', type: 'varchar', length: 16 })
    eventType!: 'CREATED' | 'RESOLVED';

    @Column({
        name: 'previous_status',
        type: 'varchar',
        length: 16,
        nullable: true,
    })
    previousStatus!: 'PENDING_REVIEW' | null;

    @Column({ type: 'varchar', length: 16 })
    status!: CoSignStatus;

    @ForeignKey(() => AuthUserEntity, {
        name: 'fk_co_sign_audit_actor',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
    actorUserId!: string | null;

    @Column({ name: 'occurred_at', type: 'timestamptz', precision: 3 })
    occurredAt!: Date;
}
