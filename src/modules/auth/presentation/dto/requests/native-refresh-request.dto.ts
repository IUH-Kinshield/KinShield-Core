// Hợp đồng JSON dùng refresh token được lưu an toàn trên thiết bị.
import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

// Giới hạn đầu vào theo định dạng token opaque base64url của TokenService.
export class NativeRefreshRequestDto {
    @ApiProperty({ minLength: 43, maxLength: 43, writeOnly: true })
    @IsString()
    @Matches(/^[A-Za-z0-9_-]{43}$/)
    refreshToken!: string;
}
