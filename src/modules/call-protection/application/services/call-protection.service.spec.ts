import { CallAiUnavailableError } from '@/modules/call-protection/application/errors/call-ai-unavailable.error.js';
import {
    CallAlertPersistenceError,
    CallProtectionAccessError,
    CallProtectionInputError,
} from '@/modules/call-protection/application/errors/call-protection.errors.js';
import type { CallSession } from '@/modules/call-protection/application/model/call-protection.types.js';
import type { CallAiClient } from '@/modules/call-protection/application/ports/call-ai-client.js';
import type { CallAlertOperations } from '@/modules/call-protection/application/ports/call-alert-operations.js';
import type { CallProtectionRepository } from '@/modules/call-protection/application/ports/call-protection.repository.js';
import type { CallSessionStore } from '@/modules/call-protection/application/ports/call-session-store.js';
import { CallProtectionService } from './call-protection.service.js';

const actor = {
    familyId: 'family-id',
    userId: 'parent-id',
    membershipId: 'membership-id',
};

const session: CallSession = {
    id: 'session-id',
    familyId: actor.familyId,
    parentUserId: actor.userId,
    parentMembershipId: actor.membershipId,
    nextSequence: 1,
    history: ['prior redacted segment'],
    hardExpiresAtMs: Date.now() + 60_000,
};

const safeAnalysis = {
    riskScore: 20,
    level: 'SAFE',
    stage: 0,
    counterQuestion: null,
    voiceWarning: null,
} as const;

describe('CallProtectionService', () => {
    let sessions: {
        create: ReturnType<typeof vi.fn>;
        append: ReturnType<typeof vi.fn>;
        get: ReturnType<typeof vi.fn>;
        stop: ReturnType<typeof vi.fn>;
    };
    let ai: {
        analyze: ReturnType<typeof vi.fn>;
        synthesize: ReturnType<typeof vi.fn>;
    };
    let repository: {
        activeMembership: ReturnType<typeof vi.fn>;
        assignedGuardian: ReturnType<typeof vi.fn>;
        isAssignedActiveGuardian: ReturnType<typeof vi.fn>;
    };
    let alerts: {
        createForSession: ReturnType<typeof vi.fn>;
        listForGuardian: ReturnType<typeof vi.fn>;
    };
    let service: CallProtectionService;

    beforeEach(() => {
        sessions = {
            create: vi.fn().mockResolvedValue(undefined),
            append: vi.fn().mockResolvedValue({
                session,
                historyBeforeChunk: ['prior redacted segment'],
            }),
            get: vi.fn().mockResolvedValue(session),
            stop: vi.fn().mockResolvedValue(undefined),
        };
        ai = {
            analyze: vi.fn().mockResolvedValue(safeAnalysis),
            synthesize: vi.fn().mockResolvedValue(new Uint8Array([1, 2, 3])),
        };
        repository = {
            activeMembership: vi.fn().mockResolvedValue({
                id: actor.membershipId,
                role: 'PARENT',
            }),
            assignedGuardian: vi
                .fn()
                .mockResolvedValue({ id: 'guardian-membership' }),
            isAssignedActiveGuardian: vi.fn().mockResolvedValue(true),
        };
        alerts = {
            createForSession: vi.fn().mockResolvedValue({
                id: 'alert-id',
                familyId: actor.familyId,
                sourceUserId: actor.userId,
                sourceMembershipId: actor.membershipId,
                guardianMembershipId: 'guardian-membership',
                sessionId: session.id,
                riskScore: 92,
                stage: 4,
                createdAt: new Date(),
            }),
            listForGuardian: vi.fn(),
        };
        service = new CallProtectionService(
            sessions as unknown as CallSessionStore,
            ai as unknown as CallAiClient,
            repository as unknown as CallProtectionRepository,
            alerts as unknown as CallAlertOperations,
        );
    });

    it('allows an active Parent to start a session capped by token expiry', async () => {
        const tokenExpiresAtMs = Date.now() + 60_000;

        const started = await service.startSession(actor, tokenExpiresAtMs);

        expect(started.sessionId).toBeTruthy();
        expect(sessions.create).toHaveBeenCalledWith(
            expect.objectContaining({
                familyId: actor.familyId,
                parentUserId: actor.userId,
                parentMembershipId: actor.membershipId,
                nextSequence: 0,
                history: [],
                hardExpiresAtMs: expect.any(Number),
            }),
        );
        const createdSession = sessions.create.mock.calls[0][0] as CallSession;
        expect(createdSession.hardExpiresAtMs).toBeLessThanOrEqual(
            tokenExpiresAtMs,
        );
        expect(createdSession.hardExpiresAtMs - Date.now()).toBeLessThanOrEqual(
            900_000,
        );
    });

    it('redacts a chunk before storing or sending it to the analyzer', async () => {
        const priorHistory = Array.from({ length: 9 }, (_, i) => `prior-${i}`);
        sessions.append.mockResolvedValue({
            session,
            historyBeforeChunk: priorHistory,
        });

        await service.processChunk(actor, session.id, 1, 'OTP 123456');

        expect(sessions.append).toHaveBeenCalledWith(
            session.id,
            1,
            'OTP [REDACTED_CODE]',
        );
        expect(ai.analyze).toHaveBeenCalledWith({
            sessionId: session.id,
            transcriptChunk: 'OTP [REDACTED_CODE]',
            history: priorHistory.slice(-8),
        });
    });

    it('returns a counter-question for a 55–74 analysis', async () => {
        ai.analyze.mockResolvedValue({
            ...safeAnalysis,
            riskScore: 60,
            level: 'WARN',
            counterQuestion: 'Why is the code required?',
        });

        await expect(
            service.processChunk(actor, session.id, 1, 'Please send the code'),
        ).resolves.toMatchObject({
            status: 'analyzed',
            analysis: { riskScore: 60 },
            counterQuestion: 'Why is the code required?',
            audioStatus: 'not_requested',
        });
        expect(ai.synthesize).not.toHaveBeenCalled();
        expect(alerts.createForSession).not.toHaveBeenCalled();
    });

    it('requests TTS at 75+ and returns the synthesized audio', async () => {
        ai.analyze.mockResolvedValue({
            ...safeAnalysis,
            riskScore: 75,
            level: 'BLOCK',
            stage: 3,
            voiceWarning: 'Do not share the code.',
        });

        await expect(
            service.processChunk(actor, session.id, 1, 'Send the code'),
        ).resolves.toMatchObject({
            status: 'analyzed',
            audioStatus: 'available',
            audio: new Uint8Array([1, 2, 3]),
        });
        expect(ai.synthesize).toHaveBeenCalledWith('Do not share the code.');
    });

    it('keeps warning text when TTS is unavailable', async () => {
        ai.analyze.mockResolvedValue({
            ...safeAnalysis,
            riskScore: 80,
            level: 'BLOCK',
            voiceWarning: 'Do not share the code.',
        });
        ai.synthesize.mockRejectedValue(new CallAiUnavailableError());

        await expect(
            service.processChunk(actor, session.id, 1, 'Send the code'),
        ).resolves.toMatchObject({
            status: 'analyzed',
            analysis: { voiceWarning: 'Do not share the code.' },
            audio: null,
            audioStatus: 'unavailable',
        });
    });

    it('returns an explicit unavailable result without inventing a safe score', async () => {
        ai.analyze.mockRejectedValue(new CallAiUnavailableError());

        await expect(
            service.processChunk(actor, session.id, 1, 'Send the code'),
        ).resolves.toMatchObject({
            status: 'unavailable',
            analysis: null,
        });
    });

    it('requests one durable alert when an AI analysis reaches 90+', async () => {
        ai.analyze.mockResolvedValue({
            ...safeAnalysis,
            riskScore: 92,
            level: 'LOCKDOWN',
            stage: 4,
            voiceWarning: 'Stop the transfer.',
        });

        await expect(
            service.processChunk(actor, session.id, 1, 'Transfer now'),
        ).resolves.toMatchObject({
            status: 'analyzed',
            alertStatus: 'confirmed',
        });
        expect(alerts.createForSession).toHaveBeenCalledExactlyOnceWith({
            familyId: actor.familyId,
            sourceUserId: actor.userId,
            sourceMembershipId: actor.membershipId,
            sessionId: session.id,
            riskScore: 92,
            stage: 4,
        });
    });

    it('reports an unconfirmed SOS when durable persistence fails', async () => {
        ai.analyze.mockResolvedValue({
            ...safeAnalysis,
            riskScore: 90,
            level: 'LOCKDOWN',
            stage: 4,
            voiceWarning: null,
        });
        alerts.createForSession.mockRejectedValue(
            new CallAlertPersistenceError(),
        );

        await expect(
            service.processChunk(actor, session.id, 1, 'Transfer now'),
        ).resolves.toMatchObject({
            status: 'analyzed',
            alertStatus: 'unconfirmed',
        });
    });

    it('rejects inactive or non-Parent membership and oversized chunks', async () => {
        repository.activeMembership.mockResolvedValueOnce({
            id: actor.membershipId,
            role: 'GUARDIAN',
        });
        await expect(
            service.startSession(actor, Date.now() + 60_000),
        ).rejects.toBeInstanceOf(CallProtectionAccessError);

        await expect(
            service.processChunk(
                actor,
                session.id,
                1,
                'x'.repeat(2_001),
            ),
        ).rejects.toBeInstanceOf(CallProtectionInputError);
        expect(ai.analyze).not.toHaveBeenCalled();
    });
});
