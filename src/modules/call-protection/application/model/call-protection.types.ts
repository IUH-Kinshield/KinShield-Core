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

export type AppendedCallChunk = {
    session: CallSession;
    historyBeforeChunk: string[];
};
