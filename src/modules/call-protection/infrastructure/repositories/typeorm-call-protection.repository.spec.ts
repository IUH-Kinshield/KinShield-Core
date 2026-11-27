import { DataSource } from 'typeorm';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import { TypeOrmCallProtectionRepository } from './typeorm-call-protection.repository.js';

describe('TypeOrmCallProtectionRepository', () => {
    let findOne: ReturnType<typeof vi.fn>;
    let repository: TypeOrmCallProtectionRepository;

    beforeEach(() => {
        findOne = vi.fn();
        repository = new TypeOrmCallProtectionRepository({
            manager: { findOne },
        } as unknown as DataSource);
    });

    it('returns only active membership identity and role', async () => {
        findOne.mockResolvedValue({
            id: 'membership-id',
            role: 'PARENT',
            userId: 'private-user-id',
        });

        await expect(
            repository.activeMembership('family-id', 'user-id'),
        ).resolves.toEqual({ id: 'membership-id', role: 'PARENT' });
        expect(findOne).toHaveBeenCalledWith(
            FamilyMembershipEntity,
            expect.objectContaining({
                where: expect.objectContaining({
                    familyId: 'family-id',
                    userId: 'user-id',
                    revokedAt: expect.any(Object),
                }),
                select: { id: true, role: true },
            }),
        );
    });

    it('resolves only the current active Guardian membership', async () => {
        findOne.mockResolvedValueOnce({ id: 'guardian-id' });
        findOne.mockResolvedValueOnce({ id: 'guardian-id' });

        await expect(
            repository.assignedGuardian('family-id'),
        ).resolves.toEqual({ id: 'guardian-id' });
        await expect(
            repository.isAssignedActiveGuardian('family-id', 'guardian-id'),
        ).resolves.toBe(true);
        await expect(
            repository.isAssignedActiveGuardian('family-id', 'old-id'),
        ).resolves.toBe(false);
    });
});
