// Chuyển lỗi Family sang HTTP và lọc log của truy vấn ghép cặp, kể cả audit Co-Sign.
import {
    Catch,
    HttpStatus,
    Logger,
    type ArgumentsHost,
    type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { getPostgresSqlState } from '@/database/errors/get-postgres-sql-state.js';
import {
    FamilyError,
    type FamilyErrorCode,
} from '@/modules/family/application/errors/family.error.js';

const FAMILY_HTTP_STATUS: Record<FamilyErrorCode, HttpStatus> = {
    FAMILY_NOT_FOUND: HttpStatus.NOT_FOUND,
    FAMILY_PARENT_REQUIRED: HttpStatus.FORBIDDEN,
    FAMILY_MEMBER_NOT_FOUND: HttpStatus.NOT_FOUND,
    FAMILY_GUARDIAN_ALREADY_ASSIGNED: HttpStatus.CONFLICT,
    FAMILY_INVALID_THRESHOLD: HttpStatus.BAD_REQUEST,
    FAMILY_INVITATION_NOT_FOUND: HttpStatus.NOT_FOUND,
    FAMILY_INVITATION_EXPIRED: HttpStatus.GONE,
    FAMILY_INVITATION_USED: HttpStatus.CONFLICT,
    FAMILY_INVITATION_REVOKED: HttpStatus.GONE,
    FAMILY_INVITATION_SELF_ACCEPT: HttpStatus.FORBIDDEN,
};

// Xử lý lỗi nghiệp vụ và truy vấn. Các lỗi khác tiếp tục đi qua filter mặc định.
@Catch(FamilyError, QueryFailedError)
export class FamilyExceptionFilter implements ExceptionFilter<
    FamilyError | QueryFailedError
> {
    private readonly logger = new Logger(FamilyExceptionFilter.name);

    // Giữ mã lỗi nghiệp vụ theo hợp đồng hiện có và phản hồi 500 chung nếu truy vấn thất bại.
    // Lỗi audit trong thao tác thu hồi Guardian đi qua controller Family nên được lọc tại đây.
    catch(
        exception: FamilyError | QueryFailedError,
        host: ArgumentsHost,
    ): void {
        const response = host.switchToHttp().getResponse<Response>();
        // Chỉ gửi SQLSTATE vào log vì detail của PostgreSQL có thể chứa dữ liệu cả hàng.
        if (exception instanceof QueryFailedError) {
            this.logger.error({
                event: 'family_database_query_failed',
                sqlState: getPostgresSqlState(exception),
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
        const statusCode = FAMILY_HTTP_STATUS[exception.code];
        response.status(statusCode).json({
            statusCode,
            code: exception.code,
            message: exception.message,
        });
    }
}
