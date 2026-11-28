// Hợp đồng đầu vào cập nhật hồ sơ phụ & ảnh đại diện cho cả Web và Mobile.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
    ArrayMaxSize,
    IsArray,
    IsBoolean,
    IsIn,
    IsInt,
    IsOptional,
    IsString,
    Max,
    MaxLength,
    Min,
    ValidateNested,
} from 'class-validator';

const FAMILY_ROLES = [
    'Ba',
    'Mẹ',
    'Ông',
    'Bà',
    'Con cái',
    'Người thân',
] as const;

const AVATAR_FRAMES = ['rose', 'butter', 'sage', 'sky'] as const;

const AVATAR_PRESETS = [
    'grandpa',
    'grandma',
    'father',
    'mother',
    'son',
    'daughter',
    'grandchild',
    'shield',
] as const;

export class SafetyPreferencesDto {
    @ApiProperty()
    @IsBoolean()
    largeTextMode!: boolean;

    @ApiProperty()
    @IsBoolean()
    voiceAlertsEnabled!: boolean;

    @ApiProperty()
    @IsBoolean()
    blockOtpInCalls!: boolean;

    @ApiProperty()
    @IsBoolean()
    coSignAlertEnabled!: boolean;

    @ApiProperty({ example: 5000000 })
    @IsInt()
    @Min(500_000)
    @Max(500_000_000)
    coSignThresholdVnd!: number;
}

export class EmergencyContactDto {
    @ApiProperty()
    @IsString()
    @MaxLength(64)
    id!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(80)
    name!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(40)
    relation!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(24)
    phone!: string;
}

export class TrustedAccountDto {
    @ApiProperty()
    @IsString()
    @MaxLength(80)
    id!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(100)
    ownerName!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(80)
    bankName!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(40)
    accountNumber!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(120)
    note!: string;
}

export class SafetyActivityItemDto {
    @ApiProperty()
    @IsString()
    @MaxLength(64)
    id!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(180)
    message!: string;

    @ApiProperty()
    @IsString()
    @MaxLength(40)
    timestamp!: string;
}

export class UpdateProfileExtrasDto {
    @ApiPropertyOptional({ maxLength: 120 })
    @IsOptional()
    @IsString()
    @MaxLength(120)
    nickname?: string;

    @ApiPropertyOptional({ enum: FAMILY_ROLES })
    @IsOptional()
    @IsIn(FAMILY_ROLES)
    familyRole?: (typeof FAMILY_ROLES)[number];

    @ApiPropertyOptional({ maxLength: 32 })
    @IsOptional()
    @IsString()
    @MaxLength(32)
    phone?: string;

    @ApiPropertyOptional({ maxLength: 300 })
    @IsOptional()
    @IsString()
    @MaxLength(300)
    safetyNote?: string;

    @ApiPropertyOptional({
        nullable: true,
        description: 'Ảnh đại diện dạng data:image/*;base64,... hoặc https:// (tối đa ~450KB).',
    })
    @IsOptional()
    @IsString()
    @MaxLength(600_000)
    avatarDataUrl?: string | null;

    @ApiPropertyOptional({ enum: AVATAR_PRESETS, nullable: true })
    @IsOptional()
    @IsIn(AVATAR_PRESETS)
    avatarPresetId?: (typeof AVATAR_PRESETS)[number] | null;

    @ApiPropertyOptional({ enum: AVATAR_FRAMES })
    @IsOptional()
    @IsIn(AVATAR_FRAMES)
    avatarFrame?: (typeof AVATAR_FRAMES)[number];

    @ApiPropertyOptional({ type: SafetyPreferencesDto })
    @IsOptional()
    @ValidateNested()
    @Type(() => SafetyPreferencesDto)
    preferences?: SafetyPreferencesDto;

    @ApiPropertyOptional({ type: [EmergencyContactDto] })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(20)
    @ValidateNested({ each: true })
    @Type(() => EmergencyContactDto)
    emergencyContacts?: EmergencyContactDto[];

    @ApiPropertyOptional({ type: [TrustedAccountDto] })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(30)
    @ValidateNested({ each: true })
    @Type(() => TrustedAccountDto)
    trustedAccounts?: TrustedAccountDto[];

    @ApiPropertyOptional({ type: [String] })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(20)
    @IsString({ each: true })
    acknowledgedRuleIds?: string[];

    @ApiPropertyOptional({ type: [SafetyActivityItemDto] })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(12)
    @ValidateNested({ each: true })
    @Type(() => SafetyActivityItemDto)
    activityLog?: SafetyActivityItemDto[];
}
