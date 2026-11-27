import { DataSource } from 'typeorm';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import {
    CallAlertPersistenceError,
    CallProtectionAccessError,
    CallProtectionInputError,
} from '@/modules/call-protection/application/errors/call-protection.errors.js';
import type { CreateCallAlertInput } from '@/modules/call-protection/application/model/call-protection.types.js';
import { TypeOrmCallProtectionRepository } from './typeorm-call-protection.repository.js';

describe('TypeOrmCallProtectionRepository', () => {
    let findOne: ReturnType<typeof vi.fn>;
    let query: ReturnType<typeof vi.fn>;
    let transaction: ReturnType<typeof vi.fn>;
    let repository: TypeOrmCallProtectionRepository;

    beforeEach(() => {
        findOne = vi.fn();
        query = vi.fn();
        const manager = { findOne, query };
        transaction = vi.fn(
            async (
                _isolation: string,
                callback: (manager: typeof manager) => Promise<unknown>,
            ) => callback(manager),
        );
        repository = new TypeOrmCallProtectionRepository({
            manager,
            transaction,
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

        await expect(
            repository.assignedGuardian('family-id'),
        ).resolves.toEqual({ id: 'guardian-id' });
    });

    it('delivers while the family is locked for the assigned active Guardian', async () => {
        const deliver = vi.fn();
        findOne
            .mockResolvedValueOnce({ id: 'family-id' })
            .mockResolvedValueOnce({ id: 'guardian-id' });

        await expect(
            repository.withActiveAssignedGuardian(
                'family-id',
                'guardian-id',
                deliver,
            ),
        ).resolves.toBe(true);

        expect(transaction).toHaveBeenCalledOnce();
        expect(deliver).toHaveBeenCalledOnce();
    });

    it('does not deliver after assignment or active membership has changed', async () => {
        const deliver = vi.fn();
        findOne
            .mockResolvedValueOnce({ id: 'family-id' })
            .mockResolvedValueOnce({ id: 'replacement-guardian-id' });

        await expect(
            repository.withActiveAssignedGuardian(
                'family-id',
                'guardian-id',
                deliver,
            ),
        ).resolves.toBe(false);

        expect(deliver).not.toHaveBeenCalled();
    });

    it('persists a minimal SOS for the current Guardian in a family transaction', async () => {
        const input: CreateCallAlertInput = {
            familyId: 'family-id',
            sourceUserId: 'parent-user-id',
            sourceMembershipId: 'parent-membership-id',
            sessionId: 'session-id',
            riskScore: 94,
            stage: 3,
        };
        const createdAt = new Date('2026-01-01T00:00:00.000Z');
        findOne
            .mockResolvedValueOnce({ id: 'family-id' })
            .mockResolvedValueOnce({
                id: 'parent-membership-id',
                userId: 'parent-user-id',
                role: 'PARENT',
            })
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ id: 'guardian-membership-id' });
        query.mockResolvedValue([
            {
                id: 'alert-id',
                familyId: 'family-id',
                sourceUserId: 'parent-user-id',
                sourceMembershipId: 'parent-membership-id',
                guardianMembershipId: 'guardian-membership-id',
                sessionId: 'session-id',
                riskScore: 94,
                stage: 3,
                createdAt,
            },
        ]);

        await expect(repository.createAlert(input)).resolves.toEqual({
            alert: {
                id: 'alert-id',
                familyId: 'family-id',
                sourceUserId: 'parent-user-id',
                sourceMembershipId: 'parent-membership-id',
                guardianMembershipId: 'guardian-membership-id',
                sessionId: 'session-id',
                riskScore: 94,
                stage: 3,
                createdAt,
            },
            created: true,
        });
        expect(transaction).toHaveBeenCalledOnce();
        expect(query).toHaveBeenCalledOnce();
        expect(query.mock.calls[0][0]).toContain('ON CONFLICT');
        expect(query.mock.calls[0][0]).not.toMatch(/transcript|audio|phone/i);
    });

    it('rejects alert creation when the source membership is not an active Parent', async () => {
        findOne
            .mockResolvedValueOnce({ id: 'family-id' })
            .mockResolvedValueOnce(null);

        await expect(
            repository.createAlert({
                familyId: 'family-id',
                sourceUserId: 'parent-user-id',
                sourceMembershipId: 'parent-membership-id',
                sessionId: 'session-id',
                riskScore: 94,
                stage: 3,
            }),
        ).rejects.toBeInstanceOf(CallProtectionAccessError);
        expect(query).not.toHaveBeenCalled();
    });

    it('converts PostgreSQL connection failures into a typed persistence failure', async () => {
        transaction.mockRejectedValue(
            Object.assign(new Error('connection failed'), {
                code: 'ECONNREFUSED',
            }),
        );

        await expect(
            repository.createAlert({
                familyId: 'family-id',
                sourceUserId: 'parent-user-id',
                sourceMembershipId: 'parent-membership-id',
                sessionId: 'session-id',
                riskScore: 94,
                stage: 3,
            }),
        ).rejects.toBeInstanceOf(CallAlertPersistenceError);
    });

    it('rejects invalid alert-page limits before querying', async () => {
        await expect(
            repository.listAlerts(
                { familyId: 'family-id', userId: 'guardian-user-id' },
                51,
            ),
        ).rejects.toBeInstanceOf(CallProtectionInputError);
        expect(transaction).not.toHaveBeenCalled();
    });

    it('paginates only the active Guardian membership inbox', async () => {
        const createdAt = new Date('2026-01-01T00:00:00.000Z');
        findOne
            .mockResolvedValueOnce({ id: 'family-id' })
            .mockResolvedValueOnce({ id: 'guardian-membership-id' });
        query
            .mockResolvedValueOnce([{ createdAt }])
            .mockResolvedValueOnce([
                {
                    id: 'alert-3',
                    familyId: 'family-id',
                    sourceUserId: 'parent-user-id',
                    sourceMembershipId: 'parent-membership-id',
                    guardianMembershipId: 'guardian-membership-id',
                    sessionId: 'session-3',
                    riskScore: 94,
                    stage: 3,
                    createdAt,
                },
                {
                    id: 'alert-2',
                    familyId: 'family-id',
                    sourceUserId: 'parent-user-id',
                    sourceMembershipId: 'parent-membership-id',
                    guardianMembershipId: 'guardian-membership-id',
                    sessionId: 'session-2',
                    riskScore: 92,
                    stage: 2,
                    createdAt,
                },
                {
                    id: 'alert-1',
                    familyId: 'family-id',
                    sourceUserId: 'parent-user-id',
                    sourceMembershipId: 'parent-membership-id',
                    guardianMembershipId: 'guardian-membership-id',
                    sessionId: 'session-1',
                    riskScore: 90,
                    stage: 1,
                    createdAt,
                },
            ]);

        await expect(
            repository.listAlerts(
                { familyId: 'family-id', userId: 'guardian-user-id' },
                2,
                '550e8400-e29b-41d4-a716-446655440000',
            ),
        ).resolves.toMatchObject({
            items: [{ id: 'alert-3' }, { id: 'alert-2' }],
            nextCursor: 'alert-2',
        });
        expect(findOne).toHaveBeenLastCalledWith(
            FamilyMembershipEntity,
            expect.objectContaining({
                where: expect.objectContaining({
                    familyId: 'family-id',
                    userId: 'guardian-user-id',
                    role: 'GUARDIAN',
                    revokedAt: expect.any(Object),
                }),
            }),
        );
        expect(query.mock.calls[1][0]).toContain(
            'guardian_membership_id = $2',
        );
        expect(query.mock.calls[1][1]).toEqual([
            'family-id',
            'guardian-membership-id',
            createdAt,
            '550e8400-e29b-41d4-a716-446655440000',
            3,
        ]);
    });
});
