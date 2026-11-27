import type { CallAlert } from '@/modules/call-protection/application/model/call-protection.types.js';

export const CALL_ALERT_PUBLISHER = Symbol('CALL_ALERT_PUBLISHER');

export type CallAlertPublisher = {
    publish(alert: CallAlert): Promise<void>;
};
