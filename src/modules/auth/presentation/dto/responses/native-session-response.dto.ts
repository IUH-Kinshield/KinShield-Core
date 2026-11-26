// Hợp đồng JSON riêng cho ứng dụng native có kho lưu trữ bảo mật.
import { ApiProperty } from '@nestjs/swagger';
import { AccessTokenResponseDto } from '@/modules/auth/presentation/dto/responses/access-token-response.dto.js';
import { AuthUserResponseDto } from '@/modules/auth/presentation/dto/responses/auth-user-response.dto.js';

// Client thay cả cặp token sau mỗi lần xoay refresh.
export class NativeTokenResponseDto extends AccessTokenResponseDto {
    @ApiProperty({ description: 'Opaque single-use refresh token.' })
    refreshToken!: string;
}

// Login, register và đổi mật khẩu trả thêm hồ sơ công khai của phiên mới.
export class NativeSessionResponseDto extends NativeTokenResponseDto {
    @ApiProperty({ type: () => AuthUserResponseDto })
    user!: AuthUserResponseDto;
}
