// Quyết định chỉ chứa thao tác; mọi dữ liệu giao dịch đến từ snapshot đang được xem.
import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';
import {
    CO_SIGN_ACTIONS,
    type CoSignAction,
} from '@/modules/co-sign/application/model/co-sign.types.js';

// ValidationPipe chung từ chối các trường thừa như amountVnd và vai trò.
export class DecideCoSignDto {
    @ApiProperty({ enum: [...CO_SIGN_ACTIONS], example: 'APPROVE' })
    @IsIn([...CO_SIGN_ACTIONS])
    action!: CoSignAction;
}
