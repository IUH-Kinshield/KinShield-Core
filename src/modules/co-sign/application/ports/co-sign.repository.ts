// Giao tiếp với kho Co-Sign; việc khóa, đối chiếu membership và audit nằm trong adapter.
import type {
    CoSignAction,
    CoSignActor,
    CoSignDecisionActor,
    CoSignDetail,
    CoSignPage,
    CoSignPageQuery,
    SimulatedTransfer,
} from '@/modules/co-sign/application/model/co-sign.types.js';
import type { VerifiedCoSignRisk } from '@/modules/co-sign/application/risk/co-sign-risk.js';

export const CO_SIGN_REPOSITORY = Symbol('CO_SIGN_REPOSITORY');

export type OpenCoSignRequest = {
    idempotencyKey: string;
    fingerprint: string;
    transfer: SimulatedTransfer;
    // Chỉ gọi khi PARENT có quyền và kho xác nhận đây là lượt tạo mới.
    readRisk?: () => Promise<VerifiedCoSignRisk | null>;
};

export type OpenCoSignResult = { created: boolean; request: CoSignDetail };
export type DecideCoSignResult = {
    request: CoSignDetail;
    changed: boolean;
    conflict?: 'CO_SIGN_ALREADY_RESOLVED' | 'CO_SIGN_EXPIRED';
};

export type CoSignRepository = {
    create(
        actor: CoSignActor,
        input: OpenCoSignRequest,
    ): Promise<OpenCoSignResult>;
    list(actor: CoSignActor, pagination: CoSignPageQuery): Promise<CoSignPage>;
    get(actor: CoSignActor, requestId: string): Promise<CoSignDetail>;
    decide(
        actor: CoSignDecisionActor,
        requestId: string,
        action: CoSignAction,
    ): Promise<DecideCoSignResult>;
};
