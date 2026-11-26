// Chuyển lỗi nghiệp vụ family sang HTTP, giữ nguyên xử lý lỗi chung của Core.
import {
    Catch,
    HttpStatus,
    type ArgumentsHost,
    type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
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

// Chỉ bắt mã lỗi đã khai báo và trả response đủ cho client xử lý từng trạng thái.
@Catch(FamilyError)
export class FamilyExceptionFilter implements ExceptionFilter<FamilyError> {
    // Công khai mã và mô tả an toàn, giữ mã mời và dữ liệu database ngoài response lỗi.
    catch(exception: FamilyError, host: ArgumentsHost): void {
        const statusCode = FAMILY_HTTP_STATUS[exception.code];
        host.switchToHttp().getResponse<Response>().status(statusCode).json({
            statusCode,
            code: exception.code,
            message: exception.message,
        });
    }
}
