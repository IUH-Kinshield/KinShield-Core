// Chỉ trả code lúc phát lời mời thành công cho PARENT.
import { ApiProperty } from '@nestjs/swagger';

// Dữ liệu đi kèm cho phép hiển thị hạn sử dụng và thu hồi lời mời bằng ID.
export class FamilyInvitationResponseDto {
    @ApiProperty({ format: 'uuid' })
    id!: string;

    @ApiProperty({ format: 'uuid' })
    familyId!: string;

    @ApiProperty({ type: String, format: 'date-time' })
    expiresAt!: Date;

    @ApiProperty({
        example: 'a'.repeat(43),
        description: 'Mã dùng một lần, chỉ được trả khi phát lời mời.',
    })
    code!: string;
}
