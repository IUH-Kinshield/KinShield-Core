// HTTP Controller cho Lớp 1 — Soi 1 chạm X-Ray (Bill, VietQR, Link, Tin nhắn).
import {
    Body,
    Controller,
    Header,
    HttpCode,
    HttpStatus,
    Post,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import {
    ApiBadRequestResponse,
    ApiBearerAuth,
    ApiOkResponse,
    ApiOperation,
    ApiTags,
    ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import { XRayService } from '@/modules/xray/application/services/xray.service.js';
import { AnalyzeXRayDto } from '@/modules/xray/presentation/dto/requests/analyze-xray.dto.js';
import { XRayAnalysisResponseDto } from '@/modules/xray/presentation/dto/responses/xray-response.dto.js';

@ApiTags('X-Ray')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Access JWT thiếu hoặc không hợp lệ.' })
@ApiBadRequestResponse({
    description: 'Thiếu dữ liệu đầu vào hoặc định dạng không hợp lệ.',
})
@Controller('xray')
export class XRayController {
    constructor(private readonly xray: XRayService) {}

    // JWT quyết định chủ sở hữu mã cảnh báo, dữ liệu request chỉ chứa vật chứng cần soi.
    @Post('analyze')
    @HttpCode(HttpStatus.OK)
    @Header('Cache-Control', 'no-store')
    @ApiOperation({
        summary:
            'Phân tích Lớp 1 X-Ray cho tin nhắn, link, mã VietQR hoặc ảnh biên lai',
    })
    @ApiOkResponse({ type: XRayAnalysisResponseDto })
    analyze(
        @CurrentUser() user: AuthUser,
        @Body() body: AnalyzeXRayDto,
    ): Promise<XRayAnalysisResponseDto> {
        return this.xray.analyze(body, user.id);
    }
}
