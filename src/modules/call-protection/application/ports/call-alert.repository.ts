import type {
    CallAlert,
    CallAlertPage,
    CreateCallAlertInput,
} from '@/modules/call-protection/application/model/call-protection.types.js';

export const CALL_ALERT_REPOSITORY = Symbol('CALL_ALERT_REPOSITORY');

export type CallAlertRepository = {
    createAlert(
        input: CreateCallAlertInput,
    ): Promise<{ alert: CallAlert; created: boolean }>;
    listAlerts(
        actor: { familyId: string; userId: string },
        limit: number,
        cursor?: string,
    ): Promise<CallAlertPage>;
};
