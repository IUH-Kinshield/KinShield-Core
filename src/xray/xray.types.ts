import type { RiskLevel } from '../family/family.types.js';

export interface VietQrInfo {
  rawPayload: string;
  isVietQr: boolean;
  bankBin: string | null;
  bankName: string | null;
  accountNumber: string | null;
  amountVnd: number | null;
  description: string | null;
  embeddedUrl: string | null;
}

export interface Tier1SignalResult {
  latencyMs: number;
  riskScore: number;
  extractedUrls: string[];
  flags: string[];
  signals: {
    hasApk: boolean;
    hasShortLink: boolean;
    hasRiskyTld: boolean;
    typosquattingTarget: string | null;
    isOfficialDomain: boolean;
    usesHttps: boolean | null;
    dnsResolved: boolean | null;
  };
  vietQr: VietQrInfo | null;
}

export interface AgentFinding {
  agent: string;
  status: string;
  score: number;
  detail: string;
}

export interface XRayAnalysisResponse {
  id: string;
  analyzedAt: string;
  risk_score: number;
  level: RiskLevel;
  scam_category: string;
  verdict: string;
  elderly_voice_script: string;
  recommended_actions: string[];
  findings: AgentFinding[];
  tier1: Tier1SignalResult;
  engine: string;
}

export interface IncidentReport {
  id: string;
  source: 'XRAY' | 'FAMILY_CALL';
  createdAt: string;
  roomId?: string;
  scamCategory: string;
  riskScore: number;
  level: RiskLevel;
  summary: string;
  indicators: string[];
  amountProtectedVnd?: number;
  status: 'DETECTED' | 'BLOCKED_SAFE' | 'ESCALATED_TO_GUARDIAN';
}
