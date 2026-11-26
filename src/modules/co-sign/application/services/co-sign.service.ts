// Điều phối Co-Sign và chuẩn hóa hợp đồng tạo trước khi ghi vào kho giao dịch.
import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CoSignError } from '@/modules/co-sign/application/errors/co-sign.error.js';
import { readCoSignRisk } from '@/modules/co-sign/application/risk/co-sign-risk.js';
import {
    CO_SIGN_IDEMPOTENCY_KEY_PATTERN,
    isValidCoSignAmount,
} from '@/modules/co-sign/application/model/co-sign-rules.js';
import type {
    CoSignAction,
    CoSignActor,
    CoSignDecisionActor,
    CoSignDetail,
    CoSignPage,
    CoSignPageQuery,
    CreateCoSignInput,
    SimulatedTransfer,
} from '@/modules/co-sign/application/model/co-sign.types.js';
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

// So cả tham chiếu người dùng đã gửi, nhưng giữ fingerprint cũ khi giao dịch không có tham chiếu.
function fingerprintTransfer(
    transfer: SimulatedTransfer,
    riskAssessmentId: string | undefined,
): string {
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
                ...(riskAssessmentId === undefined ? [] : [riskAssessmentId]),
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

    // Chặn đầu vào không hợp lệ rồi tách tham chiếu ra khỏi dữ liệu giao dịch.
    // Kho xác nhận quyền và lượt tạo mới trước khi gọi nguồn đánh giá theo ngữ cảnh.
    // Chỉ lượt tạo thật mới phát thông báo. Retry vẫn có thể khôi phục marker pending bị mất.
    async create(
        actor: CoSignActor,
        idempotencyKey: string | undefined,
        { riskAssessmentId, ...transfer }: CreateCoSignInput,
    ): Promise<OpenCoSignResult> {
        if (
            !idempotencyKey ||
            !CO_SIGN_IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
        )
            throw new CoSignError('CO_SIGN_INVALID_IDEMPOTENCY_KEY');
        if (!isValidCoSignAmount(transfer.amountVnd))
            throw new CoSignError('CO_SIGN_INVALID_AMOUNT');

        // Tham chiếu chỉ chọn kết quả nội bộ. JWT và giao dịch hiện tại quyết định phạm vi.
        const readRisk = riskAssessmentId
            ? () =>
                  readCoSignRisk(this.risks, {
                      assessmentId: riskAssessmentId,
                      ownerUserId: actor.userId,
                      familyId: actor.familyId.toLowerCase(),
                      transactionId: transfer.transactionId,
                      recipientRef: transfer.recipientRef,
                  })
            : undefined;
        const result = await this.requests.create(actor, {
            idempotencyKey,
            fingerprint: fingerprintTransfer(transfer, riskAssessmentId),
            transfer,
            readRisk,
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

    // Truyền danh tính phiên để kho kiểm tra trước khi ghi trạng thái và audit.
    // Chỉ phát thông báo cho thay đổi đã commit, kể cả EXPIRED trả 409.
    async decide(
        actor: CoSignDecisionActor,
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
