// Hợp đồng Swagger cho thông tin gia đình mà thành viên active được xem.
import { ApiProperty } from '@nestjs/swagger';
import { DEFAULT_FAMILY_THRESHOLD_VND } from '@/modules/family/application/model/family-rules.js';
import type { FamilyRole } from '@/modules/family/application/model/family.types.js';

// Định danh membership dùng cho thu hồi và userId dùng để xác định người xác minh.
export class FamilyMemberDto {
    @ApiProperty({ format: 'uuid' })
    id!: string;

    @ApiProperty({ format: 'uuid' })
    userId!: string;

    @ApiProperty({ example: 'Nguyễn An' })
    displayName!: string;

    @ApiProperty({ enum: ['PARENT', 'GUARDIAN'] })
    role!: FamilyRole;

    @ApiProperty({ type: String, format: 'date-time' })
    joinedAt!: Date;
}

// Danh sách khôi phục phiên chỉ cần định danh, tên gia đình và vai trò hiện tại.
export class FamilySummaryDto {
    @ApiProperty({ format: 'uuid' })
    id!: string;

    @ApiProperty({ example: 'Gia đình An' })
    name!: string;

    @ApiProperty({ enum: ['PARENT', 'GUARDIAN'] })
    viewerRole!: FamilyRole;
}

// Chi tiết bổ sung ngưỡng và tên hiển thị của thành viên đang hoạt động.
export class FamilyResponseDto extends FamilySummaryDto {
    @ApiProperty({ type: 'integer', example: DEFAULT_FAMILY_THRESHOLD_VND })
    thresholdVnd!: number;

    @ApiProperty({ type: () => [FamilyMemberDto] })
    members!: FamilyMemberDto[];
}
