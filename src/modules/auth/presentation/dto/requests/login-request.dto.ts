// Hợp đồng HTTP đầu vào để đăng nhập; mật khẩu cũ không bị áp quy tắc tối thiểu mới.
import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsNotEmpty, IsString, MaxLength } from 'class-validator';

// Giới hạn dữ liệu gửi lên nhưng vẫn cho phép dùng password hợp lệ đã tạo từ trước.
export class LoginRequestDto {
    @ApiProperty({ maxLength: 254 })
    @IsEmail()
    @MaxLength(254)
    email!: string;

    @ApiProperty({ maxLength: 1024, writeOnly: true })
    @IsString()
    @IsNotEmpty()
    @MaxLength(1024)
    password!: string;
}
