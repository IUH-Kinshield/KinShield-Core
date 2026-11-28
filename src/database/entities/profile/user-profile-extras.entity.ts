// Bảng lưu hồ sơ phụ, ảnh đại diện, danh bạ khẩn cấp và cài đặt an toàn theo từng tài khoản.
import { Column, Entity, PrimaryColumn } from 'typeorm';

export interface ProfilePreferencesRecord {
    largeTextMode: boolean;
    voiceAlertsEnabled: boolean;
    blockOtpInCalls: boolean;
    coSignAlertEnabled: boolean;
    coSignThresholdVnd: number;
}

export interface EmergencyContactRecord {
    id: string;
    name: string;
    relation: string;
    phone: string;
}

export interface TrustedAccountRecord {
    id: string;
    ownerName: string;
    bankName: string;
    accountNumber: string;
    note: string;
}

export interface SafetyActivityRecord {
    id: string;
    message: string;
    timestamp: string;
}

@Entity({ name: 'user_profile_extras' })
export class UserProfileExtrasEntity {
    @PrimaryColumn({ name: 'user_id', type: 'uuid' })
    userId!: string;

    @Column({ type: 'varchar', length: 120, default: '' })
    nickname!: string;

    @Column({ name: 'family_role', type: 'varchar', length: 32, default: 'Con cái' })
    familyRole!: string;

    @Column({ type: 'varchar', length: 32, default: '' })
    phone!: string;

    @Column({ name: 'safety_note', type: 'varchar', length: 300, default: '' })
    safetyNote!: string;

    @Column({ name: 'avatar_data_url', type: 'text', nullable: true })
    avatarDataUrl!: string | null;

    @Column({ name: 'avatar_preset_id', type: 'varchar', length: 32, nullable: true })
    avatarPresetId!: string | null;

    @Column({ name: 'avatar_frame', type: 'varchar', length: 16, default: 'rose' })
    avatarFrame!: string;

    @Column({ type: 'jsonb' })
    preferences!: ProfilePreferencesRecord;

    @Column({ name: 'emergency_contacts', type: 'jsonb' })
    emergencyContacts!: EmergencyContactRecord[];

    @Column({ name: 'trusted_accounts', type: 'jsonb' })
    trustedAccounts!: TrustedAccountRecord[];

    @Column({ name: 'acknowledged_rule_ids', type: 'text', array: true })
    acknowledgedRuleIds!: string[];

    @Column({ name: 'activity_log', type: 'jsonb' })
    activityLog!: SafetyActivityRecord[];

    @Column({ name: 'updated_at', type: 'timestamptz', precision: 3 })
    updatedAt!: Date;
}
