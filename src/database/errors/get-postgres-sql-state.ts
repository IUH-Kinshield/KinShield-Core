// Chọn trường chẩn đoán PostgreSQL có thể ghi log mà không kèm dữ liệu truy vấn.

// Giới hạn ở định dạng SQLSTATE; mã socket và đối tượng lỗi thô không được đưa ra log.
export function getPostgresSqlState(failure: Error): string | undefined {
    const code: unknown = Reflect.get(failure, 'code');
    return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)
        ? code
        : undefined;
}
