export type FamilyRole = 'parent' | 'guardian';
export type RiskLevel = 'SAFE' | 'WARN' | 'BLOCK' | 'LOCKDOWN';
export type RoomStatus = 'MONITORING' | 'LOCKDOWN' | 'BLOCKED_SAFE' | 'APPROVED';

export interface PsychVectors {
  authority: number;
  urgency: number;
  fear: number;
  isolation: number;
  greed: number;
  financial: number;
}

export interface CallAnalysisResult {
  risk_score: number;
  level: RiskLevel;
  kill_chain_stage: number;
  kill_chain_label: string;
  psych_vectors: PsychVectors;
  detected_tactics: string[];
  counter_question: string | null;
  voice_warning_script: string | null;
  engine: string;
}

export interface TranscriptEntry {
  id: string;
  speaker: 'caller' | 'parent';
  text: string;
  timestamp: string;
  riskScore: number;
  level: RiskLevel;
}

export interface PendingTransfer {
  amountVnd: number;
  targetAccount: string;
  recipientName: string;
  isNewRecipient: boolean;
  frozenAt: string;
  coolOffEndsAt: string;
  reason: string;
}

export interface ConnectedMember {
  socketId: string;
  role: FamilyRole;
  name: string;
  joinedAt: string;
}

export interface FamilyRoomState {
  roomId: string;
  status: RoomStatus;
  thresholdVnd: number;
  riskScore: number;
  level: RiskLevel;
  killChainStage: number;
  killChainLabel: string;
  psychVectors: PsychVectors;
  detectedTactics: string[];
  counterQuestion: string | null;
  voiceWarningScript: string | null;
  engine: string;
  transcript: TranscriptEntry[];
  pendingTransfer: PendingTransfer | null;
  members: ConnectedMember[];
  resolutionMessage: string | null;
  updatedAt: string;
}
