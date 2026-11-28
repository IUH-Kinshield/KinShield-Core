// HTTP client gọi sang KinShield-AI (`POST /ai/xray`) với timeout rõ ràng và chuẩn hóa camelCase.
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type {
    XRayAgentFindingDto,
    XRayAnalysisResponseDto,
    XRayRiskLevel,
    XRayTier1SignalsDto,
} from '@/modules/xray/presentation/dto/responses/xray-response.dto.js';

interface AiXRayPayload {
    text?: string;
    url?: string;
    image_base64?: string;
    image_mime?: string;
    tier1_signals: XRayTier1SignalsDto;
}

interface RawAiXRayResponse {
    risk_score?: number;
    level?: string;
    scam_category?: string;
    verdict?: string;
    elderly_voice_script?: string;
    recommended_actions?: string[];
    findings?: XRayAgentFindingDto[];
    forensics?: Record<string, unknown> | null;
    matched_patterns?: Record<string, unknown>[];
    engine?: string;
}

const VALID_LEVELS = new Set<XRayRiskLevel>(['SAFE', 'WARN', 'BLOCK', 'LOCKDOWN']);

@Injectable()
export class KinShieldAiXRayClient {
    private readonly logger = new Logger(KinShieldAiXRayClient.name);

    constructor(private readonly config: ConfigService) {}

    async analyze(
        payload: AiXRayPayload,
    ): Promise<XRayAnalysisResponseDto | null> {
        const baseUrl = (
            this.config.get<string>('AI_SERVICE_URL') ?? 'http://localhost:8000'
        )
            .trim()
            .replace(/\/+$/, '')
            .replace(/\/(ai|api)$/i, '');
        const timeoutMs = Number(
            this.config.get<string>('AI_SERVICE_TIMEOUT_MS') ?? '15000',
        );

        try {
            const response = await fetch(`${baseUrl}/ai/xray`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
                signal: AbortSignal.timeout(timeoutMs),
            });

            if (!response.ok) {
                this.logger.warn(
                    `KinShield-AI /ai/xray returned HTTP ${response.status}`,
                );
                return null;
            }

            const raw = (await response.json()) as RawAiXRayResponse;
            const riskScore = Math.max(
                0,
                Math.min(100, Math.round(Number(raw.risk_score ?? 0))),
            );
            const rawLevel = raw.level as XRayRiskLevel | undefined;
            const level: XRayRiskLevel =
                rawLevel && VALID_LEVELS.has(rawLevel)
                    ? rawLevel
                    : riskScore >= 90
                      ? 'LOCKDOWN'
                      : riskScore >= 75
                        ? 'BLOCK'
                        : riskScore >= 50
                          ? 'WARN'
                          : 'SAFE';

            return {
                riskScore,
                level,
                scamCategory: raw.scam_category ?? 'Phân tích X-Ray',
                verdict: raw.verdict ?? 'Đã hoàn tất phân tích nội dung.',
                elderlyVoiceScript:
                    raw.elderly_voice_script ??
                    'Cô chú hãy kiểm tra kỹ trước khi chuyển khoản nhé.',
                recommendedActions: Array.isArray(raw.recommended_actions)
                    ? raw.recommended_actions
                    : [],
                findings: Array.isArray(raw.findings) ? raw.findings : [],
                tier1Signals: payload.tier1_signals,
                forensics: raw.forensics ?? null,
                matchedPatterns: Array.isArray(raw.matched_patterns)
                    ? raw.matched_patterns
                    : [],
                engine: raw.engine ?? 'kinshield-ai',
                analyzedAt: new Date().toISOString(),
            };
        } catch (error) {
            const message =
                error instanceof Error ? error.message : 'Unknown error';
            this.logger.warn(
                `KinShield-AI unreachable, falling back to Core Tier-1: ${message}`,
            );
            return null;
        }
    }
}
