import { normalizeAuthEmail } from './normalize-auth-email.js';

describe('normalizeAuthEmail', () => {
    it('should trim, normalize Unicode and lowercase the account key', () => {
        // GIVEN: Dùng email có khoảng trắng và ký tự Unicode dạng decomposed.
        const email = '  BA\u0301N@EXAMPLE.COM  ';

        // WHEN: Chuẩn hóa email trước khi tra cứu.
        const result = normalizeAuthEmail(email);

        // THEN: Khóa lưu và đăng nhập ở dạng NFC, chữ thường, không có khoảng trắng.
        expect(result).toBe('bán@example.com');
    });
});
