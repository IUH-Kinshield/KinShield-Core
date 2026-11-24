import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AiClientService } from '../ai-client/ai-client.service.js';
import type { RiskLevel } from '../family/family.types.js';
import { ReportService } from '../report/report.service.js';
import { Tier1ForensicsService } from './tier1-forensics.service.js';
import type { XRayAnalysisResponse } from './xray.types.js';

@Injectable()
export class XRayService {
  constructor(
    private readonly tier1: Tier1ForensicsService,
    private readonly aiClient: AiClientService,
    private readonly reportService: ReportService,
  ) {}

  async scan(params: {
    text?: string;
    url?: string;
    rawQrPayload?: string;
    imageBuffer?: Buffer;
    imageMime?: string;
  }): Promise<XRayAnalysisResponse> {
    // Stage 1: Sub-50ms deterministic forensics + VietQR decoding
    const tier1Result = await this.tier1.analyze({
      text: params.text,
      url: params.url,
      imageBuffer: params.imageBuffer,
      rawQrPayload: params.rawQrPayload,
    });

    // Stage 2: Multi-Agent Vision & VN Scam Taxonomy on kinshield-ai (with safe fallback)
    const imageBase64 = params.imageBuffer
      ? params.imageBuffer.toString('base64')
      : undefined;

    const aiResult = await this.aiClient.analyzeXRay({
      text: params.text,
      url: params.url ?? tier1Result.extractedUrls[0],
      imageBase64,
      imageMime: params.imageMime,
      tier1Signals: tier1Result,
    });

    // Risk Fusion: never downgrade a severe Tier-1 signal (e.g. .apk or brand typosquatting)
    const fusedScore = Math.min(99, Math.max(tier1Result.riskScore, aiResult.risk_score));
    const fusedLevel: RiskLevel =
      fusedScore >= 90
        ? 'LOCKDOWN'
        : fusedScore >= 75
          ? 'BLOCK'
          : fusedScore >= 50
            ? 'WARN'
            : 'SAFE';

    const response: XRayAnalysisResponse = {
      id: `XR-${randomUUID().slice(0, 8).toUpperCase()}`,
      analyzedAt: new Date().toISOString(),
      risk_score: fusedScore,
      level: fusedLevel,
      scam_category: aiResult.scam_category,
      verdict: aiResult.verdict,
      elderly_voice_script: aiResult.elderly_voice_script,
      recommended_actions: aiResult.recommended_actions,
      findings: aiResult.findings,
      tier1: tier1Result,
      engine: aiResult.engine,
    };

    if (fusedScore >= 50) {
      this.reportService.record({
        source: 'XRAY',
        scamCategory: response.scam_category,
        riskScore: response.risk_score,
        level: response.level,
        summary: response.verdict,
        indicators: [
          ...tier1Result.flags,
          ...tier1Result.extractedUrls.map((u) => `URL: ${u}`),
        ].slice(0, 6),
        status: 'DETECTED',
      });
    }

    return response;
  }
}
