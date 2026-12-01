// Hợp đồng socket phiên nghe của Cha/Mẹ và cảnh báo SOS riêng gửi Người bảo vệ.
import { isUUID } from 'class-validator';
import type { CallAnalysis } from '@/modules/call-protection/application/ports/call-ai-client.js';

export const CALL_MONITOR_NAMESPACE = '/call-monitor';
export const CALL_START = 'call.start';
export const CALL_CHUNK = 'call.chunk';
export const CALL_STOP = 'call.stop';
export const CALL_STARTED = 'call.started';
export const CALL_ANALYSIS = 'call.analysis';
export const CALL_UNAVAILABLE = 'call.unavailable';
export const CALL_STOPPED = 'call.stopped';
export const CALL_ERROR = 'call.error';
export const CALL_ALERT_CREATED = 'call_alert.created';

export function callMembershipRoom(
    familyId: string,
    membershipId: string,
): string {
    return `family:${familyId}:membership:${membershipId}`;
}

export type CallChunkPayload = {
    sessionId: string;
    sequence: number;
    transcriptChunk: string;
};

export type CallStopPayload = {
    sessionId: string;
};

export type CallAnalysisEvent = Pick<
    CallAnalysis,
    'riskScore' | 'level' | 'stage' | 'voiceWarning'
> & {
    sessionId: string;
    counterQuestion: string | null;
    audio: Uint8Array | null;
    audioStatus: 'not_requested' | 'available' | 'unavailable';
    alertStatus: 'not_requested' | 'confirmed' | 'unconfirmed';
    riskAssessmentId?: string;
};

export type CallAlertCreatedEvent = {
    alertId: string;
    version: 1;
    occurredAt: string;
};

export type CallSocketErrorCode =
    | 'BAD_REQUEST'
    | 'FORBIDDEN'
    | 'INVALID_SEQUENCE'
    | 'RATE_LIMITED'
    | 'SESSION_UNAVAILABLE'
    | 'INTERNAL_ERROR';

export type CallSocketErrorEvent = {
    code: CallSocketErrorCode;
    sessionId?: string;
};

export function isEmptyCallStartPayload(value: unknown): boolean {
    return (
        typeof value === 'object' &&
        value !== null &&
        !Array.isArray(value) &&
        Object.keys(value).length === 0
    );
}

export function isCallChunkPayload(value: unknown): value is CallChunkPayload {
    if (!isRecord(value) || Object.keys(value).length !== 3) {
        return false;
    }

    return (
        typeof value.sessionId === 'string' &&
        isUUID(value.sessionId, '4') &&
        typeof value.sequence === 'number' &&
        Number.isSafeInteger(value.sequence) &&
        value.sequence >= 0 &&
        typeof value.transcriptChunk === 'string' &&
        value.transcriptChunk.length > 0 &&
        value.transcriptChunk.length <= 2_000
    );
}

export function isCallStopPayload(value: unknown): value is CallStopPayload {
    return (
        isRecord(value) &&
        Object.keys(value).length === 1 &&
        typeof value.sessionId === 'string' &&
        isUUID(value.sessionId, '4')
    );
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
