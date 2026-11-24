// Hợp đồng HTTP đầu vào cho thao tác đổi mật khẩu đã đăng nhập.
import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';

// Mật khẩu hiện tại chỉ được kiểm tra; mật khẩu mới dùng chính sách passphrase dài.
export class ChangePasswordRequestDto {
    @ApiProperty({ maxLength: 1024, writeOnly: true })
    @IsString()
    @IsNotEmpty()
    @MaxLength(1024)
    currentPassword!: string;

    @ApiProperty({ minLength: 15, maxLength: 128, writeOnly: true })
    @IsString()
    @MinLength(15)
    @MaxLength(128)
    newPassword!: string;
}
