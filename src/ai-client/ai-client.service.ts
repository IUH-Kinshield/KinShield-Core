import { Injectable, Logger } from '@nestjs/common';
import type { CallAnalysisResult, RiskLevel } from '../family/family.types.js';
import type {
  AgentFinding,
  Tier1SignalResult,
} from '../xray/xray.types.js';

export interface AiXRayPayload {
  risk_score: number;
  level: RiskLevel;
  scam_category: string;
  verdict: string;
  elderly_voice_script: string;
  recommended_actions: string[];
  findings: AgentFinding[];
  engine: string;
}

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

  async analyzeXRay(params: {
    text?: string;
    url?: string;
    imageBase64?: string;
    imageMime?: string;
    tier1Signals: Tier1SignalResult;
  }): Promise<AiXRayPayload> {
    try {
      const res = await fetch(`${this.aiBaseUrl}/ai/xray`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: params.text,
          url: params.url,
          image_base64: params.imageBase64,
          image_mime: params.imageMime,
          tier1_signals: params.tier1Signals,
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (res.ok) {
        return (await res.json()) as AiXRayPayload;
      }
      this.logger.warn(`AI X-Ray returned HTTP ${res.status}, using local fallback`);
    } catch (err) {
      this.logger.warn(
        `AI X-Ray unreachable (${err instanceof Error ? err.message : 'unknown'}), using local Tier-1 fallback`,
      );
    }
    return this.localXRayFallback(params.text, params.url, params.tier1Signals);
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

  private localXRayFallback(
    text: string | undefined,
    url: string | undefined,
    tier1: Tier1SignalResult,
  ): AiXRayPayload {
    const norm = this.stripAccents(`${text ?? ''} ${url ?? ''}`);
    const hasOtp = /(otp|mat khau|6 so|ma pin)/.test(norm);
    const hasBill = /(bien lai|bill|chua noi tien|giao hang gap|photoshop)/.test(norm);
    const hasCoercion = /(khong duoc ke|15 phut|khoa tai khoan|truoc 21h|khan cap)/.test(norm);

    const psychScore = hasOtp || hasCoercion ? 90 : hasBill ? 88 : 15;
    const riskScore = Math.min(99, Math.max(tier1.riskScore, psychScore));
    const level: RiskLevel =
      riskScore >= 90
        ? 'LOCKDOWN'
        : riskScore >= 75
          ? 'BLOCK'
          : riskScore >= 50
            ? 'WARN'
            : 'SAFE';

    const category = tier1.signals.hasApk
      ? 'Giả mạo Dịch vụ công / Tải file .APK'
      : tier1.signals.typosquattingTarget
        ? `Giả mạo thương hiệu ${tier1.signals.typosquattingTarget.toUpperCase()}`
        : hasBill
          ? 'Nghi vấn Bill chuyển khoản giả'
          : hasOtp
            ? 'Chiếm đoạt mã OTP / Mật khẩu'
            : 'Nội dung an toàn';

    return {
      risk_score: riskScore,
      level,
      scam_category: category,
      verdict:
        riskScore >= 75
          ? `Phát hiện nguy cơ lừa đảo cao: ${category}`
          : riskScore >= 50
            ? `Cần kiểm tra kỹ: ${category}`
            : 'Chưa phát hiện dấu hiệu lừa đảo rõ rệt',
      elderly_voice_script:
        riskScore >= 75
          ? `Cô chú dừng lại ngay! Đây có dấu hiệu rõ rệt của ${category.toLowerCase()}. Tuyệt đối không bấm link lạ, không chuyển tiền và không đọc mã OTP!`
          : 'Nội dung chưa thấy dấu hiệu lừa đảo rõ ràng, nhưng cô chú vẫn nên kiểm tra kỹ tên người nhận trước khi chuyển tiền.',
      recommended_actions:
        riskScore >= 75
          ? [
              'Không bấm link, không tải tệp .apk và không chuyển tiền.',
              'Không đọc 6 số OTP hay mật khẩu cho bất kỳ ai.',
              'Bấm “Báo động sang Máy Con” để người thân kiểm tra giúp.',
            ]
          : ['Luôn đối chiếu kỹ tên chủ tài khoản nhận tiền trước khi xác nhận.'],
      findings: [
        {
          agent: 'Agent 1 • Tầng 1 URL & VietQR Forensics',
          status: tier1.riskScore >= 75 ? 'NGUY HIỂM' : tier1.riskScore >= 50 ? 'CẢNH BÁO' : 'AN TOÀN',
          score: tier1.riskScore,
          detail:
            tier1.flags.length > 0
              ? tier1.flags.join(' • ')
              : 'Không phát hiện tên miền giả mạo hay link độc hại.',
        },
        {
          agent: 'Agent 2 • Tâm lý & Kịch bản Lừa đảo VN',
          status: psychScore >= 75 ? 'NGUY HIỂM' : 'AN TOÀN',
          score: psychScore,
          detail:
            psychScore >= 75
              ? 'Phát hiện ngôn ngữ thúc ép gấp gáp, đòi OTP hoặc dấu hiệu biên lai giả.'
              : 'Không thấy dấu hiệu thúc ép hay cô lập nạn nhân.',
        },
      ],
      engine: 'nest-tier1-fallback',
    };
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

    if (hasAuthority) tactics.push('Giả danh cơ quan chức năng / đơn vị dịch vụ');
    if (hasUrgency) tactics.push('Ép thời gian khẩn cấp');
    if (hasFear) tactics.push('Đe dọa pháp lý / tai nạn / mất tiền tự động');
    if (hasIsolation) tactics.push('Cô lập nạn nhân khỏi gia đình');
    if (hasFinancial) tactics.push('Yêu cầu chuyển tiền / đọc OTP / cài APK');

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
      'Bước 1: Giả danh & Tạo lòng tin',
      'Bước 2: Gây hoảng loạn & Ép thời gian',
      'Bước 3: Cô lập nạn nhân khỏi người thân',
      'Bước 4: Chiếm đoạt tiền / OTP / Cài APK',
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
          ? 'Hỏi ngược ngay: "Cho tôi xin thông tin xác minh chính thức và tôi cần gọi kiểm tra lại với người thân trước!"'
          : null,
      voice_warning_script:
        risk >= 75
          ? 'Cô chú dừng lại ngay! Cuộc gọi này có dấu hiệu thao túng lừa đảo rất cao. Tuyệt đối không chuyển tiền và không đọc mã OTP!'
          : null,
      engine: 'nest-tier1-fallback',
    };
  }
}
