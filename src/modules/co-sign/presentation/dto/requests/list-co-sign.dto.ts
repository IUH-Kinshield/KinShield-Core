// Phân trang lịch sử theo cursor ID trong đúng scope của người gọi.
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsUUID, Matches } from 'class-validator';

// Query string chỉ chấp nhận số thập phân 1–50 và cursor UUID đã được phát ở trang trước.
export class ListCoSignDto {
    @ApiPropertyOptional({ type: Number, minimum: 1, maximum: 50, default: 20 })
    @IsOptional()
    @Matches(/^(?:[1-9]|[1-4]\d|50)$/)
    limit?: string;

    @ApiPropertyOptional({ type: String, format: 'uuid' })
    @IsOptional()
    @IsUUID('4')
    cursor?: string;
}
