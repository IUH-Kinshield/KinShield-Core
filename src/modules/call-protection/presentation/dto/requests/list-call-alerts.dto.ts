import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID, Matches } from 'class-validator';

export class ListCallAlertsDto {
    @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 20 })
    @IsOptional()
    @Matches(/^(?:[1-9]|[1-4]\d|50)$/)
    limit?: string;

    @ApiPropertyOptional({ type: String, format: 'uuid' })
    @IsOptional()
    @IsUUID('4')
    cursor?: string;
}
