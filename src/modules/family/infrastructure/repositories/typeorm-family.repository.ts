// Adapter PostgreSQL giữ quyền và trạng thái ghép cặp nhất quán khi API chạy đồng thời.
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, IsNull, MoreThan, type EntityManager } from 'typeorm';
import { FamilyEntity } from '@/database/entities/family/family.entity.js';
import { FamilyInvitationEntity } from '@/database/entities/family/family-invitation.entity.js';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import {
    lockFamilyRow,
    readDatabaseNow,
} from '@/database/transactions/family-transaction.js';
import { cancelCoSignRequestsForRevokedGuardian } from '@/modules/co-sign/infrastructure/persistence/co-sign-transitions.js';
import type { CoSignUpdate } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import { FamilyError } from '@/modules/family/application/errors/family.error.js';
import { FAMILY_INVITATION_TTL_MS } from '@/modules/family/application/model/family-rules.js';
import type {
    FamilyInvitationInfo,
    FamilyMember,
    FamilyRole,
    FamilySnapshot,
    FamilySummary,
} from '@/modules/family/application/model/family.types.js';
import type { FamilyRepository } from '@/modules/family/application/ports/family.repository.js';

type FamilyHeader = Pick<FamilySnapshot, 'id' | 'name' | 'thresholdVnd'>;
type FamilyViewRow = FamilyHeader & {
    viewerRole: FamilyRole;
    membershipId: string;
    userId: string;
    displayName: string;
    memberRole: FamilyRole;
    joinedAt: Date;
};

// Chọn tường minh dữ liệu được phép trả, tránh chuyển entity hoặc mã mời ra API.
function toSnapshot(
    family: FamilyHeader,
    viewerRole: FamilyRole,
    members: FamilyMember[],
): FamilySnapshot {
    return {
        id: family.id,
        name: family.name,
        thresholdVnd: family.thresholdVnd,
        viewerRole,
        members: members.map(({ id, userId, displayName, role, joinedAt }) => ({
            id,
            userId,
            displayName,
            role,
            joinedAt,
        })),
    };
}

// Các thao tác ghi lên cùng một gia đình đều lấy khóa trên hàng families trước khi kiểm tra quyền.
@Injectable()
export class TypeOrmFamilyRepository implements FamilyRepository {
    constructor(private readonly dataSource: DataSource) {}

    // Gia đình và thành viên PARENT hoặc đều tạo thành công, hoặc đều rollback.
    create(userId: string, name: string): Promise<FamilySnapshot> {
        return this.dataSource.transaction(async (manager) => {
            const family = await manager.save(
                manager.create(FamilyEntity, { id: randomUUID(), name }),
            );
            const parent = await manager.save(
                manager.create(FamilyMembershipEntity, {
                    id: randomUUID(),
                    familyId: family.id,
                    userId,
                    role: 'PARENT',
                }),
            );
            return this.readLockedSnapshot(manager, family, parent.role);
        });
    }

    // Liệt kê đúng membership đang active của người gọi với ba trường dùng để chọn gia đình.
    listForMember(userId: string): Promise<FamilySummary[]> {
        return this.dataSource.query<FamilySummary[]>(
            `SELECT family.id, family.name, viewer.role AS "viewerRole"
             FROM family_memberships viewer
             INNER JOIN families family ON family.id = viewer.family_id
             WHERE viewer.user_id = $1 AND viewer.revoked_at IS NULL
             ORDER BY viewer.joined_at DESC, family.id`,
            [userId],
        );
    }

    // Đọc membership của người gọi và thành viên active trong cùng một snapshot PostgreSQL.
    async findForMember(
        familyId: string,
        userId: string,
    ): Promise<FamilySnapshot> {
        const rows = await this.dataSource.query<FamilyViewRow[]>(
            `SELECT family.id, family.name, family.threshold_vnd AS "thresholdVnd",
                    viewer.role AS "viewerRole", member.id AS "membershipId",
                    member.user_id AS "userId", member.role AS "memberRole",
                    member.joined_at AS "joinedAt", account.display_name AS "displayName"
             FROM families family
             INNER JOIN family_memberships viewer
                ON viewer.family_id = family.id AND viewer.user_id = $2 AND viewer.revoked_at IS NULL
             INNER JOIN family_memberships member
                ON member.family_id = family.id AND member.revoked_at IS NULL
             INNER JOIN auth_users account ON account.id = member.user_id
             WHERE family.id = $1
             ORDER BY member.role DESC`,
            [familyId, userId],
        );
        const [family] = rows;
        // Không phân biệt gia đình không tồn tại với gia đình người gọi không thuộc về.
        if (!family) throw new FamilyError('FAMILY_NOT_FOUND');
        return toSnapshot(
            family,
            family.viewerRole,
            rows.map(
                ({
                    membershipId,
                    userId: memberUserId,
                    memberRole,
                    displayName,
                    joinedAt,
                }) => ({
                    id: membershipId,
                    userId: memberUserId,
                    role: memberRole,
                    displayName,
                    joinedAt,
                }),
            ),
        );
    }

    // Cấp một mã live tại một thời điểm để PARENT có thể thay mã đã chia sẻ nhầm.
    issueInvitation(
        familyId: string,
        userId: string,
        codeHash: string,
    ): Promise<FamilyInvitationInfo> {
        return this.dataSource.transaction(async (manager) => {
            await this.lockFamily(manager, familyId);
            await this.requireParent(manager, familyId, userId);
            await this.requireVacantGuardian(manager, familyId);
            const now = await readDatabaseNow(manager);

            // Chỉ thu hồi mã vẫn còn dùng được, giữ mã cũ đã hết hạn với lỗi EXPIRED.
            await manager.update(
                FamilyInvitationEntity,
                {
                    familyId,
                    consumedAt: IsNull(),
                    revokedAt: IsNull(),
                    expiresAt: MoreThan(now),
                },
                { revokedAt: now },
            );
            const expiresAt = new Date(
                now.getTime() + FAMILY_INVITATION_TTL_MS,
            );
            const id = randomUUID();
            await manager.insert(FamilyInvitationEntity, {
                id,
                familyId,
                createdByUserId: userId,
                codeHash,
                createdAt: now,
                expiresAt,
            });
            return { id, familyId, expiresAt };
        });
    }

    // Tìm family bằng hash rồi khóa hàng family trước mọi thao tác ghi.
    // Đọc lại lời mời sau khi lấy khóa để thấy trạng thái do request đi trước cập nhật.
    // Cùng transaction ghi người nhận và thời điểm dùng; lỗi ở một thao tác sẽ rollback cả hai.
    acceptInvitation(
        userId: string,
        codeHash: string,
    ): Promise<FamilySnapshot> {
        return this.dataSource.transaction(
            'READ COMMITTED',
            async (manager) => {
                const lookup = await manager.findOne(FamilyInvitationEntity, {
                    select: { id: true, familyId: true },
                    where: { codeHash },
                });
                if (!lookup)
                    throw new FamilyError('FAMILY_INVITATION_NOT_FOUND');

                const family = await this.lockFamily(manager, lookup.familyId);
                const invitation = await this.findInvitation(
                    manager,
                    family.id,
                    lookup.id,
                );
                if (invitation.createdByUserId === userId) {
                    throw new FamilyError('FAMILY_INVITATION_SELF_ACCEPT');
                }
                const now = await readDatabaseNow(manager);
                this.requireAvailableInvitation(invitation, now);
                await this.requireVacantGuardian(manager, family.id);
                await manager.insert(FamilyMembershipEntity, {
                    id: randomUUID(),
                    familyId: family.id,
                    userId,
                    role: 'GUARDIAN',
                    joinedAt: now,
                });
                await manager.update(FamilyInvitationEntity, invitation.id, {
                    consumedAt: now,
                    consumedByUserId: userId,
                });
                return this.readLockedSnapshot(manager, family, 'GUARDIAN');
            },
        );
    }

    // PARENT có thể hủy mã chưa dùng. Lặp yêu cầu với mã đã hủy trả thành công để dễ retry.
    revokeInvitation(
        familyId: string,
        userId: string,
        invitationId: string,
    ): Promise<void> {
        return this.dataSource.transaction(async (manager) => {
            await this.lockFamily(manager, familyId);
            await this.requireParent(manager, familyId, userId);
            const invitation = await this.findInvitation(
                manager,
                familyId,
                invitationId,
            );
            if (invitation.revokedAt) return;

            const now = await readDatabaseNow(manager);
            this.requireAvailableInvitation(invitation, now);
            await manager.update(FamilyInvitationEntity, invitation.id, {
                revokedAt: now,
            });
        });
    }

    // Thu hồi đúng membership GUARDIAN và hủy các yêu cầu đang chờ người đó trong cùng transaction.
    // Khóa family rồi khóa membership; lấy giờ sau cả hai để thời gian chờ không biến EXPIRED thành CANCELLED.
    // Sau commit, trả danh sách yêu cầu bị hủy để use case phát thông báo độc lập.
    revokeGuardian(
        familyId: string,
        userId: string,
        membershipId: string,
    ): Promise<CoSignUpdate[]> {
        return this.dataSource.transaction(async (manager) => {
            await this.lockFamily(manager, familyId);
            await this.requireParent(manager, familyId, userId);
            const guardian = await manager.findOne(FamilyMembershipEntity, {
                where: { id: membershipId, familyId, role: 'GUARDIAN' },
                lock: { mode: 'pessimistic_write' },
            });
            if (!guardian) throw new FamilyError('FAMILY_MEMBER_NOT_FOUND');
            if (guardian.revokedAt) return [];

            const now = await readDatabaseNow(manager);
            await manager.update(FamilyMembershipEntity, guardian.id, {
                revokedAt: now,
            });
            return cancelCoSignRequestsForRevokedGuardian(
                manager,
                familyId,
                guardian.id,
                userId,
                now,
            );
        });
    }

    // Ghi ngưỡng hiện tại sau khi đối chiếu role PARENT từ database.
    updateThreshold(
        familyId: string,
        userId: string,
        thresholdVnd: number,
    ): Promise<FamilySnapshot> {
        return this.dataSource.transaction(async (manager) => {
            const family = await this.lockFamily(manager, familyId);
            await this.requireParent(manager, familyId, userId);
            family.thresholdVnd = thresholdVnd;
            await manager.save(family);
            return this.readLockedSnapshot(manager, family, 'PARENT');
        });
    }

    // Mọi thao tác ghi lấy cùng khóa trước để tránh tranh chấp giữa ghép cặp, thu hồi và đổi ngưỡng.
    private async lockFamily(
        manager: EntityManager,
        id: string,
    ): Promise<FamilyEntity> {
        const family = await lockFamilyRow(manager, id);
        if (!family) throw new FamilyError('FAMILY_NOT_FOUND');
        return family;
    }

    // Người ngoài nhận 404, còn thành viên active thiếu quyền chỉnh sửa nhận 403.
    private async requireParent(
        manager: EntityManager,
        familyId: string,
        userId: string,
    ): Promise<void> {
        const membership = await manager.findOneBy(FamilyMembershipEntity, {
            familyId,
            userId,
            revokedAt: IsNull(),
        });
        if (!membership) throw new FamilyError('FAMILY_NOT_FOUND');
        if (membership.role !== 'PARENT')
            throw new FamilyError('FAMILY_PARENT_REQUIRED');
    }

    // Phát hoặc tiêu thụ mã chỉ khi chưa có GUARDIAN active trong gia đình đang khóa.
    private async requireVacantGuardian(
        manager: EntityManager,
        familyId: string,
    ): Promise<void> {
        const guardianExists = await manager.existsBy(FamilyMembershipEntity, {
            familyId,
            role: 'GUARDIAN',
            revokedAt: IsNull(),
        });
        if (guardianExists)
            throw new FamilyError('FAMILY_GUARDIAN_ALREADY_ASSIGNED');
    }

    // Tìm lời mời trong đúng family để ID của family khác không bộc lộ qua API.
    private async findInvitation(
        manager: EntityManager,
        familyId: string,
        id: string,
    ): Promise<FamilyInvitationEntity> {
        const invitation = await manager.findOneBy(FamilyInvitationEntity, {
            id,
            familyId,
        });
        if (!invitation) throw new FamilyError('FAMILY_INVITATION_NOT_FOUND');
        return invitation;
    }

    // Giữ lỗi của trạng thái kết thúc ổn định, kể cả khi mã đã qua thời điểm hết hạn.
    private requireAvailableInvitation(
        invitation: FamilyInvitationEntity,
        now: Date,
    ): void {
        if (invitation.consumedAt)
            throw new FamilyError('FAMILY_INVITATION_USED');
        if (invitation.revokedAt)
            throw new FamilyError('FAMILY_INVITATION_REVOKED');
        if (invitation.expiresAt <= now)
            throw new FamilyError('FAMILY_INVITATION_EXPIRED');
    }

    // Sau khi ghi, vẫn giữ khóa family trong lúc đọc danh sách active và tên hiển thị được phép.
    private async readLockedSnapshot(
        manager: EntityManager,
        family: FamilyEntity,
        viewerRole: FamilyRole,
    ): Promise<FamilySnapshot> {
        const members = await manager.query<FamilyMember[]>(
            `SELECT member.id, member.user_id AS "userId", member.role,
                member.joined_at AS "joinedAt", account.display_name AS "displayName"
             FROM family_memberships member
             INNER JOIN auth_users account ON account.id = member.user_id
             WHERE member.family_id = $1 AND member.revoked_at IS NULL
             ORDER BY member.role DESC`,
            [family.id],
        );
        return toSnapshot(family, viewerRole, members);
    }
}
