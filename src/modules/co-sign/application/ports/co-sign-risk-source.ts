// Điểm rủi ro chỉ đến từ nguồn nội bộ gắn đúng family và giao dịch mô phỏng.
export const CO_SIGN_RISK_SOURCE = Symbol('CO_SIGN_RISK_SOURCE');

export type CoSignRiskSource = {
    scoreFor(familyId: string, transactionId: string): number | null;
};
