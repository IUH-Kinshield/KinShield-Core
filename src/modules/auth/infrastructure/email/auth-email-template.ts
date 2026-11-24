// Dựng email HTML tương thích email client với logo CID, nền hồng và nội dung đã escape.
export type AuthEmailTemplateInput = {
    preheader: string;
    heading: string;
    introduction: string;
    contentHtml: string;
    contentText: string;
};

export type RenderedAuthEmail = {
    html: string;
    text: string;
};

// Trả một layout table-based để Gmail và Outlook vẫn hiển thị ổn khi bỏ CSS nâng cao.
export function renderAuthEmail(
    input: AuthEmailTemplateInput,
): RenderedAuthEmail {
    const preheader = escapeEmailHtml(input.preheader);
    const heading = escapeEmailHtml(input.heading);
    const introduction = escapeEmailHtml(input.introduction);

    return {
        text: `${input.heading}\n\n${input.introduction}\n\n${input.contentText}\n\nMoMo IUH · Bảo mật tài khoản của bạn`,
        html: `<!doctype html>
<html lang="vi">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="x-apple-disable-message-reformatting">
    <title>${heading}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#fff0f7;font-family:Arial,Helvetica,sans-serif;color:#341126;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${preheader}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#fff0f7;padding:32px 12px;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid #f9d8e9;border-radius:20px;overflow:hidden;">
          <tr><td align="center" style="padding:28px 24px 24px;background-color:#c90068;background-image:linear-gradient(135deg,#e6007e 0%,#a4005a 58%,#650038 100%);">
            <img src="cid:momo-iuh-logo" width="92" height="92" alt="MoMo IUH" style="display:block;width:92px;height:92px;border:0;border-radius:18px;object-fit:cover;">
            <p style="margin:14px 0 0;color:#ffffff;font-size:13px;line-height:20px;letter-spacing:1.8px;text-transform:uppercase;font-weight:bold;">MoMo IUH · KinShield</p>
            <p style="margin:5px 0 0;color:#ffe4f1;font-size:13px;line-height:20px;">Bảo mật tài khoản của bạn</p>
          </td></tr>
          <tr><td style="padding:34px 32px 30px;">
            <h1 style="margin:0 0 12px;color:#351126;font-size:24px;line-height:32px;text-align:center;">${heading}</h1>
            <p style="margin:0;color:#6a5361;font-size:15px;line-height:24px;text-align:center;">${introduction}</p>
            ${input.contentHtml}
            <p style="margin:26px 0 0;color:#887987;font-size:12px;line-height:19px;text-align:center;">Nếu bạn không thực hiện yêu cầu này, hãy bỏ qua email. Không chia sẻ mã xác minh với bất kỳ ai.</p>
          </td></tr>
          <tr><td align="center" style="padding:18px 24px;background-color:#fff8fb;border-top:1px solid #f8e3ed;">
            <p style="margin:0;color:#9a8290;font-size:11px;line-height:18px;">MoMo IUH · KinShield<br>Thông báo bảo mật tự động</p>
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`,
    };
}

// Escape ký tự HTML trước khi đưa URL hoặc dữ liệu động vào thuộc tính/email copy.
export function escapeEmailHtml(value: string): string {
    return value.replace(/[&<>"']/g, (character) => {
        const entities: Record<string, string> = {
            '&': '&amp;',
            '<': '&lt;',
            '>': '&gt;',
            '"': '&quot;',
            "'": '&#39;',
        };
        return entities[character] ?? character;
    });
}
