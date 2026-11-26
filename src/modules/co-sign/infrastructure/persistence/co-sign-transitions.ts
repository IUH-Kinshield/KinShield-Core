// Ghi trạng thái cuối và audit trong transaction đang giữ khóa family; dùng chung với Family.
import type { EntityManager } from 'typeorm';
import { CoSignAuditEventEntity } from '@/database/entities/co-sign/co-sign-audit-event.entity.js';
import { CoSignRequestEntity } from '@/database/entities/co-sign/co-sign-request.entity.js';
import type { CoSignResolution } from '@/modules/co-sign/application/model/co-sign.types.js';
import type { CoSignUpdate } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';

// Chỉ chuyển một request đang chờ. Nếu audit lỗi, transaction bên gọi rollback cả cập nhật.
export async function finalizeCoSignRequest(
    manager: EntityManager,
    request: CoSignRequestEntity,
    status: CoSignResolution,
    now: Date,
    actorUserId: string | null,
): Promise<CoSignRequestEntity> {
    const transition = {
        status,
        version: request.version + 1,
        decidedAt: status === 'EXPIRED' ? request.expiresAt : now,
        decidedBy: status === 'EXPIRED' ? null : actorUserId,
    };
    const update = await manager.update(
        CoSignRequestEntity,
        { id: request.id, status: 'PENDING_REVIEW', version: request.version },
        transition,
    );
    // Khi đã giữ khóa, lệch trạng thái cho thấy dữ liệu không còn đúng invariant của transaction.
    if (update.affected !== 1)
        throw new Error('Locked Co-Sign request could not be finalized');

    await manager.insert(CoSignAuditEventEntity, {
        requestId: request.id,
        requestVersion: transition.version,
        eventType: 'RESOLVED',
        previousStatus: 'PENDING_REVIEW',
        status,
        actorUserId: transition.decidedBy,
        occurredAt: now,
    });
    return Object.assign(request, transition);
}

// Khi thu hồi membership, hủy theo đúng assignment và chỉ trước hạn.
// Dữ liệu hết hạn được coi là EXPIRED; Phase 04 sẽ có tác vụ quét độc lập.
// CTE ghi audit theo hàng cập nhật, tránh tải danh sách và giữ tất cả thay đổi trong cùng transaction.
export async function cancelCoSignRequestsForRevokedGuardian(
    manager: EntityManager,
    familyId: string,
    membershipId: string,
    actorUserId: string,
    now: Date,
): Promise<CoSignUpdate[]> {
    const changed = await manager.query<
        { requestId: string; version: number }[]
    >(
        `WITH cancelled AS (
            UPDATE co_sign_requests
            SET status = 'CANCELLED', version = version + 1,
                decided_at = $4, decided_by_user_id = $3
            WHERE family_id = $1 AND guardian_membership_id = $2
                AND status = 'PENDING_REVIEW' AND expires_at > $4
            RETURNING id, version
        ), audited AS (
            INSERT INTO co_sign_audit_events
                (request_id, request_version, event_type, previous_status, status, actor_user_id, occurred_at)
            SELECT id, version, 'RESOLVED', 'PENDING_REVIEW', 'CANCELLED', $3, $4
            FROM cancelled
            RETURNING request_id AS "requestId", request_version AS version
        )
        SELECT "requestId", version FROM audited`,
        [familyId, membershipId, actorUserId, now],
    );
    return changed.map(({ requestId, version }) => ({
        requestId,
        familyId,
        version,
        status: 'CANCELLED',
        occurredAt: now,
    }));
}
