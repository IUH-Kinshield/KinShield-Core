// Hợp đồng Swagger cho thông tin gia đình mà thành viên active được xem.
import { ApiProperty } from '@nestjs/swagger';
import { DEFAULT_FAMILY_THRESHOLD_VND } from '@/modules/family/application/family-rules.js';
import type { FamilyRole } from '@/modules/family/application/family.types.js';

// Định danh membership dùng cho thu hồi và userId dùng để xác định người xác minh.
export class FamilyMemberDto {
    @ApiProperty({ format: 'uuid' })
    id!: string;

    @ApiProperty({ format: 'uuid' })
    userId!: string;

    @ApiProperty({ enum: ['PARENT', 'GUARDIAN'] })
    role!: FamilyRole;

    @ApiProperty({ type: String, format: 'date-time' })
    joinedAt!: Date;
}

// Chỉ công bố vai trò người gọi, ngưỡng và danh sách thành viên hiện tại.
export class FamilyResponseDto {
    @ApiProperty({ format: 'uuid' })
    id!: string;

    @ApiProperty({ example: 'Gia đình An' })
    name!: string;

    @ApiProperty({ type: 'integer', example: DEFAULT_FAMILY_THRESHOLD_VND })
    thresholdVnd!: number;

    @ApiProperty({ enum: ['PARENT', 'GUARDIAN'] })
    viewerRole!: FamilyRole;

    @ApiProperty({ type: () => [FamilyMemberDto] })
    members!: FamilyMemberDto[];
}
