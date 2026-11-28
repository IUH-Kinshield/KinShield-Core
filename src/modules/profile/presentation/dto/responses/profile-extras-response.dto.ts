// Hợp đồng phản hồi hồ sơ phụ & ảnh đại diện từ KinShield-Core.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
    EmergencyContactDto,
    SafetyActivityItemDto,
    SafetyPreferencesDto,
    TrustedAccountDto,
} from '@/modules/profile/presentation/dto/requests/update-profile-extras.dto.js';

export class ProfileExtrasResponseDto {
    @ApiProperty()
    userId!: string;

    @ApiProperty()
    nickname!: string;

    @ApiProperty()
    familyRole!: string;

    @ApiProperty()
    phone!: string;

    @ApiProperty()
    safetyNote!: string;

    @ApiPropertyOptional({ nullable: true })
    avatarDataUrl!: string | null;

    @ApiPropertyOptional({ nullable: true })
    avatarPresetId!: string | null;

    @ApiProperty()
    avatarFrame!: string;

    @ApiProperty({ type: SafetyPreferencesDto })
    preferences!: SafetyPreferencesDto;

    @ApiProperty({ type: [EmergencyContactDto] })
    emergencyContacts!: EmergencyContactDto[];

    @ApiProperty({ type: [TrustedAccountDto] })
    trustedAccounts!: TrustedAccountDto[];

    @ApiProperty({ type: [String] })
    acknowledgedRuleIds!: string[];

    @ApiProperty({ type: [SafetyActivityItemDto] })
    activityLog!: SafetyActivityItemDto[];

    @ApiProperty()
    updatedAt!: string;
}
