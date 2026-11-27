import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { isUUID } from 'class-validator';
import {
    DataSource,
    IsNull,
    QueryFailedError,
    type EntityManager,
} from 'typeorm';
import { CallAlertEntity } from '@/database/entities/call-protection/call-alert.entity.js';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import { isPostgresUnavailable } from '@/database/errors/is-postgres-unavailable.js';
import { lockFamilyRow } from '@/database/transactions/family-transaction.js';
import {
    CallAlertPersistenceError,
    CallProtectionAccessError,
    CallProtectionInputError,
} from '@/modules/call-protection/application/errors/call-protection.errors.js';
import type {
    CallActor,
    CallAlert,
    CallAlertPage,
    CreateCallAlertInput,
} from '@/modules/call-protection/application/model/call-protection.types.js';
import type { CallAlertRepository } from '@/modules/call-protection/application/ports/call-alert.repository.js';
import type {
    ActiveCallMembership,
    CallProtectionRepository,
} from '@/modules/call-protection/application/ports/call-protection.repository.js';

@Injectable()
export class TypeOrmCallProtectionRepository
    implements CallProtectionRepository, CallAlertRepository
{
    constructor(private readonly dataSource: DataSource) {}

    async activeMembership(
        familyId: string,
        userId: string,
    ): Promise<ActiveCallMembership | null> {
        const membership = await this.dataSource.manager.findOne(
            FamilyMembershipEntity,
            {
                where: { familyId, userId, revokedAt: IsNull() },
                select: { id: true, role: true },
            },
        );
        return membership
            ? { id: membership.id, role: membership.role }
            : null;
    }

    async assignedGuardian(familyId: string): Promise<{ id: string } | null> {
        const membership = await this.dataSource.manager.findOne(
            FamilyMembershipEntity,
            {
                where: {
                    familyId,
                    role: 'GUARDIAN',
                    revokedAt: IsNull(),
                },
                select: { id: true },
            },
        );
        return membership ? { id: membership.id } : null;
    }

    async withActiveAssignedGuardian(
        familyId: string,
        membershipId: string,
        deliver: () => void,
    ): Promise<boolean> {
        return this.dataSource.transaction('READ COMMITTED', async (manager) => {
            if (
                !(await lockFamilyRow(
                    manager,
                    familyId,
                    'pessimistic_read',
                ))
            ) {
                return false;
            }
            const guardian = await this.findAssignedGuardian(manager, familyId);
            if (guardian?.id !== membershipId) {
                return false;
            }
            deliver();
            return true;
        });
    }

    async createAlert(
        input: CreateCallAlertInput,
    ): Promise<{ alert: CallAlert; created: boolean }> {
        try {
            return await this.dataSource.transaction(
                'READ COMMITTED',
                async (manager) => {
                    if (
                        !(await lockFamilyRow(
                            manager,
                            input.familyId,
                            'pessimistic_write',
                        ))
                    ) {
                        throw new CallProtectionAccessError();
                    }
                    const parent = await manager.findOne(
                        FamilyMembershipEntity,
                        {
                            where: {
                                id: input.sourceMembershipId,
                                familyId: input.familyId,
                                userId: input.sourceUserId,
                                role: 'PARENT',
                                revokedAt: IsNull(),
                            },
                        },
                    );
                    if (!parent) {
                        throw new CallProtectionAccessError();
                    }

                    const existing = await manager.findOne(CallAlertEntity, {
                        where: {
                            familyId: input.familyId,
                            sessionId: input.sessionId,
                        },
                    });
                    if (existing) {
                        return { alert: existing, created: false };
                    }

                    const guardian = await this.findAssignedGuardian(
                        manager,
                        input.familyId,
                    );
                    if (!guardian) {
                        throw new CallAlertPersistenceError();
                    }

                    const [row] = await manager.query<CallAlertRow[]>(
                        `
                            INSERT INTO call_alerts (
                                id, family_id, source_user_id, source_membership_id,
                                guardian_membership_id, session_id, risk_score, stage, created_at
                            )
                            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, clock_timestamp())
                            ON CONFLICT (family_id, session_id) DO NOTHING
                            RETURNING
                                id, family_id AS "familyId", source_user_id AS "sourceUserId",
                                source_membership_id AS "sourceMembershipId",
                                guardian_membership_id AS "guardianMembershipId",
                                session_id AS "sessionId", risk_score AS "riskScore",
                                stage, created_at AS "createdAt"
                        `,
                        [
                            randomUUID(),
                            input.familyId,
                            input.sourceUserId,
                            input.sourceMembershipId,
                            guardian.id,
                            input.sessionId,
                            input.riskScore,
                            input.stage,
                        ],
                    );
                    if (row) {
                        return { alert: toCallAlert(row), created: true };
                    }

                    const duplicate = await manager.findOne(CallAlertEntity, {
                        where: {
                            familyId: input.familyId,
                            sessionId: input.sessionId,
                        },
                    });
                    if (!duplicate) {
                        throw new CallAlertPersistenceError();
                    }
                    return { alert: duplicate, created: false };
                },
            );
        } catch (error) {
            if (
                error instanceof QueryFailedError ||
                isPostgresUnavailable(error)
            ) {
                throw new CallAlertPersistenceError();
            }
            throw error;
        }
    }

    async listAlerts(
        actor: Pick<CallActor, 'familyId' | 'userId'>,
        limit: number,
        cursor?: string,
    ): Promise<CallAlertPage> {
        if (
            !Number.isSafeInteger(limit) ||
            limit < 1 ||
            limit > 50 ||
            (cursor !== undefined && !isUUID(cursor, '4'))
        ) {
            throw new CallProtectionInputError();
        }
        return this.dataSource.transaction('READ COMMITTED', async (manager) => {
            if (
                !(await lockFamilyRow(
                    manager,
                    actor.familyId,
                    'pessimistic_read',
                ))
            ) {
                throw new CallProtectionAccessError();
            }
            const guardian = await manager.findOne(FamilyMembershipEntity, {
                where: {
                    familyId: actor.familyId,
                    userId: actor.userId,
                    role: 'GUARDIAN',
                    revokedAt: IsNull(),
                },
                select: { id: true },
            });
            if (!guardian) {
                throw new CallProtectionAccessError();
            }

            let cursorCreatedAt: Date | null = null;
            if (cursor) {
                const [cursorRow] = await manager.query<{ createdAt: Date }[]>(
                    `
                        SELECT created_at AS "createdAt"
                        FROM call_alerts
                        WHERE id = $1 AND family_id = $2 AND guardian_membership_id = $3
                    `,
                    [cursor, actor.familyId, guardian.id],
                );
                if (!cursorRow) {
                    throw new CallProtectionInputError();
                }
                cursorCreatedAt = cursorRow.createdAt;
            }

            const rows = await manager.query<CallAlertRow[]>(
                `
                    SELECT
                        id, family_id AS "familyId", source_user_id AS "sourceUserId",
                        source_membership_id AS "sourceMembershipId",
                        guardian_membership_id AS "guardianMembershipId",
                        session_id AS "sessionId", risk_score AS "riskScore",
                        stage, created_at AS "createdAt"
                    FROM call_alerts
                    WHERE family_id = $1
                        AND guardian_membership_id = $2
                        AND ($3::timestamptz IS NULL OR (created_at, id) < ($3, $4::uuid))
                    ORDER BY created_at DESC, id DESC
                    LIMIT $5
                `,
                [
                    actor.familyId,
                    guardian.id,
                    cursorCreatedAt,
                    cursor ?? null,
                    limit + 1,
                ],
            );
            const hasMore = rows.length > limit;
            const items = rows.slice(0, limit).map(toCallAlert);
            return {
                items,
                nextCursor: hasMore ? (items.at(-1)?.id ?? null) : null,
            };
        });
    }

    private findAssignedGuardian(
        manager: EntityManager,
        familyId: string,
    ): Promise<FamilyMembershipEntity | null> {
        return manager.findOne(FamilyMembershipEntity, {
            where: {
                familyId,
                role: 'GUARDIAN',
                revokedAt: IsNull(),
            },
            select: { id: true },
        });
    }
}

type CallAlertRow = {
    id: string;
    familyId: string;
    sourceUserId: string;
    sourceMembershipId: string;
    guardianMembershipId: string;
    sessionId: string;
    riskScore: number;
    stage: number;
    createdAt: Date;
};

function toCallAlert(row: CallAlertRow): CallAlert {
    return {
        ...row,
        stage: row.stage as CallAlert['stage'],
    };
}
