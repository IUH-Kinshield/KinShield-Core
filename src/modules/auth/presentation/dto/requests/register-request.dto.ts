// Hợp đồng HTTP đầu vào để tạo tài khoản và đăng nhập ngay.
import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, MaxLength, MinLength } from 'class-validator';

// Đăng ký chấp nhận passphrase dài mà không ép người dùng dùng đủ nhóm ký tự.
export class RegisterRequestDto {
    @ApiProperty({ maxLength: 254 })
    @IsEmail()
    @MaxLength(254)
    email!: string;

    @ApiProperty({ minLength: 1, maxLength: 120 })
    @IsString()
    @MinLength(1)
    @MaxLength(120)
    displayName!: string;

    @ApiProperty({ minLength: 15, maxLength: 128, writeOnly: true })
    @IsString()
    @MinLength(15)
    @MaxLength(128)
    password!: string;
}
