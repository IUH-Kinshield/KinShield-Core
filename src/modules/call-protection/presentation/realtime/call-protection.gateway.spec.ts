import type { Namespace, Socket } from 'socket.io';
import type {
    AuthRealtimeAccess,
    AuthRealtimeIdentity,
} from '@/modules/auth/application/ports/auth-realtime-access.js';
import { CallSessionSequenceError } from '@/modules/call-protection/application/errors/call-session.errors.js';
import type { CallProtectionService } from '@/modules/call-protection/application/services/call-protection.service.js';
import type { CallProtectionRepository } from '@/modules/call-protection/application/ports/call-protection.repository.js';
import {
    CALL_ANALYSIS,
    CALL_ERROR,
    CALL_STARTED,
    CALL_STOPPED,
    CALL_UNAVAILABLE,
    type CallAnalysisEvent,
    type CallSocketErrorEvent,
} from './call-protection-events.js';
import { CallProtectionGateway } from './call-protection.gateway.js';

const familyId = 'c3eab3f3-6336-4dd1-b941-25e2e4f158d1';
const sessionId = '4db26e0b-9ba7-4a2d-b80b-c122942fa7ad';
const identity: AuthRealtimeIdentity = {
    userId: 'parent-id',
    sessionId: 'auth-session-id',
    authVersion: 1,
    expiresAtMs: Date.now() + 60_000,
};

describe('CallProtectionGateway', () => {
    let auth: { verifyRealtime: ReturnType<typeof vi.fn> };
    let memberships: {
        activeMembership: ReturnType<typeof vi.fn>;
        assignedGuardian: ReturnType<typeof vi.fn>;
        isAssignedActiveGuardian: ReturnType<typeof vi.fn>;
    };
    let service: {
        startSession: ReturnType<typeof vi.fn>;
        processChunk: ReturnType<typeof vi.fn>;
        stopSession: ReturnType<typeof vi.fn>;
    };
    let publisher: {
        publish: ReturnType<typeof vi.fn>;
        attach: ReturnType<typeof vi.fn>;
    };
    let gateway: CallProtectionGateway;

    beforeEach(() => {
        auth = {
            verifyRealtime: vi.fn().mockResolvedValue(identity),
        };
        memberships = {
            activeMembership: vi.fn().mockResolvedValue({
                id: 'parent-membership-id',
                role: 'PARENT',
            }),
            assignedGuardian: vi
                .fn()
                .mockResolvedValue({ id: 'guardian-membership-id' }),
            isAssignedActiveGuardian: vi.fn().mockResolvedValue(true),
        };
        service = {
            startSession: vi
                .fn()
                .mockResolvedValue({ sessionId, nextSequence: 0 }),
            processChunk: vi.fn().mockResolvedValue({
                status: 'analyzed',
                analysis: {
                    riskScore: 60,
                    level: 'WARN',
                    stage: 2,
                    counterQuestion: 'Why is this needed?',
                    voiceWarning: null,
                },
                counterQuestion: 'Why is this needed?',
                audio: null,
                audioStatus: 'not_requested',
                alertStatus: 'not_requested',
            }),
            stopSession: vi.fn().mockResolvedValue(undefined),
        };
        publisher = { publish: vi.fn(), attach: vi.fn() };
        gateway = new CallProtectionGateway(
            auth as unknown as AuthRealtimeAccess,
            memberships as unknown as CallProtectionRepository,
            service as unknown as CallProtectionService,
            publisher as never,
        );
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('rejects missing and invalid credentials at the namespace handshake', async () => {
        auth.verifyRealtime.mockResolvedValue(null);
        const missing = makeSocket('');
        expect((await authorize(gateway, missing))?.data.code).toBe(
            'UNAUTHORIZED',
        );

        const invalid = makeSocket('bad-token');
        expect((await authorize(gateway, invalid))?.data.code).toBe(
            'UNAUTHORIZED',
        );
        expect(auth.verifyRealtime).toHaveBeenCalledTimes(1);
    });

    it('rejects an invalid family selector and an expired identity', async () => {
        const invalidFamily = makeSocket('valid-token', 'not-a-uuid');
        expect((await authorize(gateway, invalidFamily))?.data.code).toBe(
            'FAMILY_FORBIDDEN',
        );
        expect(memberships.activeMembership).not.toHaveBeenCalled();

        auth.verifyRealtime.mockResolvedValue({
            ...identity,
            expiresAtMs: Date.now() - 1,
        });
        const expired = makeSocket();
        expect((await authorize(gateway, expired))?.data.code).toBe(
            'UNAUTHORIZED',
        );
    });

    it('rejects an inactive family membership', async () => {
        memberships.activeMembership.mockResolvedValue(null);
        const socket = makeSocket();

        expect((await authorize(gateway, socket))?.data.code).toBe(
            'FAMILY_FORBIDDEN',
        );
    });

    it('accepts a Parent, joins only its membership room, and starts a session', async () => {
        const socket = makeSocket();
        await connectSocket(gateway, socket);
        await start(gateway, socket, {});

        expect(socket.join).toHaveBeenCalledWith(
            `family:${familyId}:membership:parent-membership-id`,
        );
        expect(service.startSession).toHaveBeenCalledWith(
            {
                familyId,
                userId: identity.userId,
                membershipId: 'parent-membership-id',
            },
            identity.expiresAtMs,
        );
        expect(socket.emit).toHaveBeenCalledWith(CALL_STARTED, {
            sessionId,
            nextSequence: 0,
        });
        expect(publisher.attach).toHaveBeenCalledOnce();
    });

    it('rejects Guardian operations and invalid or client-scored chunk payloads', async () => {
        memberships.activeMembership.mockResolvedValue({
            id: 'guardian-membership-id',
            role: 'GUARDIAN',
        });
        const guardian = makeSocket();
        await connectSocket(gateway, guardian);
        expect(guardian.join).toHaveBeenCalledWith(
            `family:${familyId}:membership:guardian-membership-id`,
        );
        await start(gateway, guardian, {});
        expect(socketError(guardian)?.code).toBe('FORBIDDEN');
        expect(service.startSession).not.toHaveBeenCalled();

        memberships.activeMembership.mockResolvedValue({
            id: 'parent-membership-id',
            role: 'PARENT',
        });
        const parent = makeSocket();
        await connectSocket(gateway, parent);
        await chunk(gateway, parent, {
            sessionId,
            sequence: 0,
            transcriptChunk: 'transfer this',
            riskScore: 100,
        });
        expect(socketError(parent)?.code).toBe('BAD_REQUEST');
        await chunk(gateway, parent, {
            sessionId,
            sequence: 0,
            transcriptChunk: 'x'.repeat(2_001),
        });
        expect(socketError(parent)?.code).toBe('BAD_REQUEST');
        expect(service.processChunk).not.toHaveBeenCalled();
    });

    it('disconnects a Parent whose active membership is revoked before a chunk', async () => {
        const socket = makeSocket();
        await connectSocket(gateway, socket);
        memberships.activeMembership.mockResolvedValue(null);

        await chunk(gateway, socket, {
            sessionId,
            sequence: 0,
            transcriptChunk: 'transfer now',
        });

        expect(socket.disconnect).toHaveBeenCalledWith(true);
        expect(socketError(socket)?.code).toBe('FORBIDDEN');
        expect(service.processChunk).not.toHaveBeenCalled();
    });

    it('returns analysis and explicit unavailable results only to the monitoring socket', async () => {
        const socket = makeSocket();
        await connectSocket(gateway, socket);
        await chunk(gateway, socket, {
            sessionId,
            sequence: 0,
            transcriptChunk: 'Send the verification code',
        });

        const analysis = socket.emit.mock.calls.find(
            ([event]) => event === CALL_ANALYSIS,
        )?.[1] as CallAnalysisEvent | undefined;
        expect(analysis).toMatchObject({
            sessionId,
            riskScore: 60,
            counterQuestion: 'Why is this needed?',
            audioStatus: 'not_requested',
        });
        expect(service.processChunk).toHaveBeenCalledWith(
            expect.objectContaining({ familyId, userId: identity.userId }),
            sessionId,
            0,
            'Send the verification code',
        );

        service.processChunk.mockResolvedValue({
            status: 'unavailable',
            analysis: null,
            audio: null,
            audioStatus: 'unavailable',
            alertStatus: 'not_requested',
        });
        await chunk(gateway, socket, {
            sessionId,
            sequence: 1,
            transcriptChunk: 'Another segment',
        });
        expect(socket.emit).toHaveBeenCalledWith(CALL_UNAVAILABLE, {
            sessionId,
            reason: 'AI_UNAVAILABLE',
        });
    });

    it('maps sequencing errors and acknowledges session stop', async () => {
        const socket = makeSocket();
        await connectSocket(gateway, socket);
        service.processChunk.mockRejectedValue(new CallSessionSequenceError());
        await chunk(gateway, socket, {
            sessionId,
            sequence: 2,
            transcriptChunk: 'Out of order',
        });
        expect(socketError(socket)?.code).toBe('INVALID_SEQUENCE');

        await stop(gateway, socket, { sessionId });
        expect(service.stopSession).toHaveBeenCalled();
        expect(socket.emit).toHaveBeenCalledWith(CALL_STOPPED, { sessionId });
    });

    it('disconnects the socket when its access token expires', async () => {
        vi.useFakeTimers();
        auth.verifyRealtime.mockResolvedValue({
            ...identity,
            expiresAtMs: Date.now() + 100,
        });
        const socket = makeSocket();
        await connectSocket(gateway, socket);

        await vi.advanceTimersByTimeAsync(101);

        expect(socket.disconnect).toHaveBeenCalledOnce();
    });
});

type TestSocket = {
    id: string;
    handshake: Socket['handshake'];
    data: Record<string, unknown>;
    connected: boolean;
    join: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    emit: ReturnType<typeof vi.fn>;
};

function makeSocket(
    token = 'valid-token',
    selectedFamilyId = familyId,
): TestSocket {
    return {
        id: 'socket-id',
        handshake: {
            headers: {},
            auth: { token, familyId: selectedFamilyId },
        },
        data: {},
        connected: true,
        join: vi.fn().mockResolvedValue(undefined),
        disconnect: vi.fn(),
        emit: vi.fn(),
    } as unknown as TestSocket;
}

async function authorize(
    gateway: CallProtectionGateway,
    socket: TestSocket,
): Promise<(Error & { data?: { code: string } }) | undefined> {
    const namespace = { use: vi.fn() };
    gateway.afterInit(namespace as unknown as Namespace);
    const middleware = namespace.use.mock.calls[0][0] as (
        socket: Socket,
        next: (
            error?: Error & { data?: { code: string } },
        ) => void,
    ) => void;
    return new Promise((resolve) =>
        middleware(socket as unknown as Socket, resolve),
    );
}

async function connectSocket(
    gateway: CallProtectionGateway,
    socket: TestSocket,
): Promise<void> {
    const error = await authorize(gateway, socket);
    if (error) {
        throw error;
    }
    await gateway.handleConnection(socket as never);
}

async function start(
    gateway: CallProtectionGateway,
    socket: TestSocket,
    payload: unknown,
): Promise<void> {
    await gateway.start(socket as never, payload);
}

async function chunk(
    gateway: CallProtectionGateway,
    socket: TestSocket,
    payload: unknown,
): Promise<void> {
    await gateway.chunk(socket as never, payload);
}

async function stop(
    gateway: CallProtectionGateway,
    socket: TestSocket,
    payload: unknown,
): Promise<void> {
    await gateway.stop(socket as never, payload);
}

function socketError(socket: TestSocket): CallSocketErrorEvent | undefined {
    return socket.emit.mock.calls.find(([event]) => event === CALL_ERROR)?.[1];
}
