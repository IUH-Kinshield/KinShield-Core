// Ánh xạ lỗi nghiệp vụ sang HTTP, chỉ trình bày snapshot đã lọc.
import {
    Catch,
    HttpStatus,
    type ArgumentsHost,
    type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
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

// Tách lỗi nghiệp vụ dự kiến khỏi lỗi hạ tầng do Nest xử lý.
@Catch(CoSignError)
export class CoSignExceptionFilter implements ExceptionFilter<CoSignError> {
    // Không cache kết quả hạn chế theo tài khoản, kể cả snapshot trong lỗi xung đột.
    catch(error: CoSignError, host: ArgumentsHost): void {
        const statusCode = HTTP_STATUS[error.code];
        host.switchToHttp()
            .getResponse<Response>()
            .set('Cache-Control', 'no-store')
            .status(statusCode)
            .json({
                statusCode,
                code: error.code,
                message: error.message,
                current: error.current,
            });
    }
}
