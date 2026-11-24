// Chặn request khác origin tạo hoặc dùng refresh cookie, bao gồm cả tấn công login-CSRF.
import {
    CanActivate,
    ExecutionContext,
    ForbiddenException,
    Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

// Endpoint dùng cookie chỉ nhận origin frontend hoặc origin API phục vụ Swagger UI.
@Injectable()
export class AuthCookieOriginGuard implements CanActivate {
    private readonly allowedOrigins: Set<string>;

    constructor(configService: ConfigService) {
        const frontendOrigins = configService
            .getOrThrow<string>('CORS_ORIGIN')
            .split(',')
            .map((value) => value.trim());
        const apiUrl = configService.get<string>('API_URL');
        const apiOrigin = apiUrl ? new URL(apiUrl).origin : undefined;
        this.allowedOrigins = new Set([
            ...frontendOrigins,
            ...(apiOrigin ? [apiOrigin] : []),
        ]);
    }

    // Trình duyệt gửi Origin với các POST này; thiếu hoặc không tin cậy thì từ chối mặc định.
    canActivate(context: ExecutionContext): boolean {
        const request = context.switchToHttp().getRequest<Request>();
        const origin = request.headers.origin;
        if (typeof origin !== 'string' || !this.allowedOrigins.has(origin)) {
            throw new ForbiddenException('Request origin is not allowed');
        }
        return true;
    }
}
