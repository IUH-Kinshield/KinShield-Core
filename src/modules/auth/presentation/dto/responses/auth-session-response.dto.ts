// Hợp đồng response đăng ký/đăng nhập/đổi mật khẩu; refresh token chỉ nằm trong cookie HttpOnly.
import { ApiProperty } from '@nestjs/swagger';
import { AuthUserResponseDto } from './auth-user-response.dto.js';

// Frontend giữ access token trong bộ nhớ; refresh token opaque không bao giờ đi vào JSON.
export class AuthSessionResponseDto {
    @ApiProperty({ description: 'Short-lived signed access JWT.' })
    accessToken!: string;

    @ApiProperty({ enum: ['Bearer'] })
    tokenType!: 'Bearer';

    @ApiProperty({
        description: 'Access token lifetime in seconds.',
        example: 900,
    })
    expiresIn!: number;

    @ApiProperty({ type: () => AuthUserResponseDto })
    user!: AuthUserResponseDto;
}
