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
    ) {}

    // Chặn đầu vào không hợp lệ trước khi tạo fingerprint. Điểm cố định theo ID đến từ cổng nội bộ.
    create(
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
        return this.requests.create(actor, {
            idempotencyKey,
            fingerprint: fingerprintTransfer(transfer),
            transfer,
            riskScore,
        });
    }

    // Kho giới hạn trang và phạm vi đọc theo vai trò hiện tại trong DB.
    list(actor: CoSignActor, query: CoSignPageQuery): Promise<CoSignPage> {
        return this.requests.list(actor, query);
    }

    // Chỉ trả snapshot theo quyền hiện tại của người gọi.
    get(actor: CoSignActor, requestId: string): Promise<CoSignDetail> {
        return this.requests.get(actor, requestId);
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
