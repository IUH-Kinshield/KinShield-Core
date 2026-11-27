import type { Namespace } from 'socket.io';
import type { CallAlert } from '@/modules/call-protection/application/model/call-protection.types.js';
import type { CallProtectionRepository } from '@/modules/call-protection/application/ports/call-protection.repository.js';
import { CALL_ALERT_CREATED } from '@/modules/call-protection/presentation/realtime/call-protection-events.js';
import { SocketCallAlertPublisher } from './socket-call-alert-publisher.js';

describe('SocketCallAlertPublisher', () => {
    const alert: CallAlert = {
        id: 'alert-id',
        familyId: 'family-id',
        sourceUserId: 'parent-user-id',
        sourceMembershipId: 'parent-membership-id',
        guardianMembershipId: 'guardian-membership-id',
        sessionId: 'session-id',
        riskScore: 94,
        stage: 3,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    let withActiveAssignedGuardian: ReturnType<typeof vi.fn>;
    let to: ReturnType<typeof vi.fn>;
    let emit: ReturnType<typeof vi.fn>;
    let publisher: SocketCallAlertPublisher;

    beforeEach(() => {
        withActiveAssignedGuardian = vi.fn();
        emit = vi.fn();
        to = vi.fn().mockReturnValue({ emit });
        publisher = new SocketCallAlertPublisher({
            withActiveAssignedGuardian,
        } as unknown as CallProtectionRepository);
        publisher.attach({ to } as unknown as Namespace);
    });

    it('emits metadata only to the exact active Guardian membership room', async () => {
        withActiveAssignedGuardian.mockImplementation(
            async (_familyId, _membershipId, deliver) => {
                deliver();
                return true;
            },
        );

        await publisher.publish(alert);

        expect(withActiveAssignedGuardian).toHaveBeenCalledWith(
            'family-id',
            'guardian-membership-id',
            expect.any(Function),
        );
        expect(to).toHaveBeenCalledWith(
            'family:family-id:membership:guardian-membership-id',
        );
        expect(emit).toHaveBeenCalledWith(CALL_ALERT_CREATED, {
            alertId: 'alert-id',
            version: 1,
            occurredAt: '2026-01-01T00:00:00.000Z',
        });
        expect(emit.mock.calls[0]).toHaveLength(2);
    });

    it('does not emit after the Guardian membership is no longer assigned', async () => {
        withActiveAssignedGuardian.mockResolvedValue(false);

        await publisher.publish(alert);

        expect(emit).not.toHaveBeenCalled();
    });
});
