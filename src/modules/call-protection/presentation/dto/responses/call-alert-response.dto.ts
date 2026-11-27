import { ApiProperty } from '@nestjs/swagger';

export class CallAlertResponseDto {
    @ApiProperty({ format: 'uuid' })
    alertId!: string;

    @ApiProperty({ type: 'integer', minimum: 90, maximum: 100 })
    riskScore!: number;

    @ApiProperty({ type: 'integer', minimum: 0, maximum: 4 })
    stage!: number;

    @ApiProperty({ type: String, format: 'date-time' })
    createdAt!: Date;
}

export class CallAlertPageResponseDto {
    @ApiProperty({ type: [CallAlertResponseDto] })
    items!: CallAlertResponseDto[];

    @ApiProperty({ type: String, format: 'uuid', nullable: true })
    nextCursor!: string | null;
}
