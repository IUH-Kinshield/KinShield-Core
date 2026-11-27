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
    CallProtectionAccessError,
    CallProtectionInputError,
} from '@/modules/call-protection/application/errors/call-protection.errors.js';

@Catch()
export class CallAlertExceptionFilter extends BaseExceptionFilter {
    private readonly logger = new Logger(CallAlertExceptionFilter.name);

    constructor(adapter: HttpAdapterHost) {
        super(adapter.httpAdapter);
    }

    override catch(error: unknown, host: ArgumentsHost): void {
        const response = host.switchToHttp().getResponse<Response>();
        if (
            error instanceof CallProtectionAccessError ||
            error instanceof CallProtectionInputError
        ) {
            const statusCode =
                error instanceof CallProtectionAccessError
                    ? HttpStatus.FORBIDDEN
                    : HttpStatus.BAD_REQUEST;
            response
                .set('Cache-Control', 'no-store')
                .status(statusCode)
                .json({
                    statusCode,
                    code:
                        error instanceof CallProtectionAccessError
                            ? 'CALL_ALERT_FORBIDDEN'
                            : 'CALL_ALERT_INVALID_QUERY',
                    message: error.message,
                });
            return;
        }
        if (isPostgresUnavailable(error)) {
            this.logger.warn({
                event: 'call_alert_database_unavailable',
                occurredAt: new Date().toISOString(),
            });
            response
                .set({ 'Cache-Control': 'no-store', 'Retry-After': '1' })
                .status(HttpStatus.SERVICE_UNAVAILABLE)
                .json({
                    statusCode: HttpStatus.SERVICE_UNAVAILABLE,
                    code: 'CALL_ALERT_DATABASE_UNAVAILABLE',
                    message: 'Cảnh báo hiện chưa thể tải. Vui lòng thử lại.',
                });
            return;
        }
        if (error instanceof QueryFailedError) {
            this.logger.error({
                event: 'call_alert_database_query_failed',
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
