// Đọc membership và phiên bản đã commit trong PostgreSQL trước khi gửi socket.
import { Injectable } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { CoSignRequestEntity } from '@/database/entities/co-sign/co-sign-request.entity.js';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import { lockFamilyRow } from '@/database/transactions/family-transaction.js';
import type { AuthRealtimeIdentity } from '@/modules/auth/application/ports/auth-realtime-access.js';
import { findActiveRealtimeSessionIds } from '@/modules/auth/infrastructure/authentication-store/active-realtime-sessions.js';
import type { CoSignUpdate } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import { canReceiveCoSignUpdate } from '@/modules/co-sign/application/realtime/co-sign-event.js';

// Dùng cùng khóa gia đình với các transaction cập nhật yêu cầu và thu hồi membership.
@Injectable()
export class TypeOrmCoSignRealtimeRepository {
    constructor(private readonly dataSource: DataSource) {}

    // Tra quyền hiện hành theo danh tính đã xác thực và family mà client yêu cầu.
    activeMembership(familyId: string, userId: string) {
        return this.dataSource.manager.findOneBy(FamilyMembershipEntity, {
            familyId,
            userId,
            revokedAt: IsNull(),
        });
    }

    // Giữ khóa đọc family đến lúc đưa packet vào socket để đồng bộ với thu hồi membership.
    // Bỏ cập nhật cũ nếu version mới hơn đã commit trong lúc chờ khóa.
    // Tra phiên trên cùng connection sau khi đã lấy khóa để thấy logout đã commit trong lúc chờ.
    async withCurrentViewers(
        update: CoSignUpdate,
        identities: readonly AuthRealtimeIdentity[],
        deliver: (
            membershipIds: ReadonlySet<string>,
            sessionIds: ReadonlySet<string>,
        ) => void,
    ): Promise<void> {
        await this.dataSource.transaction('READ COMMITTED', async (manager) => {
            if (
                !(await lockFamilyRow(
                    manager,
                    update.familyId,
                    'pessimistic_read',
                ))
            )
                return;

            // Renderer socket chỉ cần chủ thể, người được gán và phiên bản.
            const request = await manager.findOne(CoSignRequestEntity, {
                where: { id: update.requestId, familyId: update.familyId },
                select: {
                    createdBy: true,
                    guardianMembershipId: true,
                    status: true,
                    version: true,
                },
            });
            if (
                request?.version !== update.version ||
                request.status !== update.status
            )
                return;

            const members = await manager.find(FamilyMembershipEntity, {
                where: { familyId: update.familyId, revokedAt: IsNull() },
                select: { id: true, userId: true, role: true },
            });
            const membershipIds = new Set(
                members
                    .filter((member) => canReceiveCoSignUpdate(request, member))
                    .map(({ id }) => id),
            );
            const sessionIds = await findActiveRealtimeSessionIds(
                manager,
                identities,
            );
            deliver(membershipIds, sessionIds);
        });
    }
}
