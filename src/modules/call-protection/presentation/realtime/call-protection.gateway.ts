// Xác thực websocket cuộc gọi và trả mã Co-Sign riêng qua socket Cha/Mẹ.
import { Inject, Logger } from '@nestjs/common';
import {
    ConnectedSocket,
    MessageBody,
    SubscribeMessage,
    WebSocketGateway,
    type OnGatewayConnection,
    type OnGatewayDisconnect,
    type OnGatewayInit,
} from '@nestjs/websockets';
import { isUUID } from 'class-validator';
import type { Namespace, Socket } from 'socket.io';
import {
    AUTH_REALTIME_ACCESS,
    type AuthRealtimeAccess,
    type AuthRealtimeIdentity,
} from '@/modules/auth/application/ports/auth-realtime-access.js';
import { readRealtimeHandshakeToken } from '@/modules/auth/presentation/realtime/handshake-token.js';
import {
    CallProtectionAccessError,
    CallProtectionInputError,
} from '@/modules/call-protection/application/errors/call-protection.errors.js';
import {
    CallSessionExpiredError,
    CallSessionNotFoundError,
    CallSessionRateLimitError,
    CallSessionSequenceError,
} from '@/modules/call-protection/application/errors/call-session.errors.js';
import type { CallActor } from '@/modules/call-protection/application/model/call-protection.types.js';
import {
    CALL_ALERT_PUBLISHER,
    type CallAlertPublisher,
} from '@/modules/call-protection/application/ports/call-alert-publisher.js';
import {
    CALL_PROTECTION_REPOSITORY,
    type CallProtectionRepository,
} from '@/modules/call-protection/application/ports/call-protection.repository.js';
import { CallProtectionService } from '@/modules/call-protection/application/services/call-protection.service.js';
import {
    CALL_ANALYSIS,
    CALL_ALERT_CREATED,
    CALL_CHUNK,
    CALL_ERROR,
    CALL_MONITOR_NAMESPACE,
    CALL_START,
    CALL_STARTED,
    CALL_STOP,
    CALL_STOPPED,
    CALL_UNAVAILABLE,
    callMembershipRoom,
    isCallChunkPayload,
    isCallStopPayload,
    isEmptyCallStartPayload,
    type CallAnalysisEvent,
    type CallAlertCreatedEvent,
    type CallSocketErrorCode,
} from '@/modules/call-protection/presentation/realtime/call-protection-events.js';

type NoEvents = Record<never, never>;
type MembershipRole = 'PARENT' | 'GUARDIAN';
type CallSocketData = AuthRealtimeIdentity & {
    familyId: string;
    membershipId: string;
    role: MembershipRole;
};
type IncomingEvents = {
    [CALL_START]: (payload: unknown) => void;
    [CALL_CHUNK]: (payload: unknown) => void;
    [CALL_STOP]: (payload: unknown) => void;
};
type OutgoingEvents = {
    [CALL_STARTED]: (payload: {
        sessionId: string;
        nextSequence: number;
    }) => void;
    [CALL_ANALYSIS]: (payload: CallAnalysisEvent) => void;
    [CALL_ALERT_CREATED]: (payload: CallAlertCreatedEvent) => void;
    [CALL_UNAVAILABLE]: (payload: {
        sessionId: string;
        reason: 'AI_UNAVAILABLE';
    }) => void;
    [CALL_STOPPED]: (payload: { sessionId: string }) => void;
    [CALL_ERROR]: (payload: {
        code: CallSocketErrorCode;
        sessionId?: string;
    }) => void;
};
type CallSocket = Socket<IncomingEvents, OutgoingEvents, NoEvents, CallSocketData>;
type CallNamespace = Namespace<
    IncomingEvents,
    OutgoingEvents,
    NoEvents,
    CallSocketData
>;
type NamespaceAttachablePublisher = CallAlertPublisher & {
    attach(namespace: Namespace): void;
};
type ConnectErrorCode =
    'UNAUTHORIZED' | 'FAMILY_FORBIDDEN' | 'REALTIME_UNAVAILABLE';

function connectError(
    code: ConnectErrorCode,
): Error & { data: { code: ConnectErrorCode } } {
    return Object.assign(new Error(code), { data: { code } });
}

@WebSocketGateway({ namespace: CALL_MONITOR_NAMESPACE })
export class CallProtectionGateway
    implements
        OnGatewayInit<CallNamespace>,
        OnGatewayConnection<CallSocket>,
        OnGatewayDisconnect<CallSocket>
{
    private readonly logger = new Logger(CallProtectionGateway.name);
    private readonly expiryTimers = new Map<string, NodeJS.Timeout>();

    constructor(
        @Inject(AUTH_REALTIME_ACCESS) private readonly auth: AuthRealtimeAccess,
        @Inject(CALL_PROTECTION_REPOSITORY)
        private readonly memberships: CallProtectionRepository,
        private readonly service: CallProtectionService,
        @Inject(CALL_ALERT_PUBLISHER)
        private readonly alertPublisher: NamespaceAttachablePublisher,
    ) {}

    afterInit(namespace: CallNamespace): void {
        this.alertPublisher.attach(namespace);
        namespace.use((socket, next) => {
            void this.authorize(socket).then(
                (error) => next(error),
                () => {
                    this.logger.warn('call_monitor_authorization_failed');
                    next(connectError('REALTIME_UNAVAILABLE'));
                },
            );
        });
    }

    async handleConnection(socket: CallSocket): Promise<void> {
        const { familyId, membershipId, userId, expiresAtMs, role } =
            socket.data;
        if (expiresAtMs <= Date.now()) {
            socket.disconnect(true);
            return;
        }

        const timer = setTimeout(
            () => socket.disconnect(true),
            Math.max(0, expiresAtMs - Date.now()),
        );
        this.expiryTimers.set(socket.id, timer.unref());

        try {
            await socket.join(callMembershipRoom(familyId, membershipId));
            const membership = await this.memberships.activeMembership(
                familyId,
                userId,
            );
            if (
                membership?.id !== membershipId ||
                membership.role !== role ||
                expiresAtMs <= Date.now()
            ) {
                socket.disconnect(true);
            }
        } catch {
            this.logger.warn('call_monitor_subscription_failed');
            socket.disconnect(true);
        }
    }

    handleDisconnect(socket: CallSocket): void {
        clearTimeout(this.expiryTimers.get(socket.id));
        this.expiryTimers.delete(socket.id);
    }

    @SubscribeMessage(CALL_START)
    async start(
        @ConnectedSocket() socket: CallSocket,
        @MessageBody() payload: unknown,
    ): Promise<void> {
        try {
            await this.requireCurrentParent(socket);
            if (!isEmptyCallStartPayload(payload)) {
                throw new CallProtectionInputError();
            }
            const started = await this.service.startSession(
                this.actor(socket),
                socket.data.expiresAtMs,
            );
            socket.emit(CALL_STARTED, started);
        } catch (error) {
            this.emitOperationError(socket, error);
        }
    }

    // Trả phân tích qua socket của Cha/Mẹ và kiểm lại quyền trước khi trao mã giao dịch.
    @SubscribeMessage(CALL_CHUNK)
    async chunk(
        @ConnectedSocket() socket: CallSocket,
        @MessageBody() payload: unknown,
    ): Promise<void> {
        let sessionId: string | undefined;
        try {
            await this.requireCurrentParent(socket);
            if (!isCallChunkPayload(payload)) {
                throw new CallProtectionInputError();
            }
            sessionId = payload.sessionId;
            const result = await this.service.processChunk(
                this.actor(socket),
                payload.sessionId,
                payload.sequence,
                payload.transcriptChunk,
            );
            if (result.status === 'unavailable') {
                socket.emit(CALL_UNAVAILABLE, {
                    sessionId,
                    reason: 'AI_UNAVAILABLE',
                });
                return;
            }

            // Xử lý AI có thể kéo dài đủ để quyền hoặc token bị thu hồi trong lúc chờ.
            if (result.riskAssessmentId)
                await this.requireCurrentParent(socket);
            socket.emit(CALL_ANALYSIS, {
                sessionId,
                riskScore: result.analysis.riskScore,
                level: result.analysis.level,
                stage: result.analysis.stage,
                counterQuestion: result.counterQuestion,
                voiceWarning: result.analysis.voiceWarning,
                audio: result.audio,
                audioStatus: result.audioStatus,
                alertStatus: result.alertStatus,
                ...(result.riskAssessmentId
                    ? { riskAssessmentId: result.riskAssessmentId }
                    : {}),
            });
        } catch (error) {
            this.emitOperationError(socket, error, sessionId);
        }
    }

    @SubscribeMessage(CALL_STOP)
    async stop(
        @ConnectedSocket() socket: CallSocket,
        @MessageBody() payload: unknown,
    ): Promise<void> {
        let sessionId: string | undefined;
        try {
            await this.requireCurrentParent(socket);
            if (!isCallStopPayload(payload)) {
                throw new CallProtectionInputError();
            }
            sessionId = payload.sessionId;
            await this.service.stopSession(this.actor(socket), sessionId);
            socket.emit(CALL_STOPPED, { sessionId });
        } catch (error) {
            this.emitOperationError(socket, error, sessionId);
        }
    }

    private async authorize(socket: CallSocket): Promise<Error | undefined> {
        const token = readRealtimeHandshakeToken(socket.handshake);
        const identity = token && (await this.auth.verifyRealtime(token));
        if (!identity) {
            return connectError('UNAUTHORIZED');
        }

        const familyId: unknown = socket.handshake.auth.familyId;
        if (typeof familyId !== 'string' || !isUUID(familyId, '4')) {
            return connectError('FAMILY_FORBIDDEN');
        }
        const normalizedFamilyId = familyId.toLowerCase();
        const membership = await this.memberships.activeMembership(
            normalizedFamilyId,
            identity.userId,
        );
        if (!membership) {
            return connectError('FAMILY_FORBIDDEN');
        }
        if (identity.expiresAtMs <= Date.now()) {
            return connectError('UNAUTHORIZED');
        }

        socket.data = {
            ...identity,
            familyId: normalizedFamilyId,
            membershipId: membership.id,
            role: membership.role,
        };
    }

    private async requireCurrentParent(socket: CallSocket): Promise<void> {
        const { familyId, userId, membershipId, role, expiresAtMs } =
            socket.data;
        if (expiresAtMs <= Date.now()) {
            socket.disconnect(true);
            throw new CallProtectionAccessError();
        }
        const membership = await this.memberships.activeMembership(
            familyId,
            userId,
        );
        if (
            !membership ||
            membership.id !== membershipId ||
            membership.role !== role ||
            membership.role !== 'PARENT'
        ) {
            socket.disconnect(true);
            throw new CallProtectionAccessError();
        }
    }

    private actor(socket: CallSocket): CallActor {
        const { familyId, userId, membershipId } = socket.data;
        return { familyId, userId, membershipId };
    }

    private emitOperationError(
        socket: CallSocket,
        error: unknown,
        sessionId?: string,
    ): void {
        let code: CallSocketErrorCode;
        if (error instanceof CallProtectionInputError) {
            code = 'BAD_REQUEST';
        } else if (error instanceof CallProtectionAccessError) {
            code = 'FORBIDDEN';
        } else if (error instanceof CallSessionSequenceError) {
            code = 'INVALID_SEQUENCE';
        } else if (error instanceof CallSessionRateLimitError) {
            code = 'RATE_LIMITED';
        } else if (
            error instanceof CallSessionNotFoundError ||
            error instanceof CallSessionExpiredError
        ) {
            code = 'SESSION_UNAVAILABLE';
        } else {
            this.logger.error('call_monitor_operation_failed');
            code = 'INTERNAL_ERROR';
        }
        socket.emit(CALL_ERROR, { code, ...(sessionId ? { sessionId } : {}) });
    }
}
