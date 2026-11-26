// Nguồn nội bộ chỉ đọc đánh giá đã hoàn tất và đã gắn với ngữ cảnh do Core xác minh.
export const CO_SIGN_RISK_SOURCE = Symbol('CO_SIGN_RISK_SOURCE');

// Danh mục nhận từ nguồn nội bộ. API chỉ công bố lý do Co-Sign HIGH_RISK.
export const CO_SIGN_RISK_REASON_BY_SOURCE = {
    XRAY: 'XRAY_SUSPICIOUS_CONTENT',
    CALL: 'CALL_SOCIAL_ENGINEERING',
} as const;

type RiskSource = keyof typeof CO_SIGN_RISK_REASON_BY_SOURCE;

export type CoSignRiskReference = {
    assessmentId: string;
    ownerUserId: string;
    familyId: string;
    transactionId: string;
    recipientRef: string;
};

export type CoSignRiskAssessment = Omit<CoSignRiskReference, 'recipientRef'> & {
    source: RiskSource;
    reasonCode: (typeof CO_SIGN_RISK_REASON_BY_SOURCE)[RiskSource];
    score: number;
    issuedAt: Date;
    validUntil: Date;
    recipientRef?: string;
};

// Adapter phải tôn trọng tín hiệu hủy và chỉ lấy kết quả sẵn có trong đúng phạm vi tra cứu.
export type CoSignRiskSource = {
    find(
        reference: Readonly<CoSignRiskReference>,
        signal: AbortSignal,
    ): Promise<CoSignRiskAssessment | null>;
};
