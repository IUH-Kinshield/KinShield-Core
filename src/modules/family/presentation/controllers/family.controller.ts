// API ghép cặp dùng Bearer Core; role và người gọi được xác định từ JWT và membership.
import {
    Body,
    Controller,
    Delete,
    Get,
    Header,
    HttpCode,
    HttpStatus,
    Param,
    ParseUUIDPipe,
    Patch,
    Post,
    UseFilters,
} from '@nestjs/common';
import { CurrentUser } from '@nestjs/authentication';
import {
    ApiBadRequestResponse,
    ApiBearerAuth,
    ApiConflictResponse,
    ApiCreatedResponse,
    ApiForbiddenResponse,
    ApiGoneResponse,
    ApiNoContentResponse,
    ApiNotFoundResponse,
    ApiOkResponse,
    ApiOperation,
    ApiTags,
    ApiTooManyRequestsResponse,
    ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import { FamilyService } from '@/modules/family/application/services/family.service.js';
import { AcceptFamilyInvitationDto } from '@/modules/family/presentation/dto/requests/accept-family-invitation.dto.js';
import { CreateFamilyDto } from '@/modules/family/presentation/dto/requests/create-family.dto.js';
import { UpdateFamilyThresholdDto } from '@/modules/family/presentation/dto/requests/update-family-threshold.dto.js';
import { FamilyInvitationResponseDto } from '@/modules/family/presentation/dto/responses/family-invitation-response.dto.js';
import {
    FamilyResponseDto,
    FamilySummaryDto,
} from '@/modules/family/presentation/dto/responses/family-response.dto.js';
import { FamilyExceptionFilter } from '@/modules/family/presentation/filters/family-exception.filter.js';

// Không có route Public. Hành động giới hạn theo role được kiểm tra trong adapter.
@ApiTags('Families')
@ApiBearerAuth('access-token')
@ApiUnauthorizedResponse({ description: 'Access JWT thiếu hoặc không hợp lệ.' })
@UseFilters(FamilyExceptionFilter)
@Controller('families')
export class FamilyController {
    constructor(private readonly families: FamilyService) {}

    // Gắn vai trò PARENT cho người tạo và lấy ngưỡng mặc định từ Core.
    @Post()
    @ApiOperation({ summary: 'Tạo gia đình và thành viên PARENT' })
    @ApiCreatedResponse({ type: FamilyResponseDto })
    @ApiBadRequestResponse({
        description: 'Tên gia đình hoặc body không hợp lệ.',
    })
    create(
        @CurrentUser() user: AuthUser,
        @Body() body: CreateFamilyDto,
    ): Promise<FamilyResponseDto> {
        return this.families.create(user.id, body.name);
    }

    // Phiên mới tra các gia đình của chính người gọi, kể cả khi thiết bị chưa từng biết ID.
    @Get()
    @Header('Cache-Control', 'no-store')
    @ApiOperation({
        summary: 'Liệt kê các gia đình của tài khoản đang đăng nhập',
    })
    @ApiOkResponse({ type: FamilySummaryDto, isArray: true })
    list(@CurrentUser() user: AuthUser): Promise<FamilySummaryDto[]> {
        return this.families.list(user.id);
    }

    // Dữ liệu gia đình phải được xác minh quyền lại mỗi lần đọc, kể cả sau khi thu hồi.
    @Get(':familyId')
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Đọc gia đình và thành viên active' })
    @ApiOkResponse({ type: FamilyResponseDto })
    @ApiNotFoundResponse({
        description:
            'FAMILY_NOT_FOUND nếu gia đình không tồn tại hoặc người gọi không còn quyền.',
    })
    read(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
    ): Promise<FamilyResponseDto> {
        return this.families.read(familyId, user.id);
    }

    // Trả mã duy nhất trong response tạo, và thay mã còn hiệu lực nếu PARENT cấp mã mới.
    @Post(':familyId/invitations')
    @Header('Cache-Control', 'no-store')
    @ApiOperation({ summary: 'Phát mã mời GUARDIAN dùng trong 15 phút' })
    @ApiCreatedResponse({ type: FamilyInvitationResponseDto })
    @ApiForbiddenResponse({ description: 'FAMILY_PARENT_REQUIRED.' })
    @ApiNotFoundResponse({ description: 'FAMILY_NOT_FOUND.' })
    @ApiConflictResponse({ description: 'FAMILY_GUARDIAN_ALREADY_ASSIGNED.' })
    issueInvitation(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
    ): Promise<FamilyInvitationResponseDto> {
        return this.families.issueInvitation(familyId, user.id);
    }

    // Hạn chế thử theo IP qua throttle Redis có sẵn. Người nhận luôn được cấp GUARDIAN.
    @Post('invitations/accept')
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 8, ttl: 60_000 } })
    @ApiOperation({ summary: 'Nhận lời mời bằng tài khoản đã đăng nhập' })
    @ApiOkResponse({ type: FamilyResponseDto })
    @ApiBadRequestResponse({
        description: 'Body chứa trường lạ hoặc mã sai định dạng.',
    })
    @ApiNotFoundResponse({
        description: 'Mã đúng định dạng nhưng không tồn tại.',
        schema: {
            example: {
                statusCode: 404,
                code: 'FAMILY_INVITATION_NOT_FOUND',
                message: 'Không tìm thấy lời mời.',
            },
        },
    })
    @ApiForbiddenResponse({ description: 'FAMILY_INVITATION_SELF_ACCEPT.' })
    @ApiGoneResponse({
        description:
            'FAMILY_INVITATION_EXPIRED hoặc FAMILY_INVITATION_REVOKED.',
        schema: {
            example: {
                statusCode: 410,
                code: 'FAMILY_INVITATION_EXPIRED',
                message: 'Lời mời đã hết hạn.',
            },
        },
    })
    @ApiConflictResponse({
        description:
            'FAMILY_INVITATION_USED hoặc FAMILY_GUARDIAN_ALREADY_ASSIGNED.',
        schema: {
            example: {
                statusCode: 409,
                code: 'FAMILY_INVITATION_USED',
                message: 'Lời mời đã được sử dụng.',
            },
        },
    })
    @ApiTooManyRequestsResponse({
        description: 'Vượt tám lần thử từ cùng IP trong một phút.',
    })
    acceptInvitation(
        @CurrentUser() user: AuthUser,
        @Body() body: AcceptFamilyInvitationDto,
    ): Promise<FamilyResponseDto> {
        return this.families.acceptInvitation(user.id, body.code);
    }

    // Thu hồi mã chưa dùng bằng ID, giữ mã thô ngoài URL.
    @Delete(':familyId/invitations/:invitationId')
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({ summary: 'Thu hồi lời mời chưa được chấp nhận' })
    @ApiNoContentResponse()
    @ApiForbiddenResponse({ description: 'FAMILY_PARENT_REQUIRED.' })
    @ApiNotFoundResponse({
        description: 'FAMILY_NOT_FOUND hoặc FAMILY_INVITATION_NOT_FOUND.',
    })
    @ApiGoneResponse({ description: 'FAMILY_INVITATION_EXPIRED.' })
    @ApiConflictResponse({ description: 'FAMILY_INVITATION_USED.' })
    revokeInvitation(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
        @Param('invitationId', ParseUUIDPipe) invitationId: string,
    ): Promise<void> {
        return this.families.revokeInvitation(familyId, user.id, invitationId);
    }

    // Thu hồi quyền gia đình của GUARDIAN theo membership ID.
    @Delete(':familyId/members/:membershipId')
    @HttpCode(HttpStatus.NO_CONTENT)
    @ApiOperation({ summary: 'Thu hồi người xác minh khỏi gia đình' })
    @ApiNoContentResponse()
    @ApiForbiddenResponse({ description: 'FAMILY_PARENT_REQUIRED.' })
    @ApiNotFoundResponse({
        description: 'FAMILY_NOT_FOUND hoặc FAMILY_MEMBER_NOT_FOUND.',
    })
    revokeGuardian(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
        @Param('membershipId', ParseUUIDPipe) membershipId: string,
    ): Promise<void> {
        return this.families.revokeGuardian(familyId, user.id, membershipId);
    }

    // Chỉ PARENT được đổi cấu hình dùng cho yêu cầu giao dịch tạo về sau.
    @Patch(':familyId/threshold')
    @ApiOperation({ summary: 'Cập nhật ngưỡng bảo vệ theo đơn vị VND' })
    @ApiOkResponse({ type: FamilyResponseDto })
    @ApiBadRequestResponse({
        description: 'Ngưỡng phải là số nguyên VND từ 500.000 đến 500.000.000.',
    })
    @ApiForbiddenResponse({ description: 'FAMILY_PARENT_REQUIRED.' })
    @ApiNotFoundResponse({ description: 'FAMILY_NOT_FOUND.' })
    updateThreshold(
        @CurrentUser() user: AuthUser,
        @Param('familyId', ParseUUIDPipe) familyId: string,
        @Body() body: UpdateFamilyThresholdDto,
    ): Promise<FamilyResponseDto> {
        return this.families.updateThreshold(
            familyId,
            user.id,
            body.thresholdVnd,
        );
    }
}
