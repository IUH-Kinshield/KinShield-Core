export const CALL_PROTECTION_REPOSITORY = Symbol(
    'CALL_PROTECTION_REPOSITORY',
);

export type ActiveCallMembership = {
    id: string;
    role: 'PARENT' | 'GUARDIAN';
};

export type CallProtectionRepository = {
    activeMembership(
        familyId: string,
        userId: string,
    ): Promise<ActiveCallMembership | null>;
    assignedGuardian(familyId: string): Promise<{ id: string } | null>;
    isAssignedActiveGuardian(
        familyId: string,
        membershipId: string,
    ): Promise<boolean>;
};
