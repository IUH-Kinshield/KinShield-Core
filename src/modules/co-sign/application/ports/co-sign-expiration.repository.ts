// Biên persistence của tác vụ hết hạn. Scan chỉ trả ứng viên, transaction xác định kết quả.
import type { CoSignUpdate } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';

export const CO_SIGN_EXPIRATION_REPOSITORY = Symbol(
    'CO_SIGN_EXPIRATION_REPOSITORY',
);

export type CoSignExpiryCandidate = { id: string; familyId: string };

export type CoSignExpirationRepository = {
    findDue(limit: number): Promise<CoSignExpiryCandidate[]>;
    expire(candidate: CoSignExpiryCandidate): Promise<CoSignUpdate | null>;
};
