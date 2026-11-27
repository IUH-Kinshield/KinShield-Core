export type CallSession = {
    id: string;
    familyId: string;
    parentUserId: string;
    parentMembershipId: string;
    nextSequence: number;
    history: string[];
    hardExpiresAtMs: number;
};

export type CallAlert = {
    id: string;
    familyId: string;
    sourceUserId: string;
    sourceMembershipId: string;
    guardianMembershipId: string;
    sessionId: string;
    riskScore: number;
    stage: 0 | 1 | 2 | 3 | 4;
    createdAt: Date;
};

export type CallActor = {
    familyId: string;
    userId: string;
    membershipId: string;
};

export type CreateCallAlertInput = Pick<
    CallAlert,
    | 'familyId'
    | 'sourceUserId'
    | 'sourceMembershipId'
    | 'sessionId'
    | 'riskScore'
    | 'stage'
>;

export type CallAlertPage = {
    items: CallAlert[];
    nextCursor: string | null;
};

export type AppendedCallChunk = {
    session: CallSession;
    historyBeforeChunk: string[];
};
