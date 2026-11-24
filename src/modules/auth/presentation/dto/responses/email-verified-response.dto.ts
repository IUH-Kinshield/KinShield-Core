// Hợp đồng response sau khi tiêu thụ link xác minh email hợp lệ dùng một lần.
import { ApiProperty } from '@nestjs/swagger';

// Nêu rõ kết quả xác minh nhưng không trả mô hình tài khoản qua luồng link công khai.
export class EmailVerifiedResponseDto {
    @ApiProperty({ example: true })
    emailVerified!: true;
}
