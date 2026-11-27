import type {
    CallActor,
    CallAlertPage,
} from '@/modules/call-protection/application/model/call-protection.types.js';
import type { CallAlertOperations } from '@/modules/call-protection/application/ports/call-alert-operations.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import type { ListCallAlertsDto } from '@/modules/call-protection/presentation/dto/requests/list-call-alerts.dto.js';
import { CallAlertController } from './call-alert.controller.js';

describe('CallAlertController', () => {
    let listForGuardian: ReturnType<typeof vi.fn>;
    let controller: CallAlertController;

    beforeEach(() => {
        listForGuardian = vi.fn();
        controller = new CallAlertController({
            listForGuardian,
        } as unknown as CallAlertOperations);
    });

    it('returns only public alert fields for the authenticated Guardian', async () => {
        const page: CallAlertPage = {
            items: [
                {
                    id: 'alert-id',
                    familyId: 'family-id',
                    sourceUserId: 'parent-user-id',
                    sourceMembershipId: 'parent-membership-id',
                    guardianMembershipId: 'guardian-membership-id',
                    sessionId: 'private-session-id',
                    riskScore: 94,
                    stage: 3,
                    createdAt: new Date('2026-01-01T00:00:00.000Z'),
                },
            ],
            nextCursor: 'alert-id',
        };
        listForGuardian.mockResolvedValue(page);
        const actor: Pick<CallActor, 'familyId' | 'userId'> = {
            familyId: 'family-id',
            userId: 'guardian-user-id',
        };

        await expect(
            controller.list(
                { id: actor.userId } as AuthUser,
                actor.familyId,
                { limit: '50', cursor: 'cursor-id' } as ListCallAlertsDto,
            ),
        ).resolves.toEqual({
            items: [
                {
                    alertId: 'alert-id',
                    riskScore: 94,
                    stage: 3,
                    createdAt: new Date('2026-01-01T00:00:00.000Z'),
                },
            ],
            nextCursor: 'alert-id',
        });
        expect(listForGuardian).toHaveBeenCalledWith(actor, 50, 'cursor-id');
    });

    it('defaults the inbox page size to twenty', async () => {
        listForGuardian.mockResolvedValue({ items: [], nextCursor: null });

        await controller.list(
            { id: 'guardian-user-id' } as AuthUser,
            'family-id',
            {},
        );

        expect(listForGuardian).toHaveBeenCalledWith(
            { familyId: 'family-id', userId: 'guardian-user-id' },
            20,
            undefined,
        );
    });
});
