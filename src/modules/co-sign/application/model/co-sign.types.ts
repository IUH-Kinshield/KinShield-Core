// Hợp đồng nghiệp vụ dùng chung giữa Core API, luật Co-Sign và adapter dữ liệu.
import type { AuthRealtimeIdentity } from '@/modules/auth/application/ports/auth-realtime-access.js';

export const CO_SIGN_STATUSES = [
    'NOT_REQUIRED',
    'PENDING_REVIEW',
    'APPROVED',
    'BLOCKED',
    'CANCELLED',
    'EXPIRED',
] as const;
export const CO_SIGN_ACTIONS = ['APPROVE', 'BLOCK', 'CANCEL'] as const;
export const CO_SIGN_REASONS = ['AMOUNT_THRESHOLD', 'HIGH_RISK'] as const;

export type CoSignStatus = (typeof CO_SIGN_STATUSES)[number];
export type CoSignAction = (typeof CO_SIGN_ACTIONS)[number];
export type CoSignReason = (typeof CO_SIGN_REASONS)[number];
export type CoSignResolution = Extract<
    CoSignStatus,
    'APPROVED' | 'BLOCKED' | 'CANCELLED' | 'EXPIRED'
>;

export type SimulatedTransfer = {
    transactionId: string;
    amountVnd: number;
    recipientRef: string;
    recipientLabel: string;
    recipientKnown: boolean;
};

export type CreateCoSignInput = SimulatedTransfer & {
    riskAssessmentId?: string;
};

export type CoSignActor = { familyId: string; userId: string };
export type CoSignDecisionActor = CoSignActor & AuthRealtimeIdentity;

export type CoSignView = {
    id: string;
    familyId: string;
    amountVnd: number;
    status: CoSignStatus;
    reasonCodes: CoSignReason[];
    createdAt: Date;
    expiresAt: Date | null;
    decidedAt: Date | null;
    version: number;
    transactionId?: string;
    recipientRef?: string;
    recipientLabel?: string;
    recipientKnown?: boolean;
    thresholdVnd?: number;
    riskScore?: number | null;
    createdBy?: string;
    decidedBy?: string | null;
};

export type CoSignDetail = CoSignView & { serverNow: Date };
export type CoSignPage = {
    items: CoSignView[];
    nextCursor: string | null;
    serverNow: Date;
};

export type CoSignPageQuery = { limit: number; cursor?: string };
