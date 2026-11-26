// Mã lỗi miền nghiệp vụ ổn định để trình bày HTTP và UI quyết định bước tiếp theo.
const FAMILY_ERROR_MESSAGES = {
    FAMILY_NOT_FOUND: 'Không tìm thấy gia đình.',
    FAMILY_PARENT_REQUIRED: 'Chỉ cha mẹ được thực hiện thao tác này.',
    FAMILY_MEMBER_NOT_FOUND: 'Không tìm thấy người xác minh đang hoạt động.',
    FAMILY_GUARDIAN_ALREADY_ASSIGNED: 'Gia đình đã có người xác minh.',
    FAMILY_INVALID_THRESHOLD:
        'Ngưỡng bảo vệ phải là số nguyên VND trong khoảng hợp lệ.',
    FAMILY_INVITATION_NOT_FOUND: 'Không tìm thấy lời mời.',
    FAMILY_INVITATION_EXPIRED: 'Lời mời đã hết hạn.',
    FAMILY_INVITATION_USED: 'Lời mời đã được sử dụng.',
    FAMILY_INVITATION_REVOKED: 'Lời mời đã bị thu hồi.',
    FAMILY_INVITATION_SELF_ACCEPT: 'Bạn không thể nhận lời mời của chính mình.',
} as const;

export type FamilyErrorCode = keyof typeof FAMILY_ERROR_MESSAGES;

// Chỉ nhận mã lỗi đã khai báo để response không lộ mã mời hay thông tin nội bộ.
export class FamilyError extends Error {
    constructor(readonly code: FamilyErrorCode) {
        super(FAMILY_ERROR_MESSAGES[code]);
        this.name = 'FamilyError';
    }
}
