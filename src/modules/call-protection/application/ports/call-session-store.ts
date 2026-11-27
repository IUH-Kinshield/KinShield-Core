import type {
    AppendedCallChunk,
    CallSession,
} from '@/modules/call-protection/application/model/call-protection.types.js';

export const CALL_SESSION_STORE = Symbol('CALL_SESSION_STORE');

export type CallSessionStore = {
    create(session: CallSession): Promise<void>;
    append(
        sessionId: string,
        sequence: number,
        chunk: string,
    ): Promise<AppendedCallChunk>;
    get(sessionId: string): Promise<CallSession | null>;
    stop(sessionId: string): Promise<void>;
};
