// Dữ liệu giao dịch mô phỏng và tham chiếu tùy chọn đến đánh giá nội bộ do Core kiểm tra.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
    IsBoolean,
    IsInt,
    IsString,
    IsUUID,
    Length,
    Max,
    Min,
    ValidateIf,
} from 'class-validator';
import { MAX_CO_SIGN_AMOUNT_VND } from '@/modules/co-sign/application/model/co-sign-rules.js';

// Chuẩn hóa UUID về dạng PostgreSQL trả ra để cùng ID giữ chung fingerprint.
function lowercaseUuid(value: unknown): unknown {
    return typeof value === 'string' ? value.toLowerCase() : value;
}

// Chỉ nhận nhãn demo và ID đánh giá. Điểm, lý do và deadline do Core quyết định.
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

    @ApiPropertyOptional({
        format: 'uuid',
        description:
            'ID đánh giá đã hoàn tất. Core chỉ áp dụng khi đánh giá còn hiệu lực và khớp tài khoản, gia đình, giao dịch.',
    })
    @Transform(({ value }) => lowercaseUuid(value))
    // Chỉ bỏ qua kiểm tra khi trường vắng mặt. Giá trị null hoặc khác UUID không hợp lệ.
    @ValidateIf((_, value: unknown) => value !== undefined)
    @IsUUID('4')
    riskAssessmentId?: string;
}
