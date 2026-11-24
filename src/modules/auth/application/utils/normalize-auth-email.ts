// Chuẩn hóa khóa email nhất quán trước khi lưu, đăng nhập hoặc tìm tài khoản.
export function normalizeAuthEmail(email: string): string {
    return email.trim().normalize('NFC').toLowerCase().normalize('NFC');
}
