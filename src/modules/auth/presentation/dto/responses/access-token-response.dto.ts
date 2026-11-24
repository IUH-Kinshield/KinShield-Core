// Hợp đồng response khi xoay token; refresh token kế tiếp được đặt trong cookie HttpOnly.
import { ApiProperty } from '@nestjs/swagger';

// Chỉ chứa dữ liệu access token mà frontend cần dùng.
export class AccessTokenResponseDto {
    @ApiProperty({ description: 'New short-lived signed access JWT.' })
    accessToken!: string;

    @ApiProperty({ enum: ['Bearer'] })
    tokenType!: 'Bearer';

    @ApiProperty({
        description: 'Access token lifetime in seconds.',
        example: 900,
    })
    expiresIn!: number;
}
