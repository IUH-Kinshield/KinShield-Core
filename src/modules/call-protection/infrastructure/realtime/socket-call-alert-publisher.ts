import { Inject, Injectable } from '@nestjs/common';
import type { Namespace } from 'socket.io';
import type { CallAlert } from '@/modules/call-protection/application/model/call-protection.types.js';
import {
    CALL_PROTECTION_REPOSITORY,
    type CallProtectionRepository,
} from '@/modules/call-protection/application/ports/call-protection.repository.js';
import type { CallAlertPublisher } from '@/modules/call-protection/application/ports/call-alert-publisher.js';
import {
    CALL_ALERT_CREATED,
    callMembershipRoom,
    type CallAlertCreatedEvent,
} from '@/modules/call-protection/presentation/realtime/call-protection-events.js';

@Injectable()
export class SocketCallAlertPublisher implements CallAlertPublisher {
    private namespace: Namespace | null = null;

    constructor(
        @Inject(CALL_PROTECTION_REPOSITORY)
        private readonly memberships: CallProtectionRepository,
    ) {}

    attach(namespace: Namespace): void {
        this.namespace = namespace;
    }

    async publish(alert: CallAlert): Promise<void> {
        const namespace = this.namespace;
        if (!namespace) {
            throw new Error('Call protection namespace is not initialized');
        }

        const event: CallAlertCreatedEvent = {
            alertId: alert.id,
            version: 1,
            occurredAt: alert.createdAt.toISOString(),
        };
        await this.memberships.withActiveAssignedGuardian(
            alert.familyId,
            alert.guardianMembershipId,
            () => {
                namespace
                    .to(
                        callMembershipRoom(
                            alert.familyId,
                            alert.guardianMembershipId,
                        ),
                    )
                    .emit(CALL_ALERT_CREATED, event);
            },
        );
    }
}
