// Port cho các thao tác gia đình. Adapter phải đọc quyền và cập nhật dưới cùng transaction khi ghi.
import type {
    FamilyInvitationInfo,
    FamilySnapshot,
} from '@/modules/family/application/family.types.js';

export const FAMILY_REPOSITORY = Symbol('FAMILY_REPOSITORY');

export type FamilyRepository = {
    create(userId: string, name: string): Promise<FamilySnapshot>;
    findForMember(familyId: string, userId: string): Promise<FamilySnapshot>;
    issueInvitation(
        familyId: string,
        userId: string,
        codeHash: string,
    ): Promise<FamilyInvitationInfo>;
    acceptInvitation(userId: string, codeHash: string): Promise<FamilySnapshot>;
    revokeInvitation(
        familyId: string,
        userId: string,
        invitationId: string,
    ): Promise<void>;
    revokeGuardian(
        familyId: string,
        userId: string,
        membershipId: string,
    ): Promise<void>;
    updateThreshold(
        familyId: string,
        userId: string,
        thresholdVnd: number,
    ): Promise<FamilySnapshot>;
};
