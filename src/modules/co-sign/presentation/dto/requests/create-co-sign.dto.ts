// Dữ liệu tối thiểu cho một giao dịch mô phỏng; điểm rủi ro không thuộc hợp đồng HTTP.
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
    IsBoolean,
    IsInt,
    IsString,
    IsUUID,
    Length,
    Max,
    Min,
} from 'class-validator';
import { MAX_CO_SIGN_AMOUNT_VND } from '@/modules/co-sign/application/co-sign-rules.js';

// Chuẩn hóa UUID về dạng PostgreSQL trả ra để cùng ID giữ chung fingerprint.
function lowercaseUuid(value: unknown): unknown {
    return typeof value === 'string' ? value.toLowerCase() : value;
}

// Chỉ nhận nhãn demo gọn, không có số tài khoản và dữ liệu nguồn rủi ro trong DTO.
export class CreateCoSignDto {
    @ApiProperty({ format: 'uuid', description: 'ID của giao dịch mô phỏng.' })
    @Transform(({ value }) => lowercaseUuid(value))
    @IsUUID('4')
    transactionId!: string;

    @ApiProperty({
        type: 'integer',
        minimum: 1,
        maximum: MAX_CO_SIGN_AMOUNT_VND,
        example: 5_000_000,
    })
    @IsInt()
    @Min(1)
    @Max(MAX_CO_SIGN_AMOUNT_VND)
    amountVnd!: number;

    @ApiProperty({
        format: 'uuid',
        description: 'ID nội bộ của người nhận mô phỏng.',
    })
    @Transform(({ value }) => lowercaseUuid(value))
    @IsUUID('4')
    recipientRef!: string;

    @ApiProperty({ minLength: 1, maxLength: 80, example: 'Người nhận demo' })
    @Transform(({ value }) =>
        typeof value === 'string' ? value.trim().normalize('NFC') : value,
    )
    @IsString()
    @Length(1, 80)
    recipientLabel!: string;

    @ApiProperty({
        example: true,
        description: 'Cờ ngữ cảnh mô phỏng; người nhận quen cũng chịu ngưỡng.',
    })
    @IsBoolean()
    recipientKnown!: boolean;
}
