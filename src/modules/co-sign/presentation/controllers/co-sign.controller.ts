// API xác nhận giao dịch mô phỏng, dùng Bearer Core và quyền đọc/ghi trong PostgreSQL.
import {
    Body,
    Controller,
    Get,
    Header,
    Headers,
    HttpStatus,
    Param,
    ParseUUIDPipe,
    Post,
    Put,
    Query,
    Res,
    UseFilters,
} from '@nestjs/common';
import { CurrentSession, CurrentUser } from '@nestjs/authentication';
import {
    ApiBadRequestResponse,
    ApiBearerAuth,
    ApiConflictResponse,
    ApiCreatedResponse,
    ApiForbiddenResponse,
    ApiHeader,
    ApiNotFoundResponse,
    ApiOkResponse,
    ApiServiceUnavailableResponse,
    ApiOperation,
    ApiTags,
    ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { readAuthSessionIdentity } from '@/modules/auth/application/services/sessions/read-auth-session-identity.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import { CoSignError } from '@/modules/co-sign/application/errors/co-sign.error.js';
import { CoSignService } from '@/modules/co-sign/application/services/co-sign.service.js';
import { CreateCoSignDto } from '@/modules/co-sign/presentation/dto/requests/create-co-sign.dto.js';
import { DecideCoSignDto } from '@/modules/co-sign/presentation/dto/requests/decide-co-sign.dto.js';
import { ListCoSignDto } from '@/modules/co-sign/presentation/dto/requests/list-co-sign.dto.js';
import {
    CoSignDetailDto,
    CoSignErrorDto,
    CoSignPageDto,
} from '@/modules/co-sign/presentation/dto/responses/co-sign-response.dto.js';
import { CoSignExceptionFilter } from '@/modules/co-sign/presentation/filters/co-sign-exception.filter.js';

// Tất cả route lấy người gọi từ JWT và chỉ trả payload đã lọc theo quyền.
@ApiTags('Co-Sign')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Access JWT thiếu hoặc không hợp lệ.' })
@ApiServiceUnavailableResponse({
    type: CoSignErrorDto,
    description:
        'CO_SIGN_DATABASE_UNAVAILABLE hoặc AUTH_RATE_LIMIT_UNAVAILABLE. Thử lại với cùng key hoặc quyết định.',
    headers: { 'Retry-After': { schema: { type: 'integer', example: 1 } } },
})
@ApiNotFoundResponse({
    type: CoSignErrorDto,
    description:
        'CO_SIGN_NOT_FOUND — không tìm thấy tài nguyên trong phạm vi được phép đọc.',
})
@ApiBadRequestResponse({
    description: 'ID, query hoặc dữ liệu gửi lên không hợp lệ.',
})
@UseFilters(CoSignExceptionFilter)
@Controller('families/:familyId/co-sign-requests')
export class CoSignController {
    constructor(private readonly coSign: CoSignService) {}

    // Phân biệt tạo mới 201 và retry hợp lệ 200, đều trả snapshot từ server.
    @Post()
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Tạo yêu cầu Co-Sign cho một giao dịch mô phỏng' })
    @ApiHeader({
        name: 'Idempotency-Key',
        required: true,
        description:
            'Tối đa 128 ký tự ASCII, giữ cùng key khi gửi lại cùng payload.',
    })
    @ApiCreatedResponse({ type: CoSignDetailDto })
    @ApiOkResponse({
        type: CoSignDetailDto,
        description:
            'Trả lại yêu cầu của lần tạo trước với cùng key và payload.',
    })
    @ApiForbiddenResponse({
        type: CoSignErrorDto,
        description: 'Chỉ PARENT được tạo yêu cầu.',
    })
    @ApiConflictResponse({
        type: CoSignErrorDto,
        description:
            'GUARDIAN_REQUIRED, CO_SIGN_IDEMPOTENCY_CONFLICT hoặc CO_SIGN_TRANSACTION_ALREADY_REQUESTED.',
    })
    async create(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
        @Headers('idempotency-key') key: string | undefined,
        @Body() body: CreateCoSignDto,
        @Res() response: Response,
    ): Promise<void> {
        const result = await this.coSign.create(
            { familyId, userId: user.id },
            key,
            body,
        );
        response
            .status(result.created ? HttpStatus.CREATED : HttpStatus.OK)
            .json(result.request);
    }

    // Danh sách luôn phân trang và giới hạn theo vai trò của người gọi.
    @Get()
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Liệt kê yêu cầu Co-Sign được phép đọc' })
    @ApiOkResponse({ type: CoSignPageDto })
    list(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
        @Query() query: ListCoSignDto,
    ): Promise<CoSignPageDto> {
        return this.coSign.list(
            { familyId, userId: user.id },
            { limit: Number(query.limit ?? 20), cursor: query.cursor },
        );
    }

    // Đọc đúng yêu cầu; serverNow đi kèm để client so với expiresAt.
    @Get(':requestId')
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Đọc một yêu cầu Co-Sign' })
    @ApiOkResponse({ type: CoSignDetailDto })
    get(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
        @Param('requestId', ParseUUIDPipe) requestId: string,
    ): Promise<CoSignDetailDto> {
        return this.coSign.get({ familyId, userId: user.id }, requestId);
    }

    // Chỉ đọc định danh phiên từ claim JWT đã xác minh, không lấy từ nội dung request.
    // Kho kiểm tra phiên và membership trước khi ghi mới hoặc trả kết quả của lần gửi lại.
    @Put(':requestId/decision')
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Cho qua, chặn hoặc hủy yêu cầu Co-Sign' })
    @ApiOkResponse({ type: CoSignDetailDto })
    @ApiUnauthorizedResponse({
        description:
            'Access JWT không hợp lệ hoặc phiên không còn hiệu lực (CO_SIGN_SESSION_INACTIVE).',
    })
    @ApiForbiddenResponse({
        type: CoSignErrorDto,
        description: 'Role không được dùng quyết định này.',
    })
    @ApiConflictResponse({
        type: CoSignErrorDto,
        description:
            'CO_SIGN_EXPIRED hoặc CO_SIGN_ALREADY_RESOLVED, kèm current đã lọc.',
    })
    decide(
        @CurrentUser() user: AuthUser,
        @CurrentSession() claims: Record<string, unknown> | null,
        @Param('familyId', ParseUUIDPipe) familyId: string,
        @Param('requestId', ParseUUIDPipe) requestId: string,
        @Body() body: DecideCoSignDto,
    ): Promise<CoSignDetailDto> {
        const identity = readAuthSessionIdentity(user, claims);
        if (!identity) throw new CoSignError('CO_SIGN_SESSION_INACTIVE');
        return this.coSign.decide(
            { familyId, ...identity },
            requestId,
            body.action,
        );
    }
}
