// Hợp đồng HTTP đầu vào gồm reset token và passphrase thay thế.
import { ApiProperty } from '@nestjs/swagger';
import { IsString, Length, MaxLength, MinLength } from 'class-validator';

// Mật khẩu mới theo cùng chính sách passphrase ở đăng ký và đổi mật khẩu.
export class ResetPasswordRequestDto {
    @ApiProperty({ minLength: 43, maxLength: 43, writeOnly: true })
    @IsString()
    @Length(43, 43)
    token!: string;

    @ApiProperty({ minLength: 15, maxLength: 128, writeOnly: true })
    @IsString()
    @MinLength(15)
    @MaxLength(128)
    password!: string;
}
