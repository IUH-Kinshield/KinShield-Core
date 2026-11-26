// Dữ liệu gia đình được chia sẻ qua application port, chỉ chứa các trường cần cho Phase 02.
export type FamilyRole = 'PARENT' | 'GUARDIAN';

export type FamilyMember = {
    id: string;
    userId: string;
    displayName: string;
    role: FamilyRole;
    joinedAt: Date;
};

export type FamilySnapshot = {
    id: string;
    name: string;
    thresholdVnd: number;
    viewerRole: FamilyRole;
    members: FamilyMember[];
};

export type FamilySummary = Pick<FamilySnapshot, 'id' | 'name' | 'viewerRole'>;

export type FamilyInvitationInfo = {
    id: string;
    familyId: string;
    expiresAt: Date;
};

export type IssuedFamilyInvitation = FamilyInvitationInfo & { code: string };
