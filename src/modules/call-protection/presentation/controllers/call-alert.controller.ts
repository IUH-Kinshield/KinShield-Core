import {
    Controller,
    Get,
    Header,
    Inject,
    Param,
    ParseUUIDPipe,
    Query,
    UseFilters,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import {
    ApiBadRequestResponse,
    ApiBearerAuth,
    ApiForbiddenResponse,
    ApiOkResponse,
    ApiOperation,
    ApiTags,
    ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import {
    CALL_ALERT_OPERATIONS,
    type CallAlertOperations,
} from '@/modules/call-protection/application/ports/call-alert-operations.js';
import { ListCallAlertsDto } from '@/modules/call-protection/presentation/dto/requests/list-call-alerts.dto.js';
import { CallAlertPageResponseDto } from '@/modules/call-protection/presentation/dto/responses/call-alert-response.dto.js';
import { CallAlertExceptionFilter } from '@/modules/call-protection/presentation/filters/call-alert-exception.filter.js';

@ApiTags('Call Protection')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Access JWT thiếu hoặc không hợp lệ.' })
@UseFilters(CallAlertExceptionFilter)
@Controller('families/:familyId/call-alerts')
export class CallAlertController {
    constructor(
        @Inject(CALL_ALERT_OPERATIONS)
        private readonly alerts: CallAlertOperations,
    ) {}

    @Get()
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Liệt kê cảnh báo SOS của Guardian đang hoạt động' })
    @ApiOkResponse({ type: CallAlertPageResponseDto })
    @ApiBadRequestResponse({ description: 'Giới hạn hoặc cursor không hợp lệ.' })
    @ApiForbiddenResponse({
        description: 'Chỉ Guardian đang hoạt động trong gia đình được phép đọc.',
    })
    async list(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
        @Query() query: ListCallAlertsDto,
    ): Promise<CallAlertPageResponseDto> {
        const page = await this.alerts.listForGuardian(
            { familyId, userId: user.id },
            Number(query.limit ?? 20),
            query.cursor,
        );
        return {
            items: page.items.map(({ id, riskScore, stage, createdAt }) => ({
                alertId: id,
                riskScore,
                stage,
                createdAt,
            })),
            nextCursor: page.nextCursor,
        };
    }
}
