// HTTP Controller quản lý hồ sơ phụ, ảnh đại diện & tùy chọn an toàn đồng bộ giữa Web và Mobile.
import {
    Body,
    Controller,
    Delete,
    Get,
    Header,
    Put,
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
import { ProfileExtrasService } from '@/modules/profile/application/services/profile-extras.service.js';
import { UpdateProfileExtrasDto } from '@/modules/profile/presentation/dto/requests/update-profile-extras.dto.js';
import { ProfileExtrasResponseDto } from '@/modules/profile/presentation/dto/responses/profile-extras-response.dto.js';

@ApiTags('Profile')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Access JWT thiếu hoặc không hợp lệ.' })
@ApiBadRequestResponse({ description: 'Dữ liệu hồ sơ hoặc ảnh đại diện không hợp lệ.' })
@Controller('profile/extras')
export class ProfileController {
    constructor(private readonly profileExtras: ProfileExtrasService) {}

    @Get()
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Đọc hồ sơ phụ, ảnh đại diện và tùy chọn bảo vệ' })
    @ApiOkResponse({ type: ProfileExtrasResponseDto })
    getExtras(@CurrentUser() user: AuthUser): Promise<ProfileExtrasResponseDto> {
        return this.profileExtras.getForUser(user);
    }

    @Put()
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Cập nhật và đồng bộ hồ sơ phụ, ảnh đại diện lên Core' })
    @ApiOkResponse({ type: ProfileExtrasResponseDto })
    updateExtras(
        @CurrentUser() user: AuthUser,
        @Body() body: UpdateProfileExtrasDto,
    ): Promise<ProfileExtrasResponseDto> {
        return this.profileExtras.updateForUser(user, body);
    }

    @Delete()
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Khôi phục hồ sơ phụ về trạng thái mặc định' })
    @ApiOkResponse({ type: ProfileExtrasResponseDto })
    resetExtras(
        @CurrentUser() user: AuthUser,
    ): Promise<ProfileExtrasResponseDto> {
        return this.profileExtras.resetForUser(user);
    }
}
