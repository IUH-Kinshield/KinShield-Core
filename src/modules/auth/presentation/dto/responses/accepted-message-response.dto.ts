// Hợp đồng response tổng quát dùng ở nơi không được tiết lộ tài khoản có tồn tại.
import { ApiProperty } from '@nestjs/swagger';

// Email đã đăng ký và chưa đăng ký đều nhận cùng một thông báo.
export class AcceptedMessageResponseDto {
    @ApiProperty({
        example:
            'If the account exists, instructions will be sent to its email address.',
    })
    message!: string;
}
