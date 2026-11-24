// Gửi link tài khoản qua SMTP đã cấu hình, không để token lọt vào log hoặc API response.
import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { fileURLToPath } from 'node:url';
import nodemailer, { type Transporter } from 'nodemailer';
import type {
    EmailVerificationLink,
    PasswordResetLink,
} from '@nestjs/authentication';
import type { AuthEmailPort } from '@/modules/auth/application/ports/auth-email.port.js';
import type { AuthEmailVerificationOtp } from '@/modules/auth/application/ports/auth-email.port.js';
import {
    escapeEmailHtml,
    renderAuthEmail,
} from '@/modules/auth/infrastructure/email/auth-email-template.js';

const EMAIL_LOGO_CID = 'momo-iuh-logo';

// Tái sử dụng SMTP pool nhỏ; test có thể thay adapter qua AUTH_EMAIL_PORT.
@Injectable()
export class NodemailerAuthEmailAdapter
    implements AuthEmailPort, OnModuleDestroy
{
    private readonly transporter: Transporter;
    private readonly from: string;
    private readonly logoPath: string;

    constructor(configService: ConfigService) {
        const port = Number(configService.getOrThrow<string>('SMTP_PORT'));
        const smtpUser = configService.get<string>('SMTP_USER')?.trim();
        const smtpPassword = configService
            .get<string>('SMTP_PASSWORD')
            ?.replace(/\s+/g, '');
        this.transporter = nodemailer.createTransport({
            host: configService.getOrThrow<string>('SMTP_HOST').trim(),
            port,
            secure: port === 465,
            // Gmail cổng 587 dùng STARTTLS; production cổng custom cũng bắt buộc nâng cấp TLS.
            requireTLS:
                port !== 465 &&
                (port === 587 ||
                    configService.get<string>('NODE_ENV') === 'production'),
            ...(smtpUser && smtpPassword
                ? { auth: { user: smtpUser, pass: smtpPassword } }
                : {}),
            pool: true,
            maxConnections: 5,
            maxMessages: 100,
        });
        this.from = configService.getOrThrow<string>('SMTP_FROM');
        this.logoPath = fileURLToPath(
            new URL('./assets/momo-iuh.jpg', import.meta.url),
        );
    }

    // Giữ handler tương thích với auth package; link không được dùng bởi luồng OTP công khai.
    async sendVerification(link: EmailVerificationLink): Promise<void> {
        const url = escapeEmailHtml(link.url);
        const rendered = renderAuthEmail({
            preheader: 'Xác minh địa chỉ email MoMo IUH.',
            heading: 'Xác minh địa chỉ email',
            introduction: 'Mở trang xác minh để hoàn tất bảo vệ tài khoản.',
            contentHtml: `<p style="margin:24px 0 0;text-align:center;"><a href="${url}" style="display:inline-block;padding:14px 24px;border-radius:12px;background-color:#d90072;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;">Xác minh email</a></p>`,
            contentText: `Mở trang xác minh: ${link.url}`,
        });
        await this.transporter.sendMail({
            from: this.from,
            to: link.email,
            subject: 'Xác minh email MoMo IUH',
            ...rendered,
            attachments: this.logoAttachment(),
        });
    }

    // Gửi mã sáu chữ số cùng thời hạn và link tới trang frontend nhập mã.
    async sendVerificationOtp(otp: AuthEmailVerificationOtp): Promise<void> {
        const minutes = Math.ceil(otp.ttlSeconds / 60);
        const code = escapeEmailHtml(otp.code);
        const verificationUrl = escapeEmailHtml(otp.verificationUrl);
        const rendered = renderAuthEmail({
            preheader: `Mã xác minh email MoMo IUH có hiệu lực trong ${minutes} phút.`,
            heading: 'Xác minh địa chỉ email',
            introduction:
                'Nhập mã bên dưới để xác minh email và hoàn tất đăng ký.',
            contentHtml: `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:26px 0 18px;background-color:#fff2f8;border:1px solid #f5c8df;border-radius:16px;"><tr><td align="center" style="padding:21px 16px 18px;"><p style="margin:0 0 9px;color:#8f315e;font-size:12px;line-height:18px;letter-spacing:1.2px;text-transform:uppercase;font-weight:bold;">Mã xác minh của bạn</p><p style="margin:0;color:#c90068;font-family:Consolas,'Courier New',monospace;font-size:34px;line-height:42px;font-weight:bold;letter-spacing:9px;">${code}</p><p style="margin:9px 0 0;color:#795f6e;font-size:13px;line-height:20px;">Mã hết hạn sau ${minutes} phút</p></td></tr></table><p style="margin:0;text-align:center;"><a href="${verificationUrl}" style="display:inline-block;padding:12px 20px;border:1px solid #e8a8ca;border-radius:11px;color:#b0005d;text-decoration:none;font-size:14px;font-weight:bold;">Mở trang nhập mã</a></p>`,
            contentText: `Mã xác minh: ${otp.code}\nMã có hiệu lực trong ${minutes} phút.\nMở trang nhập mã: ${otp.verificationUrl}`,
        });
        await this.transporter.sendMail({
            from: this.from,
            to: otp.email,
            subject: 'Mã xác minh email MoMo IUH',
            ...rendered,
            attachments: this.logoAttachment(),
        });
    }

    // Gửi link reset ngắn hạn bằng cùng layout thương hiệu, không đưa token vào log.
    async sendPasswordReset(link: PasswordResetLink): Promise<void> {
        const url = escapeEmailHtml(link.url);
        const rendered = renderAuthEmail({
            preheader: 'Yêu cầu đặt lại mật khẩu MoMo IUH.',
            heading: 'Đặt lại mật khẩu',
            introduction: 'Bạn có thể tạo mật khẩu mới bằng nút bên dưới.',
            contentHtml: `<p style="margin:24px 0 0;text-align:center;"><a href="${url}" style="display:inline-block;padding:14px 24px;border-radius:12px;background-color:#d90072;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold;">Đặt lại mật khẩu</a></p>`,
            contentText: `Đặt lại mật khẩu: ${link.url}`,
        });
        await this.transporter.sendMail({
            from: this.from,
            to: link.email,
            subject: 'Đặt lại mật khẩu MoMo IUH',
            ...rendered,
            attachments: this.logoAttachment(),
        });
    }

    // Gắn PNG bằng CID để hiển thị được cả khi email client chặn ảnh từ Internet.
    private logoAttachment(): Array<{
        filename: string;
        path: string;
        cid: string;
    }> {
        return [
            {
                filename: 'momo-iuh.jpg',
                path: this.logoPath,
                cid: EMAIL_LOGO_CID,
            },
        ];
    }

    // Đóng pool SMTP khi Nest dừng để không giữ socket khiến process treo.
    onModuleDestroy(): void {
        this.transporter.close();
    }
}
