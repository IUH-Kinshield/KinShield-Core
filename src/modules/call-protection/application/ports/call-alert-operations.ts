import type {
    CallActor,
    CallAlert,
    CallAlertPage,
    CreateCallAlertInput,
} from '@/modules/call-protection/application/model/call-protection.types.js';

export const CALL_ALERT_OPERATIONS = Symbol('CALL_ALERT_OPERATIONS');

export type CallAlertOperations = {
    createForSession(input: CreateCallAlertInput): Promise<CallAlert>;
    listForGuardian(
        actor: Pick<CallActor, 'familyId' | 'userId'>,
        limit: number,
        cursor?: string,
    ): Promise<CallAlertPage>;
};
