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
    type CoSignPendingCache,
} from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import {
    CO_SIGN_REPOSITORY,
    type CoSignRepository,
    type OpenCoSignResult,
} from '@/modules/co-sign/application/ports/co-sign.repository.js';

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
    ) {}

    // Chặn đầu vào không hợp lệ trước khi tạo fingerprint. Điểm đến từ cổng nội bộ.
    // Khôi phục marker Redis từ snapshot PostgreSQL, kể cả khi client retry cùng key.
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

    // Kho bảo đảm kiểm quyền lẫn deadline trong transaction ghi audit.
    decide(
        actor: CoSignActor,
        requestId: string,
        action: CoSignAction,
    ): Promise<CoSignDetail> {
        return this.requests.decide(actor, requestId, action);
    }
}
