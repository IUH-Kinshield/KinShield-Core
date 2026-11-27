import { Injectable } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import type {
    ActiveCallMembership,
    CallProtectionRepository,
} from '@/modules/call-protection/application/ports/call-protection.repository.js';

@Injectable()
export class TypeOrmCallProtectionRepository
    implements CallProtectionRepository
{
    constructor(private readonly dataSource: DataSource) {}

    async activeMembership(
        familyId: string,
        userId: string,
    ): Promise<ActiveCallMembership | null> {
        const membership = await this.dataSource.manager.findOne(
            FamilyMembershipEntity,
            {
                where: { familyId, userId, revokedAt: IsNull() },
                select: { id: true, role: true },
            },
        );
        return membership
            ? { id: membership.id, role: membership.role }
            : null;
    }

    async assignedGuardian(familyId: string): Promise<{ id: string } | null> {
        const membership = await this.dataSource.manager.findOne(
            FamilyMembershipEntity,
            {
                where: {
                    familyId,
                    role: 'GUARDIAN',
                    revokedAt: IsNull(),
                },
                select: { id: true },
            },
        );
        return membership ? { id: membership.id } : null;
    }

    async isAssignedActiveGuardian(
        familyId: string,
        membershipId: string,
    ): Promise<boolean> {
        const guardian = await this.assignedGuardian(familyId);
        return guardian?.id === membershipId;
    }
}
