// Use case đọc, cập nhật và khôi phục hồ sơ phụ + ảnh đại diện cho tài khoản hiện tại.
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { UserProfileExtrasEntity } from '@/database/entities/profile/user-profile-extras.entity.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import {
    PROFILE_EXTRAS_REPOSITORY,
    type ProfileExtrasRepository,
} from '@/modules/profile/application/ports/profile-extras.repository.js';
import type { UpdateProfileExtrasDto } from '@/modules/profile/presentation/dto/requests/update-profile-extras.dto.js';
import type { ProfileExtrasResponseDto } from '@/modules/profile/presentation/dto/responses/profile-extras-response.dto.js';

const SAFE_AVATAR_DATA_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const SAFE_AVATAR_HTTPS_RE = /^https:\/\/[^\s]+$/i;

function buildDefaultEntity(user: AuthUser): UserProfileExtrasEntity {
    const entity = new UserProfileExtrasEntity();
    entity.userId = user.id;
    entity.nickname = user.displayName;
    entity.familyRole = 'Con cái';
    entity.phone = '';
    entity.safetyNote =
        'Luôn gọi xác minh với người thân trước khi chuyển khoản lớn.';
    entity.avatarDataUrl = null;
    entity.avatarPresetId = 'shield';
    entity.avatarFrame = 'rose';
    entity.preferences = {
        largeTextMode: false,
        voiceAlertsEnabled: true,
        blockOtpInCalls: true,
        coSignAlertEnabled: true,
        coSignThresholdVnd: 5_000_000,
    };
    entity.emergencyContacts = [];
    entity.trustedAccounts = [];
    entity.acknowledgedRuleIds = [];
    entity.activityLog = [];
    entity.updatedAt = new Date();
    return entity;
}

function toResponse(entity: UserProfileExtrasEntity): ProfileExtrasResponseDto {
    return {
        userId: entity.userId,
        nickname: entity.nickname,
        familyRole: entity.familyRole,
        phone: entity.phone,
        safetyNote: entity.safetyNote,
        avatarDataUrl: entity.avatarDataUrl,
        avatarPresetId: entity.avatarPresetId,
        avatarFrame: entity.avatarFrame,
        preferences: entity.preferences,
        emergencyContacts: entity.emergencyContacts,
        trustedAccounts: entity.trustedAccounts,
        acknowledgedRuleIds: entity.acknowledgedRuleIds,
        activityLog: entity.activityLog,
        updatedAt: entity.updatedAt.toISOString(),
    };
}

@Injectable()
export class ProfileExtrasService {
    constructor(
        @Inject(PROFILE_EXTRAS_REPOSITORY)
        private readonly repository: ProfileExtrasRepository,
    ) {}

    async getForUser(user: AuthUser): Promise<ProfileExtrasResponseDto> {
        const existing = await this.repository.findByUserId(user.id);
        return toResponse(existing ?? buildDefaultEntity(user));
    }

    async updateForUser(
        user: AuthUser,
        input: UpdateProfileExtrasDto,
    ): Promise<ProfileExtrasResponseDto> {
        const current =
            (await this.repository.findByUserId(user.id)) ??
            buildDefaultEntity(user);

        if (input.avatarDataUrl !== undefined && input.avatarDataUrl !== null) {
            const trimmed = input.avatarDataUrl.trim();
            if (
                trimmed.length > 0 &&
                !SAFE_AVATAR_DATA_RE.test(trimmed) &&
                !SAFE_AVATAR_HTTPS_RE.test(trimmed)
            ) {
                throw new BadRequestException(
                    'Ảnh đại diện phải là data:image/(jpeg|png|webp);base64 hoặc đường dẫn HTTPS hợp lệ.',
                );
            }
            current.avatarDataUrl = trimmed.length > 0 ? trimmed : null;
        } else if (input.avatarDataUrl === null) {
            current.avatarDataUrl = null;
        }

        if (input.nickname !== undefined) {
            current.nickname = input.nickname.trim() || user.displayName;
        }
        if (input.familyRole !== undefined) {
            current.familyRole = input.familyRole;
        }
        if (input.phone !== undefined) {
            current.phone = input.phone.trim();
        }
        if (input.safetyNote !== undefined) {
            current.safetyNote = input.safetyNote.trim();
        }
        if (input.avatarPresetId !== undefined) {
            current.avatarPresetId = input.avatarPresetId;
        }
        if (input.avatarFrame !== undefined) {
            current.avatarFrame = input.avatarFrame;
        }
        if (input.preferences !== undefined) {
            current.preferences = {
                largeTextMode: input.preferences.largeTextMode,
                voiceAlertsEnabled: input.preferences.voiceAlertsEnabled,
                blockOtpInCalls: input.preferences.blockOtpInCalls,
                coSignAlertEnabled: input.preferences.coSignAlertEnabled,
                coSignThresholdVnd: input.preferences.coSignThresholdVnd,
            };
        }
        if (input.emergencyContacts !== undefined) {
            current.emergencyContacts = input.emergencyContacts.map((c) => ({
                id: c.id.trim(),
                name: c.name.trim(),
                relation: c.relation.trim(),
                phone: c.phone.replace(/[^\d+]/g, '').slice(0, 15),
            }));
        }
        if (input.trustedAccounts !== undefined) {
            current.trustedAccounts = input.trustedAccounts.map((a) => ({
                id: a.id.trim(),
                ownerName: a.ownerName.trim(),
                bankName: a.bankName.trim(),
                accountNumber: a.accountNumber.replace(/\s+/g, ''),
                note: a.note.trim(),
            }));
        }
        if (input.acknowledgedRuleIds !== undefined) {
            current.acknowledgedRuleIds = Array.from(
                new Set(input.acknowledgedRuleIds.map((id) => id.trim()).filter(Boolean)),
            );
        }
        if (input.activityLog !== undefined) {
            current.activityLog = input.activityLog.slice(0, 12);
        }
        current.updatedAt = new Date();

        const saved = await this.repository.save(current);
        return toResponse(saved);
    }

    async resetForUser(user: AuthUser): Promise<ProfileExtrasResponseDto> {
        const fresh = buildDefaultEntity(user);
        const saved = await this.repository.save(fresh);
        return toResponse(saved);
    }
}
