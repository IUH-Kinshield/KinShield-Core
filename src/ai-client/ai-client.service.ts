import { Injectable, Logger } from '@nestjs/common';
import type { CallAnalysisResult, RiskLevel } from '../family/family.types.js';

@Injectable()
export class AiClientService {
  private readonly logger = new Logger(AiClientService.name);
  private readonly aiBaseUrl =
    process.env.AI_SERVICE_URL?.replace(/\/$/, '') ?? 'http://127.0.0.1:8000';

  async checkHealth(): Promise<{ reachable: boolean; detail: unknown }> {
    try {
      const res = await fetch(`${this.aiBaseUrl}/health`, {
        signal: AbortSignal.timeout(2500),
      });
      if (!res.ok) {
        return { reachable: false, detail: `HTTP ${res.status}` };
      }
      return { reachable: true, detail: await res.json() };
    } catch (err) {
      return {
        reachable: false,
        detail: err instanceof Error ? err.message : 'unreachable',
      };
    }
  }

  async analyzeCallChunk(
    roomId: string,
    transcriptChunk: string,
    history: string[],
  ): Promise<CallAnalysisResult> {
    try {
      const res = await fetch(`${this.aiBaseUrl}/ai/call-chunk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room_id: roomId,
          transcript_chunk: transcriptChunk,
          history,
        }),
        signal: AbortSignal.timeout(6000),
      });
      if (res.ok) {
        return (await res.json()) as CallAnalysisResult;
      }
      this.logger.warn(`AI service returned HTTP ${res.status}, using local fallback`);
    } catch (err) {
      this.logger.warn(
        `AI service unreachable (${err instanceof Error ? err.message : 'unknown'}), using local Tier-1 fallback`,
      );
    }
    return this.localTier1Fallback(transcriptChunk, history);
  }

  async synthesizeTts(text: string, voice?: string): Promise<Buffer | null> {
    try {
      const res = await fetch(`${this.aiBaseUrl}/ai/tts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, ...(voice ? { voice } : {}) }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      return Buffer.from(arr);
    } catch {
      return null;
    }
  }

  private stripAccents(input: string): string {
    return input
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd');
  }

  private localTier1Fallback(
    transcriptChunk: string,
    history: string[],
  ): CallAnalysisResult {
    const norm = this.stripAccents([...history, transcriptChunk].join(' '));
    const tactics: string[] = [];

    const hasAuthority =
      /(cong an|canh sat|vien kiem sat|trung uy|can bo|ngan hang|nhan vien momo|shipper)/.test(
        norm,
      );
    const hasUrgency =
      /(15 phut|30 phut|10 phut|60 giay|ngay lap tuc|khan cap|gap|phong mo|sap sap nguon)/.test(
        norm,
      );
    const hasFear =
      /(rua tien|khoi to|bat giu|vu an|khoa tai khoan|tu dong tru|tai nan|cap cuu)/.test(
        norm,
      );
    const hasIsolation =
      /(khong duoc ke|khong noi ai|giu bi mat|vu an mat|dung noi cho con|dung goi lai)/.test(
        norm,
      );
    const hasFinancial =
      /(chuyen tien|chuyen khoan|xac minh|tam giu|otp|6 so|mat khau|\.apk|stk|momo)/.test(
        norm,
      );
    const hasGreed = /(trung thuong|hoan tien|hoa hong|viec nhe|nhan qua)/.test(norm);

    const authority = hasAuthority ? 84 : 10;
    const urgency = hasUrgency ? 90 : 10;
    const fear = hasFear ? 90 : 8;
    const isolation = hasIsolation ? 95 : 5;
    const financial = hasFinancial ? 98 : 5;
    const greed = hasGreed ? 80 : 0;

    if (hasAuthority) tactics.push('Mạo danh công an, ngân hàng hoặc nhân viên dịch vụ');
    if (hasUrgency) tactics.push('Hối thúc, bắt làm ngay không cho suy nghĩ');
    if (hasFear) tactics.push('Dọa bị bắt, bị trừ tiền hoặc báo người thân gặp nạn');
    if (hasIsolation) tactics.push('Dặn giữ bí mật, không cho kể với con cái');
    if (hasFinancial) tactics.push('Đòi chuyển tiền, đọc mã OTP hoặc cài ứng dụng lạ');

    let risk = Math.min(
      99,
      Math.round(
        authority * 0.18 +
          urgency * 0.16 +
          fear * 0.16 +
          isolation * 0.22 +
          financial * 0.28 +
          greed * 0.1,
      ),
    );
    if (hasFinancial && (hasIsolation || hasFear || hasUrgency)) {
      risk = Math.max(risk, 95);
    } else if (hasIsolation && (hasAuthority || hasFear)) {
      risk = Math.max(risk, 72);
    }

    const stage = hasFinancial
      ? 4
      : hasIsolation
        ? 3
        : hasFear || hasUrgency
          ? 2
          : hasAuthority || hasGreed
            ? 1
            : 0;

    const labels = [
      'Hội thoại bình thường',
      'Bước 1: Mạo danh để tạo lòng tin',
      'Bước 2: Dọa nạt và hối thúc',
      'Bước 3: Dặn giữ bí mật, không cho kể với ai',
      'Bước 4: Đòi tiền hoặc mã OTP',
    ];

    const level: RiskLevel =
      risk >= 90 ? 'LOCKDOWN' : risk >= 75 ? 'BLOCK' : risk >= 55 ? 'WARN' : 'SAFE';

    return {
      risk_score: risk,
      level,
      kill_chain_stage: stage,
      kill_chain_label: labels[stage],
      psych_vectors: { authority, urgency, fear, isolation, greed, financial },
      detected_tactics: tactics,
      counter_question:
        risk >= 55
          ? 'Nói lại: “Anh cho tôi xin tên và số điện thoại cơ quan. Tôi hỏi con tôi trước rồi sẽ gọi lại.”'
          : null,
      voice_warning_script:
        risk >= 75
          ? 'Cô chú dừng lại một chút nhé. Cuộc gọi này rất giống lừa đảo, cô chú đừng chuyển tiền và đừng đọc mã OTP cho ai cả.'
          : null,
      engine: 'nest-tier1-fallback',
    };
  }
}
