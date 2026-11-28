// Hợp đồng đầu vào của Lớp 1 X-Ray cho cả Mobile và Web.
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

const ALLOWED_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export class AnalyzeXRayDto {
    @ApiPropertyOptional({
        description: 'Nội dung tin nhắn Zalo, SMS hoặc đoạn chữ cần kiểm tra.',
        maxLength: 8000,
    })
    @IsOptional()
    @IsString()
    @MaxLength(8000)
    text?: string;

    @ApiPropertyOptional({
        description: 'Đường dẫn web hoặc tệp tải về cần kiểm tra.',
        maxLength: 2048,
    })
    @IsOptional()
    @IsString()
    @MaxLength(2048)
    url?: string;

    @ApiPropertyOptional({
        description: 'Chuỗi payload VietQR đọc được từ mã QR.',
        maxLength: 1024,
    })
    @IsOptional()
    @IsString()
    @MaxLength(1024)
    vietQrPayload?: string;

    @ApiPropertyOptional({
        description: 'Ảnh biên lai hoặc ảnh chụp màn hình mã hóa base64 (tối đa ~4MB).',
        maxLength: 5_500_000,
    })
    @IsOptional()
    @IsString()
    @MaxLength(5_500_000)
    imageBase64?: string;

    @ApiPropertyOptional({
        description: 'Định dạng MIME của ảnh đính kèm.',
        enum: ALLOWED_IMAGE_MIMES,
    })
    @IsOptional()
    @IsIn(ALLOWED_IMAGE_MIMES)
    imageMime?: (typeof ALLOWED_IMAGE_MIMES)[number];
}
