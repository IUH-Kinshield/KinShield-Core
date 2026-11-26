// Mã lỗi Co-Sign và snapshot đã lọc để API phản hồi khi có xung đột.
import type { CoSignDetail } from '@/modules/co-sign/application/model/co-sign.types.js';

const ERROR_MESSAGES = {
    CO_SIGN_INVALID_AMOUNT:
        'Số tiền phải là số nguyên VND dương trong phạm vi hỗ trợ.',
    CO_SIGN_INVALID_IDEMPOTENCY_KEY: 'Cần Idempotency-Key hợp lệ.',
    CO_SIGN_INVALID_CURSOR: 'Con trỏ phân trang không hợp lệ.',
    CO_SIGN_NOT_FOUND: 'Không tìm thấy yêu cầu Co-Sign.',
    CO_SIGN_SESSION_INACTIVE: 'Phiên xác thực Co-Sign đã hết hiệu lực.',
    CO_SIGN_FORBIDDEN: 'Bạn không có quyền thực hiện thao tác này.',
    CO_SIGN_IDEMPOTENCY_CONFLICT:
        'Idempotency-Key đã được dùng cho dữ liệu khác.',
    CO_SIGN_TRANSACTION_ALREADY_REQUESTED:
        'Giao dịch mô phỏng đã có yêu cầu Co-Sign.',
    GUARDIAN_REQUIRED:
        'Cần ghép cặp người xác minh trước khi giao dịch này có thể tiếp tục.',
    CO_SIGN_EXPIRED: 'Yêu cầu đã hết hạn.',
    CO_SIGN_ALREADY_RESOLVED: 'Yêu cầu đã có kết quả cuối.',
} as const;

export type CoSignErrorCode = keyof typeof ERROR_MESSAGES;

// Chỉ đính kèm snapshot sau khi quyền đọc và lọc dữ liệu theo vai trò đã được thực thi.
export class CoSignError extends Error {
    constructor(
        readonly code: CoSignErrorCode,
        readonly current?: CoSignDetail,
    ) {
        super(ERROR_MESSAGES[code]);
        this.name = 'CoSignError';
    }
}
