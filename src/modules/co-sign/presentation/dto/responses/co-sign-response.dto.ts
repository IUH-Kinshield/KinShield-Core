// Swagger mô tả các trường chung và các trường chỉ có trong response của PARENT.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
    CO_SIGN_REASONS,
    CO_SIGN_STATUSES,
    type CoSignReason,
    type CoSignStatus,
} from '@/modules/co-sign/application/model/co-sign.types.js';

// Trường tùy chọn có nhãn PARENT là dữ liệu riêng, adapter lọc trước khi serialize.
export class CoSignResponseDto {
    @ApiProperty({ format: 'uuid' })
    id!: string;

    @ApiProperty({ format: 'uuid' })
    familyId!: string;

    @ApiProperty({ type: 'integer', example: 5_000_000 })
    amountVnd!: number;

    @ApiProperty({ enum: [...CO_SIGN_STATUSES], example: 'PENDING_REVIEW' })
    status!: CoSignStatus;

    @ApiProperty({
        enum: [...CO_SIGN_REASONS],
        isArray: true,
        example: ['AMOUNT_THRESHOLD'],
    })
    reasonCodes!: CoSignReason[];

    @ApiProperty({ type: String, format: 'date-time' })
    createdAt!: Date;

    @ApiProperty({
        type: String,
        format: 'date-time',
        nullable: true,
        description: 'Mốc hết hạn bao gồm chính thời điểm này.',
    })
    expiresAt!: Date | null;

    @ApiProperty({ type: String, format: 'date-time', nullable: true })
    decidedAt!: Date | null;

    @ApiProperty({ type: 'integer', example: 1 })
    version!: number;

    @ApiPropertyOptional({ format: 'uuid', description: 'Chỉ PARENT.' })
    transactionId?: string;

    @ApiPropertyOptional({ format: 'uuid', description: 'Chỉ PARENT.' })
    recipientRef?: string;

    @ApiPropertyOptional({ description: 'Chỉ PARENT.' })
    recipientLabel?: string;

    @ApiPropertyOptional({ description: 'Chỉ PARENT.' })
    recipientKnown?: boolean;

    @ApiPropertyOptional({
        type: 'integer',
        description: 'Ngưỡng tại lúc tạo, chỉ PARENT.',
    })
    thresholdVnd?: number;

    @ApiPropertyOptional({
        type: 'integer',
        nullable: true,
        description: 'Chỉ PARENT.',
    })
    riskScore?: number | null;

    @ApiPropertyOptional({ format: 'uuid', description: 'Chỉ PARENT.' })
    createdBy?: string;

    @ApiPropertyOptional({
        type: String,
        format: 'uuid',
        nullable: true,
        description: 'Chỉ PARENT.',
    })
    decidedBy?: string | null;
}

// Giờ PostgreSQL để client so deadline với mốc server.
export class CoSignDetailDto extends CoSignResponseDto {
    @ApiProperty({ type: String, format: 'date-time' })
    serverNow!: Date;
}

// Danh sách dùng một giờ server chung cho mọi item và cursor ổn định.
export class CoSignPageDto {
    @ApiProperty({ type: [CoSignResponseDto] })
    items!: CoSignResponseDto[];

    @ApiProperty({ type: String, format: 'uuid', nullable: true })
    nextCursor!: string | null;

    @ApiProperty({ type: String, format: 'date-time' })
    serverNow!: Date;
}

// current chỉ xuất hiện khi người gọi đã có quyền đọc yêu cầu bị xung đột.
export class CoSignErrorDto {
    @ApiProperty({ type: 'integer', example: 409 })
    statusCode!: number;

    @ApiProperty({ example: 'CO_SIGN_ALREADY_RESOLVED' })
    code!: string;

    @ApiProperty({ example: 'Yêu cầu đã có kết quả cuối.' })
    message!: string;

    @ApiPropertyOptional({ type: CoSignDetailDto })
    current?: CoSignDetailDto;
}
