// Nhận diện nhóm lỗi kết nối để API báo thử lại mà không lộ chi tiết PostgreSQL.
const connectionCodes = new Set([
    'ECONNREFUSED',
    'ECONNRESET',
    'ECONNABORTED',
    'ETIMEDOUT',
    'EHOSTUNREACH',
    'ENETUNREACH',
    'EPIPE',
    'ENOTFOUND',
    'EAI_AGAIN',
    '57P01',
    '57P02',
    '57P03',
    '53300',
]);
const connectionMessages = new Set([
    'Connection terminated unexpectedly',
    'Connection terminated',
    'Connection terminated due to connection timeout',
    'timeout exceeded when trying to connect',
    'Driver not Connected',
]);

// pg dùng code socket/SQLSTATE và thông báo riêng khi socket đóng giữa request.
// Ràng buộc dữ liệu và lỗi lập trình giữ xử lý mặc định để client không retry nhầm.
export function isPostgresUnavailable(failure: unknown): boolean {
    if (!(failure instanceof Error)) return false;
    const code: unknown = Reflect.get(failure, 'code');
    return (
        (typeof code === 'string' &&
            (connectionCodes.has(code) || /^08[A-Z0-9]{3}$/.test(code))) ||
        connectionMessages.has(failure.message)
    );
}
