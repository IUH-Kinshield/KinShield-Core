// Điều phối phiên nghe của Cha/Mẹ và phát mã Co-Sign từ kết quả AI đủ ngưỡng.
import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CallAiUnavailableError } from '@/modules/call-protection/application/errors/call-ai-unavailable.error.js';
import {
    CallAlertPersistenceError,
    CallProtectionAccessError,
    CallProtectionInputError,
} from '@/modules/call-protection/application/errors/call-protection.errors.js';
import {
    CallSessionNotFoundError,
} from '@/modules/call-protection/application/errors/call-session.errors.js';
import type {
    CallActor,
    CallSession,
} from '@/modules/call-protection/application/model/call-protection.types.js';
import {
    CALL_AI_CLIENT,
    type CallAiClient,
    type CallAnalysis,
} from '@/modules/call-protection/application/ports/call-ai-client.js';
import {
    CALL_ALERT_OPERATIONS,
    type CallAlertOperations,
} from '@/modules/call-protection/application/ports/call-alert-operations.js';
import {
    CALL_PROTECTION_REPOSITORY,
    type CallProtectionRepository,
} from '@/modules/call-protection/application/ports/call-protection.repository.js';
import {
    CALL_SESSION_STORE,
    type CallSessionStore,
} from '@/modules/call-protection/application/ports/call-session-store.js';
import { redactCallTranscript } from '@/modules/call-protection/application/services/call-transcript-redactor.js';
import {
    CO_SIGN_CALL_RISK_SCORE,
    CO_SIGN_RISK_RECORDER,
    type CoSignRiskRecorder,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';

const SESSION_TTL_MS = 900_000;
const MAX_TRANSCRIPT_CHUNK_LENGTH = 2_000;
const MAX_HISTORY_SEGMENTS = 8;

export type CallChunkResult =
    | {
          status: 'unavailable';
          analysis: null;
          audio: null;
          audioStatus: 'unavailable';
          alertStatus: 'not_requested';
      }
    | {
          status: 'analyzed';
          analysis: CallAnalysis;
          counterQuestion: string | null;
          audio: Uint8Array | null;
          audioStatus: 'not_requested' | 'available' | 'unavailable';
          alertStatus: 'not_requested' | 'confirmed' | 'unconfirmed';
          riskAssessmentId?: string;
      };

// Ràng buộc phiên nghe và tín hiệu rủi ro với membership Cha/Mẹ đã xác thực.
@Injectable()
export class CallProtectionService {
    private readonly logger = new Logger(CallProtectionService.name);

    constructor(
        @Inject(CALL_SESSION_STORE)
        private readonly sessions: CallSessionStore,
        @Inject(CALL_AI_CLIENT)
        private readonly ai: CallAiClient,
        @Inject(CALL_PROTECTION_REPOSITORY)
        private readonly repository: CallProtectionRepository,
        @Inject(CALL_ALERT_OPERATIONS)
        private readonly alerts: CallAlertOperations,
        @Inject(CO_SIGN_RISK_RECORDER)
        private readonly risks: CoSignRiskRecorder,
    ) {}

    async startSession(
        actor: CallActor,
        tokenExpiresAtMs: number,
    ): Promise<{ sessionId: string; nextSequence: number }> {
        await this.requireParent(actor);
        const now = Date.now();
        if (!Number.isFinite(tokenExpiresAtMs) || tokenExpiresAtMs <= now) {
            throw new CallProtectionAccessError();
        }

        const session: CallSession = {
            id: randomUUID(),
            familyId: actor.familyId,
            parentUserId: actor.userId,
            parentMembershipId: actor.membershipId,
            nextSequence: 0,
            history: [],
            hardExpiresAtMs: Math.min(now + SESSION_TTL_MS, tokenExpiresAtMs),
        };
        await this.sessions.create(session);
        return { sessionId: session.id, nextSequence: session.nextSequence };
    }

    // Xác thực phiên trước khi phân tích lời thoại đã che dữ liệu nhạy cảm.
    // SOS và mã Co-Sign dùng chung ngưỡng, nhưng lỗi lưu mã không làm mất cảnh báo cuộc gọi.
    async processChunk(
        actor: CallActor,
        sessionId: string,
        sequence: number,
        transcriptChunk: string,
    ): Promise<CallChunkResult> {
        if (
            typeof transcriptChunk !== 'string' ||
            transcriptChunk.length === 0 ||
            transcriptChunk.length > MAX_TRANSCRIPT_CHUNK_LENGTH
        ) {
            throw new CallProtectionInputError();
        }

        const session = await this.ownedSession(actor, sessionId);
        await this.requireParent(actor);
        const redactedChunk = redactCallTranscript(transcriptChunk);
        const appended = await this.sessions.append(
            session.id,
            sequence,
            redactedChunk,
        );

        let analysis: CallAnalysis;
        try {
            analysis = await this.ai.analyze({
                sessionId: session.id,
                transcriptChunk: redactedChunk,
                history: appended.historyBeforeChunk.slice(
                    -MAX_HISTORY_SEGMENTS,
                ),
            });
        } catch (error) {
            if (error instanceof CallAiUnavailableError) {
                return {
                    status: 'unavailable',
                    analysis: null,
                    audio: null,
                    audioStatus: 'unavailable',
                    alertStatus: 'not_requested',
                };
            }
            throw error;
        }

        let audio: Uint8Array | null = null;
        let audioStatus: CallChunkResult['audioStatus'] = 'not_requested';
        if (analysis.riskScore >= 75 && analysis.voiceWarning !== null) {
            try {
                audio = await this.ai.synthesize(analysis.voiceWarning);
                audioStatus = 'available';
            } catch (error) {
                if (!(error instanceof CallAiUnavailableError)) {
                    throw error;
                }
                audioStatus = 'unavailable';
            }
        }

        let alertStatus: CallChunkResult['alertStatus'] = 'not_requested';
        let riskAssessmentId: string | null = null;
        if (analysis.riskScore >= CO_SIGN_CALL_RISK_SCORE) {
            try {
                await this.alerts.createForSession({
                    familyId: session.familyId,
                    sourceUserId: session.parentUserId,
                    sourceMembershipId: session.parentMembershipId,
                    sessionId: session.id,
                    riskScore: analysis.riskScore,
                    stage: analysis.stage,
                });
                alertStatus = 'confirmed';
            } catch (error) {
                if (!(error instanceof CallAlertPersistenceError)) {
                    throw error;
                }
                this.logger.error('call_alert_persistence_failed');
                alertStatus = 'unconfirmed';
            }

            // Lấy gia đình và chủ tài khoản từ phiên Core đã xác thực, tuyệt đối không đưa lời thoại vào mã.
            riskAssessmentId = await this.risks.record({
                source: 'CALL',
                ownerUserId: session.parentUserId,
                familyId: session.familyId,
                sessionId: session.id,
                sessionExpiresAtMs: session.hardExpiresAtMs,
                score: analysis.riskScore,
            });
        }

        return {
            status: 'analyzed',
            analysis,
            counterQuestion:
                analysis.riskScore >= 55 && analysis.riskScore < 75
                    ? analysis.counterQuestion
                    : null,
            audio,
            audioStatus,
            alertStatus,
            ...(riskAssessmentId ? { riskAssessmentId } : {}),
        };
    }

    async stopSession(actor: CallActor, sessionId: string): Promise<void> {
        await this.ownedSession(actor, sessionId);
        await this.requireParent(actor);
        await this.sessions.stop(sessionId);
    }

    private async ownedSession(
        actor: CallActor,
        sessionId: string,
    ): Promise<CallSession> {
        const session = await this.sessions.get(sessionId);
        if (!session) {
            throw new CallSessionNotFoundError();
        }
        if (
            session.familyId !== actor.familyId ||
            session.parentUserId !== actor.userId ||
            session.parentMembershipId !== actor.membershipId ||
            session.hardExpiresAtMs <= Date.now()
        ) {
            throw new CallProtectionAccessError();
        }
        return session;
    }

    private async requireParent(actor: CallActor): Promise<void> {
        const membership = await this.repository.activeMembership(
            actor.familyId,
            actor.userId,
        );
        if (
            !membership ||
            membership.id !== actor.membershipId ||
            membership.role !== 'PARENT'
        ) {
            throw new CallProtectionAccessError();
        }
    }
}
