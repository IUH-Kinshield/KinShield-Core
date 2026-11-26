// Ánh xạ lỗi nghiệp vụ sang HTTP, chỉ trình bày snapshot đã lọc.
import {
    Catch,
    HttpStatus,
    Logger,
    ServiceUnavailableException,
    type ArgumentsHost,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Response } from 'express';
import { isPostgresUnavailable } from '@/database/errors/is-postgres-unavailable.js';
import {
    CoSignError,
    type CoSignErrorCode,
} from '@/modules/co-sign/application/co-sign.error.js';

const HTTP_STATUS: Record<CoSignErrorCode, HttpStatus> = {
    CO_SIGN_INVALID_AMOUNT: HttpStatus.BAD_REQUEST,
    CO_SIGN_INVALID_IDEMPOTENCY_KEY: HttpStatus.BAD_REQUEST,
    CO_SIGN_INVALID_CURSOR: HttpStatus.BAD_REQUEST,
    CO_SIGN_NOT_FOUND: HttpStatus.NOT_FOUND,
    CO_SIGN_FORBIDDEN: HttpStatus.FORBIDDEN,
    CO_SIGN_IDEMPOTENCY_CONFLICT: HttpStatus.CONFLICT,
    CO_SIGN_TRANSACTION_ALREADY_REQUESTED: HttpStatus.CONFLICT,
    GUARDIAN_REQUIRED: HttpStatus.CONFLICT,
    CO_SIGN_EXPIRED: HttpStatus.CONFLICT,
    CO_SIGN_ALREADY_RESOLVED: HttpStatus.CONFLICT,
};

// Bao phủ lỗi kết nối ở guard và use case, dùng xử lý Nest cho lỗi khác.
@Catch()
export class CoSignExceptionFilter extends BaseExceptionFilter {
    private readonly logger = new Logger(CoSignExceptionFilter.name);

    constructor(adapter: HttpAdapterHost) {
        super(adapter.httpAdapter);
    }

    // Xung đột nghiệp vụ giữ payload đã lọc. Lỗi kết nối cho phép client retry với cùng dữ liệu,
    // còn validation và guard khác giữ nguyên hợp đồng lỗi Core.
    override catch(error: unknown, host: ArgumentsHost): void {
        const response = host.switchToHttp().getResponse<Response>();
        if (error instanceof CoSignError) {
            const statusCode = HTTP_STATUS[error.code];
            response.set('Cache-Control', 'no-store').status(statusCode).json({
                statusCode,
                code: error.code,
                message: error.message,
                current: error.current,
            });
            return;
        }
        if (isPostgresUnavailable(error)) {
            this.logger.warn({
                event: 'co_sign_database_unavailable',
                occurredAt: new Date().toISOString(),
            });
            response
                .set({ 'Cache-Control': 'no-store', 'Retry-After': '1' })
                .status(HttpStatus.SERVICE_UNAVAILABLE)
                .json({
                    statusCode: HttpStatus.SERVICE_UNAVAILABLE,
                    code: 'CO_SIGN_DATABASE_UNAVAILABLE',
                    message:
                        'Co-Sign tạm thời chưa thể xác nhận kết quả. Vui lòng thử lại.',
                });
            return;
        }
        if (error instanceof ServiceUnavailableException) {
            response.set({ 'Cache-Control': 'no-store', 'Retry-After': '1' });
        }
        super.catch(error, host);
    }
}
