// Kho PostgreSQL xác thực quyền theo membership và bảo toàn thứ tự khóa, snapshot, audit.
import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { CoSignAuditEventEntity } from '@/database/entities/co-sign/co-sign-audit-event.entity.js';
import { CoSignRequestEntity } from '@/database/entities/co-sign/co-sign-request.entity.js';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import {
    lockFamilyRow,
    readDatabaseNow,
} from '@/database/transactions/family-transaction.js';
import { CoSignError } from '@/modules/co-sign/application/co-sign.error.js';
import {
    CO_SIGN_DEADLINE_MS,
    evaluateCoSignReasons,
    resolveCoSignDecision,
} from '@/modules/co-sign/application/co-sign-rules.js';
import type {
    CoSignAction,
    CoSignActor,
    CoSignDetail,
    CoSignPage,
    CoSignPageQuery,
} from '@/modules/co-sign/application/co-sign.types.js';
import type {
    CoSignRepository,
    OpenCoSignRequest,
    OpenCoSignResult,
} from '@/modules/co-sign/application/ports/co-sign.repository.js';
import { finalizeCoSignRequest } from '@/modules/co-sign/infrastructure/persistence/co-sign-transitions.js';
import { toCoSignView } from '@/modules/co-sign/infrastructure/persistence/co-sign-view.js';

type DecisionTransactionResult = {
    request: CoSignDetail;
    conflict?: 'CO_SIGN_ALREADY_RESOLVED' | 'CO_SIGN_EXPIRED';
};

// Dùng assignment ID để một GUARDIAN được mời lại không nhận quyền trên các yêu cầu cũ.
function visibleRequests(member: FamilyMembershipEntity) {
    return member.role === 'PARENT'
        ? { familyId: member.familyId, createdBy: member.userId }
        : { familyId: member.familyId, guardianMembershipId: member.id };
}

// Mỗi lệnh ghi khóa family trước, rồi mới đến request nếu đã tồn tại.
@Injectable()
export class TypeOrmCoSignRepository implements CoSignRepository {
    constructor(private readonly database: DataSource) {}

    // Đối chiếu role và retry trước khi xét ngưỡng, nhằm giữ nguyên quyết định của giao dịch đã tạo.
    // Việc chụp ngưỡng và assignment dùng cùng khóa với đổi ngưỡng hoặc thu hồi GUARDIAN.
    // Ghi request và audit tạo cùng transaction; lỗi từ một thao tác làm cả hai rollback.
    create(
        actor: CoSignActor,
        input: OpenCoSignRequest,
    ): Promise<OpenCoSignResult> {
        return this.database.transaction('READ COMMITTED', async (manager) => {
            const family = await lockFamilyRow(manager, actor.familyId);
            if (!family) throw new CoSignError('CO_SIGN_NOT_FOUND');
            const member = await this.requireMember(manager, actor);
            if (member.role !== 'PARENT')
                throw new CoSignError('CO_SIGN_FORBIDDEN');

            const scope = visibleRequests(member);
            const previous = await manager
                .createQueryBuilder(CoSignRequestEntity, 'request')
                .addSelect('request.fingerprint')
                .where({ ...scope, idempotencyKey: input.idempotencyKey })
                .getOne();
            if (previous) {
                const serverNow = await readDatabaseNow(manager);
                const request = {
                    ...toCoSignView(previous, 'PARENT', serverNow),
                    serverNow,
                };
                if (previous.fingerprint !== input.fingerprint) {
                    throw new CoSignError(
                        'CO_SIGN_IDEMPOTENCY_CONFLICT',
                        request,
                    );
                }
                return { created: false, request };
            }

            // Một transaction ID đã dùng có kết quả riêng, kể cả khi client gửi key mới.
            const duplicate = await manager.findOneBy(CoSignRequestEntity, {
                ...scope,
                transactionId: input.transfer.transactionId,
            });
            if (duplicate) {
                const serverNow = await readDatabaseNow(manager);
                throw new CoSignError('CO_SIGN_TRANSACTION_ALREADY_REQUESTED', {
                    ...toCoSignView(duplicate, 'PARENT', serverNow),
                    serverNow,
                });
            }

            const reasons = evaluateCoSignReasons(
                input.transfer.amountVnd,
                family.thresholdVnd,
                input.riskScore,
            );
            const guardian = reasons.length
                ? await manager.findOneBy(FamilyMembershipEntity, {
                      familyId: family.id,
                      role: 'GUARDIAN',
                      revokedAt: IsNull(),
                  })
                : null;
            // Giao dịch cần giữ nhưng chưa có người xác minh sẽ không có kết quả được phép đi tiếp.
            if (reasons.length && !guardian)
                throw new CoSignError('GUARDIAN_REQUIRED');

            const now = await readDatabaseNow(manager);
            const request = manager.create(CoSignRequestEntity, {
                ...input.transfer,
                id: randomUUID(),
                familyId: family.id,
                createdBy: actor.userId,
                guardianMembershipId: guardian?.id ?? null,
                idempotencyKey: input.idempotencyKey,
                fingerprint: input.fingerprint,
                thresholdVnd: family.thresholdVnd,
                riskScore: input.riskScore,
                reasonCodes: reasons,
                status: guardian ? 'PENDING_REVIEW' : 'NOT_REQUIRED',
                createdAt: now,
                expiresAt: guardian
                    ? new Date(now.getTime() + CO_SIGN_DEADLINE_MS)
                    : null,
                decidedAt: null,
                decidedBy: null,
                version: 1,
            });
            await manager.insert(CoSignRequestEntity, request);
            await manager.insert(CoSignAuditEventEntity, {
                requestId: request.id,
                requestVersion: request.version,
                eventType: 'CREATED',
                previousStatus: null,
                status: request.status,
                actorUserId: actor.userId,
                occurredAt: now,
            });
            return {
                created: true,
                request: {
                    ...toCoSignView(request, member.role, now),
                    serverNow: now,
                },
            };
        });
    }

    // Quyền, cursor và danh sách đọc dưới cùng khóa family. Chỉ cho cursor thuộc dữ liệu được thấy.
    // Sắp xếp theo thời điểm và ID để trang sau ổn định cả khi nhiều giao dịch cùng mili giây.
    list(
        actor: CoSignActor,
        { limit, cursor }: CoSignPageQuery,
    ): Promise<CoSignPage> {
        return this.database.transaction('READ COMMITTED', async (manager) => {
            const member = await this.requireReader(manager, actor);
            const scope = visibleRequests(member);
            const query = manager
                .createQueryBuilder(CoSignRequestEntity, 'request')
                .where(scope)
                .orderBy('request.createdAt', 'DESC')
                .addOrderBy('request.id', 'DESC')
                .limit(limit + 1);
            if (cursor) {
                const anchor = await manager.findOneBy(CoSignRequestEntity, {
                    ...scope,
                    id: cursor,
                });
                if (!anchor) throw new CoSignError('CO_SIGN_INVALID_CURSOR');
                query.andWhere(
                    '(request.createdAt, request.id) < (:createdAt, :cursor)',
                    {
                        createdAt: anchor.createdAt,
                        cursor: anchor.id,
                    },
                );
            }
            const rows = await query.getMany();
            const serverNow = await readDatabaseNow(manager);
            return {
                items: rows
                    .slice(0, limit)
                    .map((row) => toCoSignView(row, member.role, serverNow)),
                nextCursor: rows.length > limit ? rows[limit - 1].id : null,
                serverNow,
            };
        });
    }

    // Chờ kết quả đang ghi trong family rồi mới đọc quyền, request và giờ DB.
    get(actor: CoSignActor, requestId: string): Promise<CoSignDetail> {
        return this.database.transaction('READ COMMITTED', async (manager) => {
            const member = await this.requireReader(manager, actor);
            const record = await manager.findOneBy(CoSignRequestEntity, {
                ...visibleRequests(member),
                id: requestId,
            });
            if (!record) throw new CoSignError('CO_SIGN_NOT_FOUND');
            const serverNow = await readDatabaseNow(manager);
            return {
                ...toCoSignView(record, member.role, serverNow),
                serverNow,
            };
        });
    }

    // Khi quyết định, xác nhận membership hiện tại sau khóa family và khóa đúng request thấy được.
    // Giờ quyết định lấy sau cả hai khóa. Hết hạn được ghi cùng audit rồi mới trả lỗi HTTP,
    // để transaction không rollback trạng thái EXPIRED vì cố ý trả 409.
    async decide(
        actor: CoSignActor,
        requestId: string,
        action: CoSignAction,
    ): Promise<CoSignDetail> {
        const result =
            await this.database.transaction<DecisionTransactionResult>(
                'READ COMMITTED',
                async (manager) => {
                    if (!(await lockFamilyRow(manager, actor.familyId)))
                        throw new CoSignError('CO_SIGN_NOT_FOUND');
                    const member = await this.requireMember(manager, actor);
                    const record = await manager.findOne(CoSignRequestEntity, {
                        where: { ...visibleRequests(member), id: requestId },
                        lock: { mode: 'pessimistic_write' },
                    });
                    if (!record) throw new CoSignError('CO_SIGN_NOT_FOUND');

                    // PARENT chỉ được hủy; người xác minh chỉ cho qua hoặc chặn đúng assignment.
                    if ((member.role === 'PARENT') !== (action === 'CANCEL'))
                        throw new CoSignError('CO_SIGN_FORBIDDEN');
                    const serverNow = await readDatabaseNow(manager);
                    const decision = resolveCoSignDecision(
                        record.status,
                        record.expiresAt,
                        serverNow,
                        action,
                    );

                    if (decision.kind === 'transition')
                        await finalizeCoSignRequest(
                            manager,
                            record,
                            decision.status,
                            serverNow,
                            actor.userId,
                        );

                    const request = {
                        ...toCoSignView(record, member.role, serverNow),
                        serverNow,
                    };
                    if (request.status === 'EXPIRED')
                        return { request, conflict: 'CO_SIGN_EXPIRED' };
                    if (decision.kind === 'already-resolved')
                        return {
                            request,
                            conflict: 'CO_SIGN_ALREADY_RESOLVED',
                        };
                    return { request };
                },
            );

        if (result.conflict)
            throw new CoSignError(result.conflict, result.request);
        return result.request;
    }

    // Khóa chia sẻ cho phép nhiều GET cùng lúc và chờ transaction ghi hoàn tất.
    // Chỉ sau khi lấy khóa mới đọc membership, trạng thái và giờ DB, tránh báo hết hạn khi duyệt đúng hạn đang chờ commit.
    private async requireReader(
        manager: EntityManager,
        actor: CoSignActor,
    ): Promise<FamilyMembershipEntity> {
        if (!(await lockFamilyRow(manager, actor.familyId, 'pessimistic_read')))
            throw new CoSignError('CO_SIGN_NOT_FOUND');
        return this.requireMember(manager, actor);
    }

    // Dùng lỗi giống nhau cho người ngoài và family không tồn tại, không đọc hay trả snapshot.
    private async requireMember(
        manager: EntityManager,
        actor: CoSignActor,
    ): Promise<FamilyMembershipEntity> {
        const member = await manager.findOneBy(FamilyMembershipEntity, {
            familyId: actor.familyId,
            userId: actor.userId,
            revokedAt: IsNull(),
        });
        if (!member) throw new CoSignError('CO_SIGN_NOT_FOUND');
        return member;
    }
}
