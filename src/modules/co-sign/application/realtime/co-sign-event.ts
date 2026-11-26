// Hợp đồng thông báo Co-Sign và quy tắc chọn người xem từ membership đã lưu.
import type { CoSignUpdate } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import type { FamilyRole } from '@/modules/family/application/model/family.types.js';

export const CO_SIGN_NAMESPACE = '/family';
export const CO_SIGN_UPDATED = 'co_sign.updated';

export type CoSignEvent = Pick<
    CoSignUpdate,
    'requestId' | 'status' | 'version'
>;

// Chỉ báo hiệu thay đổi. Client lấy chi tiết qua HTTP với quyền hiện tại.
export function toCoSignEvent(update: CoSignUpdate): CoSignEvent {
    return {
        requestId: update.requestId,
        status: update.status,
        version: update.version,
    };
}

// Chỉ PARENT tạo yêu cầu và GUARDIAN được gán mới có quyền nhận thông báo.
export function canReceiveCoSignUpdate(
    request: {
        createdBy: string;
        guardianMembershipId: string | null;
        status: CoSignUpdate['status'];
    },
    member: { id: string; userId: string; role: FamilyRole },
): boolean {
    if (member.role === 'PARENT') return member.userId === request.createdBy;

    // Giao dịch qua ngưỡng kiểm tra mà không cần duyệt thuộc phạm vi riêng của người tạo.
    return (
        member.role === 'GUARDIAN' &&
        request.status !== 'NOT_REQUIRED' &&
        member.id === request.guardianMembershipId
    );
}
