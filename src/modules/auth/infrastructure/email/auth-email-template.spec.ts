import { escapeEmailHtml, renderAuthEmail } from './auth-email-template.js';

describe('Auth email template', () => {
    it('should render the MoMo IUH brand, inline logo, and accessible text fallback', () => {
        // GIVEN: Email OTP có nội dung song song cho HTML và plain text.
        const content = {
            preheader: 'Mã xác minh MoMo IUH.',
            heading: 'Xác minh email',
            introduction: 'Nhập mã sáu chữ số để tiếp tục.',
            contentHtml: '<p style="color:#c90068;font-size:32px;">042781</p>',
            contentText: 'Mã xác minh: 042781',
        };

        // WHEN: Render mẫu email tương thích email client.
        const rendered = renderAuthEmail(content);

        // THEN: Logo CID, màu thương hiệu, nội dung và fallback text đều có mặt.
        expect(rendered.html).toContain('cid:momo-iuh-logo');
        expect(rendered.html).toContain('MoMo IUH · KinShield');
        expect(rendered.html).toContain('#e6007e');
        expect(rendered.html).toContain('042781');
        expect(rendered.text).toContain('Mã xác minh: 042781');
    });

    it('should escape dynamic values before they reach HTML markup', () => {
        // GIVEN: Nội dung động có ký tự có thể tạo markup hoặc thuộc tính HTML.

        // WHEN: Escape dữ liệu và render tiêu đề chứa ký tự HTML.
        const escaped = escapeEmailHtml('<img src="x" onerror="alert(1)">');
        const rendered = renderAuthEmail({
            preheader: 'Email <preview>',
            heading: '<script>invalid</script>',
            introduction: 'Thông tin tài khoản.',
            contentHtml: '<p>Safe content</p>',
            contentText: 'Safe content',
        });

        // THEN: HTML động được chuyển thành text, không thể tạo thẻ chạy trong email.
        expect(escaped).toBe(
            '&lt;img src=&quot;x&quot; onerror=&quot;alert(1)&quot;&gt;',
        );
        expect(rendered.html).toContain('&lt;script&gt;invalid&lt;/script&gt;');
        expect(rendered.html).not.toContain('<script>invalid</script>');
    });
});
