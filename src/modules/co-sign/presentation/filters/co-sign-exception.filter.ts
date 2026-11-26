// Ánh xạ lỗi Co-Sign sang HTTP và giữ dữ liệu truy vấn ngoài log ứng dụng.
import {
    Catch,
    HttpStatus,
    Logger,
    ServiceUnavailableException,
    type ArgumentsHost,
} from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { getPostgresSqlState } from '@/database/errors/get-postgres-sql-state.js';
import { isPostgresUnavailable } from '@/database/errors/is-postgres-unavailable.js';
import {
    CoSignError,
    type CoSignErrorCode,
} from '@/modules/co-sign/application/errors/co-sign.error.js';

const HTTP_STATUS: Record<CoSignErrorCode, HttpStatus> = {
    CO_SIGN_INVALID_AMOUNT: HttpStatus.BAD_REQUEST,
    CO_SIGN_INVALID_IDEMPOTENCY_KEY: HttpStatus.BAD_REQUEST,
    CO_SIGN_INVALID_CURSOR: HttpStatus.BAD_REQUEST,
    CO_SIGN_NOT_FOUND: HttpStatus.NOT_FOUND,
    CO_SIGN_SESSION_INACTIVE: HttpStatus.UNAUTHORIZED,
    CO_SIGN_FORBIDDEN: HttpStatus.FORBIDDEN,
    CO_SIGN_IDEMPOTENCY_CONFLICT: HttpStatus.CONFLICT,
    CO_SIGN_TRANSACTION_ALREADY_REQUESTED: HttpStatus.CONFLICT,
    GUARDIAN_REQUIRED: HttpStatus.CONFLICT,
    CO_SIGN_EXPIRED: HttpStatus.CONFLICT,
    CO_SIGN_ALREADY_RESOLVED: HttpStatus.CONFLICT,
};

// Giữ hợp đồng lỗi HTTP cho guard và use case, lọc dữ liệu thô ở ranh giới Core API.
@Catch()
export class CoSignExceptionFilter extends BaseExceptionFilter {
    private readonly logger = new Logger(CoSignExceptionFilter.name);

    constructor(adapter: HttpAdapterHost) {
        super(adapter.httpAdapter);
    }

    // Xung đột nghiệp vụ giữ snapshot đã lọc để client đồng bộ lại.
    // Lỗi kết nối được xét trước lỗi truy vấn để vẫn báo client có thể retry.
    // Các lỗi truy vấn còn lại giữ HTTP 500, chỉ đưa SQLSTATE vào log.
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
        // PostgreSQL có thể đưa dữ liệu cả hàng lỗi vào detail và tham số của QueryFailedError.
        if (error instanceof QueryFailedError) {
            this.logger.error({
                event: 'co_sign_database_query_failed',
                sqlState: getPostgresSqlState(error),
            });
            response
                .set('Cache-Control', 'no-store')
                .status(HttpStatus.INTERNAL_SERVER_ERROR)
                .json({
                    statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
                    message: 'Internal server error',
                });
            return;
        }
        if (error instanceof ServiceUnavailableException) {
            response.set({ 'Cache-Control': 'no-store', 'Retry-After': '1' });
        }
        super.catch(error, host);
    }
}
