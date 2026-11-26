// Mã mời nhạy cảm được nhận trong JSON body để không xuất hiện trong URL.
import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import { FAMILY_INVITATION_CODE_PATTERN } from '@/modules/family/application/model/family-rules.js';

// Mã là chuỗi base64url do Core phát. Danh tính và role không nhận từ client.
export class AcceptFamilyInvitationDto {
    @ApiProperty({
        minLength: 43,
        maxLength: 43,
        writeOnly: true,
        example: 'a'.repeat(43),
    })
    @IsString()
    @Matches(FAMILY_INVITATION_CODE_PATTERN)
    code!: string;
}
