import { Inject, Injectable, Logger } from '@nestjs/common';
import type {
    CallActor,
    CallAlert,
    CallAlertPage,
    CreateCallAlertInput,
} from '@/modules/call-protection/application/model/call-protection.types.js';
import {
    CALL_ALERT_PUBLISHER,
    type CallAlertPublisher,
} from '@/modules/call-protection/application/ports/call-alert-publisher.js';
import {
    CALL_ALERT_REPOSITORY,
    type CallAlertRepository,
} from '@/modules/call-protection/application/ports/call-alert.repository.js';
import {
    type CallAlertOperations,
} from '@/modules/call-protection/application/ports/call-alert-operations.js';

@Injectable()
export class CallAlertService implements CallAlertOperations {
    private readonly logger = new Logger(CallAlertService.name);

    constructor(
        @Inject(CALL_ALERT_REPOSITORY)
        private readonly repository: CallAlertRepository,
        @Inject(CALL_ALERT_PUBLISHER)
        private readonly publisher: CallAlertPublisher,
    ) {}

    async createForSession(input: CreateCallAlertInput): Promise<CallAlert> {
        const { alert, created } = await this.repository.createAlert(input);
        if (created) {
            try {
                await this.publisher.publish(alert);
            } catch {
                this.logger.error({
                    event: 'call_alert_publish_failed',
                    alertId: alert.id,
                    familyId: alert.familyId,
                    guardianMembershipId: alert.guardianMembershipId,
                    occurredAt: new Date().toISOString(),
                });
            }
        }
        return alert;
    }

    listForGuardian(
        actor: Pick<CallActor, 'familyId' | 'userId'>,
        limit: number,
        cursor?: string,
    ): Promise<CallAlertPage> {
        return this.repository.listAlerts(actor, limit, cursor);
    }
}
