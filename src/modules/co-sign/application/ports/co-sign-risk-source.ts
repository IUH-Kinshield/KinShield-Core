// Nguồn nội bộ chỉ đọc đánh giá đã hoàn tất và đã gắn với ngữ cảnh do Core xác minh.
export const CO_SIGN_RISK_SOURCE = Symbol('CO_SIGN_RISK_SOURCE');
export const CO_SIGN_RISK_RECORDER = Symbol('CO_SIGN_RISK_RECORDER');
export const CO_SIGN_CALL_RISK_SCORE = 90;

// Danh mục nhận từ nguồn nội bộ. API chỉ công bố lý do Co-Sign HIGH_RISK.
export const CO_SIGN_RISK_REASON_BY_SOURCE = {
    XRAY: 'XRAY_SUSPICIOUS_CONTENT',
    CALL: 'CALL_SOCIAL_ENGINEERING',
} as const;

type RiskSource = keyof typeof CO_SIGN_RISK_REASON_BY_SOURCE;

type CoSignRiskSignalValue = {
    ownerUserId: string;
    score: number;
};

// Tín hiệu cuộc gọi bắt buộc có phiên và gia đình đã xác thực để giới hạn một mã cho mỗi cuộc gọi.
export type CoSignRiskSignal = CoSignRiskSignalValue &
    (
        | { source: 'XRAY'; recipientRef?: string }
        | {
              source: 'CALL';
              familyId: string;
              sessionId: string;
              sessionExpiresAtMs: number;
          }
    );

// Chỉ producer nội bộ được phát mã từ kết quả Core đã nhận. Lỗi nguồn trả null để luồng gốc tiếp tục.
export type CoSignRiskRecorder = {
    record(signal: CoSignRiskSignal): Promise<string | null>;
};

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

// Adapter chỉ trả đánh giá trong đúng phạm vi và bỏ kết quả nếu tra cứu đã bị hủy.
export type CoSignRiskSource = {
    find(
        reference: Readonly<CoSignRiskReference>,
        signal: AbortSignal,
    ): Promise<CoSignRiskAssessment | null>;
};
