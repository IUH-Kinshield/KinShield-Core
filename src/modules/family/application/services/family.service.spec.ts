// Kiểm tra ngưỡng application và ranh giới hash giữa use case và repository.
import { createHash } from 'node:crypto';
import { FamilyError } from '@/modules/family/application/errors/family.error.js';
import { FAMILY_INVITATION_CODE_PATTERN } from '@/modules/family/application/model/family-rules.js';
import type { FamilySnapshot } from '@/modules/family/application/model/family.types.js';
import type { FamilyRepository } from '@/modules/family/application/ports/family.repository.js';
import { FamilyService } from '@/modules/family/application/services/family.service.js';

const family: FamilySnapshot = {
    id: 'family-id',
    name: 'Gia đình An',
    thresholdVnd: 5_000_000,
    viewerRole: 'PARENT',
    members: [],
};

const repository = {
    create: vi.fn<FamilyRepository['create']>(),
    listForMember: vi.fn<FamilyRepository['listForMember']>(),
    findForMember: vi.fn<FamilyRepository['findForMember']>(),
    issueInvitation: vi.fn<FamilyRepository['issueInvitation']>(),
    acceptInvitation: vi.fn<FamilyRepository['acceptInvitation']>(),
    revokeInvitation: vi.fn<FamilyRepository['revokeInvitation']>(),
    revokeGuardian: vi.fn<FamilyRepository['revokeGuardian']>(),
    updateThreshold: vi.fn<FamilyRepository['updateThreshold']>(),
} satisfies FamilyRepository;

describe('FamilyService', () => {
    const families = new FamilyService(repository, {
        publish: vi.fn(),
        disconnectMembership: vi.fn(),
    });

    beforeEach(() => {
        vi.resetAllMocks();
    });

    // Biên dữ liệu nội bộ không phụ thuộc controller hoặc ValidationPipe.
    it.each([499_999, 500_000_001, -1, 500_000.5, NaN, Infinity])(
        'rejects invalid threshold %s before updating persistence',
        (thresholdVnd) => {
            expect(() =>
                families.updateThreshold(family.id, 'parent', thresholdVnd),
            ).toThrow(new FamilyError('FAMILY_INVALID_THRESHOLD'));
            expect(repository.updateThreshold).not.toHaveBeenCalled();
        },
    );

    // Cả hai biên hợp lệ được chuyển nguyên vẹn sang adapter có kiểm tra role.
    it.each([500_000, 500_000_000])(
        'passes valid threshold %s to persistence',
        async (thresholdVnd) => {
            repository.updateThreshold.mockResolvedValue({
                ...family,
                thresholdVnd,
            });
            await expect(
                families.updateThreshold(family.id, 'parent', thresholdVnd),
            ).resolves.toMatchObject({
                thresholdVnd,
            });
            expect(repository.updateThreshold).toHaveBeenCalledWith(
                family.id,
                'parent',
                thresholdVnd,
            );
        },
    );

    // Chỉ response phát được mang mã thô. Adapter dùng cùng hash khi lưu và khi nhận.
    it('generates distinct one-time codes and only passes their hash to persistence', async () => {
        repository.issueInvitation.mockResolvedValue({
            id: 'invitation-id',
            familyId: family.id,
            expiresAt: new Date(0),
        });
        repository.acceptInvitation.mockResolvedValue({
            ...family,
            viewerRole: 'GUARDIAN',
        });

        const first = await families.issueInvitation(family.id, 'parent');
        const second = await families.issueInvitation(family.id, 'parent');
        expect(first.code).toMatch(FAMILY_INVITATION_CODE_PATTERN);
        expect(second.code).not.toBe(first.code);
        const firstHash = createHash('sha256').update(first.code).digest('hex');
        expect(repository.issueInvitation).toHaveBeenNthCalledWith(
            1,
            family.id,
            'parent',
            firstHash,
        );
        await expect(
            families.acceptInvitation('guardian', first.code),
        ).resolves.toMatchObject({
            viewerRole: 'GUARDIAN',
        });
        expect(repository.acceptInvitation).toHaveBeenCalledWith(
            'guardian',
            firstHash,
        );
    });
});
