import type {
    CallActor,
    CallAlert,
    CallAlertPage,
    CreateCallAlertInput,
} from '@/modules/call-protection/application/model/call-protection.types.js';
import type { CallAlertPublisher } from '@/modules/call-protection/application/ports/call-alert-publisher.js';
import type { CallAlertRepository } from '@/modules/call-protection/application/ports/call-alert.repository.js';
import { CallAlertService } from './call-alert.service.js';

describe('CallAlertService', () => {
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
    const input: CreateCallAlertInput = {
        familyId: alert.familyId,
        sourceUserId: alert.sourceUserId,
        sourceMembershipId: alert.sourceMembershipId,
        sessionId: alert.sessionId,
        riskScore: alert.riskScore,
        stage: alert.stage,
    };
    let repository: {
        createAlert: ReturnType<typeof vi.fn>;
        listAlerts: ReturnType<typeof vi.fn>;
    };
    let publisher: { publish: ReturnType<typeof vi.fn> };
    let service: CallAlertService;

    beforeEach(() => {
        repository = {
            createAlert: vi.fn().mockResolvedValue({ alert, created: true }),
            listAlerts: vi.fn(),
        };
        publisher = { publish: vi.fn().mockResolvedValue(undefined) };
        service = new CallAlertService(
            repository as unknown as CallAlertRepository,
            publisher as unknown as CallAlertPublisher,
        );
    });

    it('publishes metadata only after a new alert is committed', async () => {
        await expect(service.createForSession(input)).resolves.toBe(alert);

        expect(repository.createAlert).toHaveBeenCalledWith(input);
        expect(publisher.publish).toHaveBeenCalledWith(alert);
    });

    it('does not republish an idempotent retry', async () => {
        repository.createAlert.mockResolvedValue({ alert, created: false });

        await service.createForSession(input);

        expect(publisher.publish).not.toHaveBeenCalled();
    });

    it('returns the durable alert when socket publication fails', async () => {
        publisher.publish.mockRejectedValue(new Error('socket unavailable'));

        await expect(service.createForSession(input)).resolves.toBe(alert);
        expect(repository.createAlert).toHaveBeenCalledOnce();
    });

    it('propagates persistence failure without publishing', async () => {
        const failure = new Error('persistence failed');
        repository.createAlert.mockRejectedValue(failure);

        await expect(service.createForSession(input)).rejects.toBe(failure);
        expect(publisher.publish).not.toHaveBeenCalled();
    });

    it('lists alerts for the authenticated family user without trusting a membership ID', async () => {
        const actor: Pick<CallActor, 'familyId' | 'userId'> = {
            familyId: 'family-id',
            userId: 'guardian-user-id',
        };
        const page: CallAlertPage = { items: [alert], nextCursor: null };
        repository.listAlerts.mockResolvedValue(page);

        await expect(
            service.listForGuardian(actor, 20, 'cursor-id'),
        ).resolves.toBe(page);
        expect(repository.listAlerts).toHaveBeenCalledWith(
            actor,
            20,
            'cursor-id',
        );
    });
});
