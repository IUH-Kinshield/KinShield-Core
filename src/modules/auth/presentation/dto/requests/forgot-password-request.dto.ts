// Hợp đồng HTTP đầu vào xin reset mật khẩu mà không xác nhận tài khoản có tồn tại.
import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, MaxLength } from 'class-validator';

// Email đúng cú pháp luôn được chấp nhận dù có thuộc tài khoản đã đăng ký hay không.
export class ForgotPasswordRequestDto {
    @ApiProperty({ maxLength: 254 })
    @IsEmail()
    @MaxLength(254)
    email!: string;
}
