// Điều phối Co-Sign và chuẩn hóa hợp đồng tạo trước khi ghi vào kho giao dịch.
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CoSignError } from '@/modules/co-sign/application/co-sign.error.js';
import {
    CO_SIGN_IDEMPOTENCY_KEY_PATTERN,
    isValidCoSignAmount,
    normalizeCoSignRiskScore,
} from '@/modules/co-sign/application/co-sign-rules.js';
import type {
    CoSignAction,
    CoSignActor,
    CoSignDetail,
    CoSignPage,
    CoSignPageQuery,
    SimulatedTransfer,
} from '@/modules/co-sign/application/co-sign.types.js';
import {
    CO_SIGN_RISK_SOURCE,
    type CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';
import {
    CO_SIGN_PENDING_CACHE,
    toCoSignUpdate,
    type CoSignPendingCache,
} from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import {
    CO_SIGN_REPOSITORY,
    type CoSignRepository,
    type OpenCoSignResult,
} from '@/modules/co-sign/application/ports/co-sign.repository.js';
import { CoSignPostCommitService } from '@/modules/co-sign/application/services/co-sign-post-commit.service.js';

// Fingerprint theo thứ tự cố định để so retry của cùng giao dịch, không phụ thuộc snapshot server.
function fingerprintTransfer(transfer: SimulatedTransfer): string {
    const {
        transactionId,
        amountVnd,
        recipientRef,
        recipientLabel,
        recipientKnown,
    } = transfer;
    return createHash('sha256')
        .update(
            JSON.stringify([
                transactionId,
                amountVnd,
                recipientRef,
                recipientLabel,
                recipientKnown,
            ]),
        )
        .digest('hex');
}

// Use case nhận danh tính người gọi đã xác thực và tách dữ liệu nhập khỏi bằng chứng nội bộ.
@Injectable()
export class CoSignService {
    constructor(
        @Inject(CO_SIGN_REPOSITORY) private readonly requests: CoSignRepository,
        @Inject(CO_SIGN_RISK_SOURCE) private readonly risks: CoSignRiskSource,
        @Inject(CO_SIGN_PENDING_CACHE)
        private readonly cache: CoSignPendingCache,
        private readonly postCommit: CoSignPostCommitService,
    ) {}

    // Chặn đầu vào không hợp lệ trước khi tạo fingerprint. Điểm đến từ cổng nội bộ.
    // Chỉ lượt tạo thật mới phát thông báo; retry cùng key có thể khôi phục marker pending bị mất.
    async create(
        actor: CoSignActor,
        idempotencyKey: string | undefined,
        transfer: SimulatedTransfer,
    ): Promise<OpenCoSignResult> {
        if (
            !idempotencyKey ||
            !CO_SIGN_IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
        )
            throw new CoSignError('CO_SIGN_INVALID_IDEMPOTENCY_KEY');
        if (!isValidCoSignAmount(transfer.amountVnd))
            throw new CoSignError('CO_SIGN_INVALID_AMOUNT');

        const riskScore = normalizeCoSignRiskScore(
            this.risks.scoreFor(actor.familyId, transfer.transactionId),
        );
        const result = await this.requests.create(actor, {
            idempotencyKey,
            fingerprint: fingerprintTransfer(transfer),
            transfer,
            riskScore,
        });
        const { request } = result;
        await this.cache.reconcile([request], request.serverNow);
        if (result.created) {
            await this.postCommit.publish([
                toCoSignUpdate(request, request.serverNow),
            ]);
        }
        return result;
    }

    // Đồng bộ Redis từ danh sách đã kiểm quyền, phục hồi marker pending và dọn marker của yêu cầu đã kết thúc.
    async list(
        actor: CoSignActor,
        query: CoSignPageQuery,
    ): Promise<CoSignPage> {
        const page = await this.requests.list(actor, query);
        await this.cache.reconcile(page.items, page.serverNow);
        return page;
    }

    // Dùng trạng thái PostgreSQL để sửa cache sau gián đoạn. Mất key không ảnh hưởng kết quả đọc.
    async get(actor: CoSignActor, requestId: string): Promise<CoSignDetail> {
        const request = await this.requests.get(actor, requestId);
        await this.cache.reconcile([request], request.serverNow);
        return request;
    }

    // Ghi trạng thái cùng audit rồi phát thông báo cho thay đổi thật, kể cả EXPIRED trả 409.
    async decide(
        actor: CoSignActor,
        requestId: string,
        action: CoSignAction,
    ): Promise<CoSignDetail> {
        const { request, changed, conflict } = await this.requests.decide(
            actor,
            requestId,
            action,
        );
        if (changed)
            await this.postCommit.publish([
                toCoSignUpdate(request, request.serverNow),
            ]);
        if (conflict) throw new CoSignError(conflict, request);
        return request;
    }
}
