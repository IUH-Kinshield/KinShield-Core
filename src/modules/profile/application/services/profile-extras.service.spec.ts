import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { UserProfileExtrasEntity } from '@/database/entities/profile/user-profile-extras.entity.js';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';
import type { ProfileExtrasRepository } from '@/modules/profile/application/ports/profile-extras.repository.js';
import { ProfileExtrasService } from '@/modules/profile/application/services/profile-extras.service.js';

const mockUser: AuthUser = {
    id: '11111111-1111-4111-8111-111111111111',
    email: 'lan@kinshield.click',
    displayName: 'Nguyễn Thị Lan',
    emailVerified: true,
    createdAt: '2026-11-28T00:00:00.000Z',
};

describe('ProfileExtrasService', () => {
    it('returns safe default extras when user has not saved a profile record yet', async () => {
        const repo: ProfileExtrasRepository = {
            findByUserId: vi.fn().mockResolvedValue(null),
            save: vi.fn(),
        };
        const service = new ProfileExtrasService(repo);

        const result = await service.getForUser(mockUser);

        expect(result.userId).toBe(mockUser.id);
        expect(result.nickname).toBe('Nguyễn Thị Lan');
        expect(result.avatarPresetId).toBe('shield');
        expect(result.preferences.coSignThresholdVnd).toBe(5_000_000);
    });

    it('rejects unsafe avatar URLs such as javascript: or svg data URLs', async () => {
        const repo: ProfileExtrasRepository = {
            findByUserId: vi.fn().mockResolvedValue(null),
            save: vi.fn(),
        };
        const service = new ProfileExtrasService(repo);

        await expect(
            service.updateForUser(mockUser, {
                avatarDataUrl: 'javascript:alert(1)',
            }),
        ).rejects.toBeInstanceOf(BadRequestException);

        await expect(
            service.updateForUser(mockUser, {
                avatarDataUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
            }),
        ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('persists valid base64 avatar, sanitized emergency contacts, and trusted accounts', async () => {
        const saveMock = vi.fn().mockImplementation(
            async (record: UserProfileExtrasEntity) => record,
        );
        const repo: ProfileExtrasRepository = {
            findByUserId: vi.fn().mockResolvedValue(null),
            save: saveMock,
        };
        const service = new ProfileExtrasService(repo);

        const result = await service.updateForUser(mockUser, {
            nickname: 'Mẹ Lan',
            familyRole: 'Mẹ',
            avatarDataUrl: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
            avatarPresetId: null,
            avatarFrame: 'butter',
            emergencyContacts: [
                {
                    id: 'ec-1',
                    name: 'Con Minh',
                    relation: 'Con trai',
                    phone: '0901 234-567',
                },
            ],
            trustedAccounts: [
                {
                    id: 'ta-1',
                    ownerName: 'Nguyễn Văn Minh',
                    bankName: 'Vietcombank',
                    accountNumber: '0123 456 789',
                    note: 'Tài khoản chính',
                },
            ],
        });

        expect(saveMock).toHaveBeenCalledTimes(1);
        expect(result.nickname).toBe('Mẹ Lan');
        expect(result.avatarFrame).toBe('butter');
        expect(result.emergencyContacts[0]?.phone).toBe('0901234567');
        expect(result.trustedAccounts[0]?.accountNumber).toBe('0123456789');
    });

    it('resets profile extras back to defaults', async () => {
        const saveMock = vi.fn().mockImplementation(
            async (record: UserProfileExtrasEntity) => record,
        );
        const repo: ProfileExtrasRepository = {
            findByUserId: vi.fn(),
            save: saveMock,
        };
        const service = new ProfileExtrasService(repo);

        const result = await service.resetForUser(mockUser);

        expect(saveMock).toHaveBeenCalledTimes(1);
        expect(result.avatarDataUrl).toBeNull();
        expect(result.avatarPresetId).toBe('shield');
        expect(result.emergencyContacts).toEqual([]);
    });
});
