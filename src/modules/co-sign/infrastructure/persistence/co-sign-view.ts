// Chọn dữ liệu hiển thị theo role trước khi chuyển kết quả vào lớp HTTP.
import type { CoSignRequestEntity } from '@/database/entities/co-sign/co-sign-request.entity.js';
import { effectiveCoSignStatus } from '@/modules/co-sign/application/model/co-sign-rules.js';
import type { CoSignView } from '@/modules/co-sign/application/model/co-sign.types.js';
import type { FamilyRole } from '@/modules/family/application/model/family.types.js';

// Dữ liệu chung đủ để GUARDIAN quyết định; chỉ PARENT thấy thông tin riêng của giao dịch.
// Đọc quá hạn phản ánh deadline ngay cả khi chưa có HTTP nào ghi EXPIRED.
export function toCoSignView(
    request: CoSignRequestEntity,
    role: FamilyRole,
    now: Date,
): CoSignView {
    const status = effectiveCoSignStatus(
        request.status,
        request.expiresAt,
        now,
    );
    const view: CoSignView = {
        id: request.id,
        familyId: request.familyId,
        amountVnd: request.amountVnd,
        status,
        reasonCodes: request.reasonCodes,
        createdAt: request.createdAt,
        expiresAt: request.expiresAt,
        decidedAt: status === 'EXPIRED' ? request.expiresAt : request.decidedAt,
        version: request.version,
    };

    if (role === 'GUARDIAN') return view;
    return {
        ...view,
        transactionId: request.transactionId,
        recipientRef: request.recipientRef,
        recipientLabel: request.recipientLabel,
        recipientKnown: request.recipientKnown,
        thresholdVnd: request.thresholdVnd,
        riskScore: request.riskScore,
        createdBy: request.createdBy,
        decidedBy: request.decidedBy,
    };
}
