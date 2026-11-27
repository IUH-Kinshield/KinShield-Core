export type CallAnalysis = {
    riskScore: number;
    level: 'SAFE' | 'WARN' | 'BLOCK' | 'LOCKDOWN';
    stage: 0 | 1 | 2 | 3 | 4;
    counterQuestion: string | null;
    voiceWarning: string | null;
};

export type AnalyzeCallInput = {
    sessionId: string;
    transcriptChunk: string;
    history: string[];
};

export const CALL_AI_CLIENT = Symbol('CALL_AI_CLIENT');

export type CallAiClient = {
    analyze(input: Readonly<AnalyzeCallInput>): Promise<CallAnalysis>;
    synthesize(text: string): Promise<Uint8Array>;
};
