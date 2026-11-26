// Nhận tên hiển thị khi tạo gia đình. Core cấp vai trò và ngưỡng ban đầu.
import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsString, Length } from 'class-validator';

// Bỏ khoảng trắng hai đầu để tên rỗng không qua được validation.
export class CreateFamilyDto {
    @ApiProperty({ minLength: 1, maxLength: 120, example: 'Gia đình An' })
    @Transform(({ value }: { value: unknown }) =>
        typeof value === 'string' ? value.trim() : value,
    )
    @IsString()
    @Length(1, 120)
    name!: string;
}
