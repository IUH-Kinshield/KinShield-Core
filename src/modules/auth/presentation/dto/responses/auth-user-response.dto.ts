// Trường user công khai trả sau xác thực; password hash và trạng thái riêng tư được loại bỏ.
import { ApiProperty } from '@nestjs/swagger';

// Trả trạng thái xác minh để client hướng dẫn chủ tài khoản trước các luồng cần bảo vệ.
export class AuthUserResponseDto {
    @ApiProperty({ format: 'uuid' })
    id!: string;

    @ApiProperty({ format: 'email' })
    email!: string;

    @ApiProperty({ maxLength: 120 })
    displayName!: string;

    @ApiProperty()
    emailVerified!: boolean;

    @ApiProperty({ type: String, format: 'date-time' })
    createdAt!: string;
}
