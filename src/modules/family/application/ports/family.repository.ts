// Port cho các thao tác gia đình. Adapter phải đọc quyền và cập nhật dưới cùng transaction khi ghi.
import type { CoSignUpdate } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import type {
    FamilyInvitationInfo,
    FamilySnapshot,
    FamilySummary,
} from '@/modules/family/application/model/family.types.js';

export const FAMILY_REPOSITORY = Symbol('FAMILY_REPOSITORY');

export type FamilyRepository = {
    create(userId: string, name: string): Promise<FamilySnapshot>;
    listForMember(userId: string): Promise<FamilySummary[]>;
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
    ): Promise<CoSignUpdate[]>;
    updateThreshold(
        familyId: string,
        userId: string,
        thresholdVnd: number,
    ): Promise<FamilySnapshot>;
};
