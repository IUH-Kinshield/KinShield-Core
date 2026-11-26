// Nhận ngưỡng bằng số nguyên VND; điều kiện phạm vi trùng với ràng buộc PostgreSQL.
import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Max, Min } from 'class-validator';
import {
    DEFAULT_FAMILY_THRESHOLD_VND,
    MAX_FAMILY_THRESHOLD_VND,
    MIN_FAMILY_THRESHOLD_VND,
} from '@/modules/family/application/model/family-rules.js';

// Dữ liệu JSON phải chứa giá trị số nguyên trong hai biên cho phép.
export class UpdateFamilyThresholdDto {
    @ApiProperty({
        type: 'integer',
        minimum: MIN_FAMILY_THRESHOLD_VND,
        maximum: MAX_FAMILY_THRESHOLD_VND,
        example: DEFAULT_FAMILY_THRESHOLD_VND,
    })
    @IsInt()
    @Min(MIN_FAMILY_THRESHOLD_VND)
    @Max(MAX_FAMILY_THRESHOLD_VND)
    thresholdVnd!: number;
}
