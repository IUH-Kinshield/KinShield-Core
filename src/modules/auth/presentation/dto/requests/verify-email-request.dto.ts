// Hợp đồng HTTP đầu vào để xác minh email bằng OTP sáu chữ số đã gửi tới địa chỉ đăng ký.
import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Length, Matches } from 'class-validator';

export class VerifyEmailRequestDto {
    @ApiProperty({ format: 'email', example: 'user@example.com' })
    @IsEmail()
    email!: string;

    @ApiProperty({
        minLength: 6,
        maxLength: 6,
        example: '042781',
        writeOnly: true,
    })
    @IsString()
    @Length(6, 6)
    @Matches(/^\d{6}$/)
    code!: string;
}
