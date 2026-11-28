// Tầng lọc nhanh (<5ms) trong Core: giải mã VietQR offline và quét dấu hiệu lừa đảo VN.
import { Injectable } from '@nestjs/common';
import type {
    XRayAnalysisResponseDto,
    XRayRiskLevel,
    XRayTier1SignalsDto,
    XRayVietQrDto,
} from '@/modules/xray/presentation/dto/responses/xray-response.dto.js';

const NAPAS_BANK_BINS: Record<string, string> = {
    '970436': 'Vietcombank',
    '970407': 'Techcombank',
    '970422': 'MBBank',
    '970418': 'BIDV',
    '970415': 'VietinBank',
    '970416': 'ACB',
    '970432': 'VPBank',
    '970423': 'TPBank',
    '970405': 'Agribank',
    '970403': 'Sacombank',
    '970441': 'VIB',
    '970443': 'SHB',
    '970437': 'HDBank',
    '970448': 'OCB',
    '970426': 'MSB',
    '970431': 'Eximbank',
    '970440': 'SeABank',
    '970428': 'Nam A Bank',
    '970449': 'LPBank',
    '970454': 'BVBank / Timo',
    '971005': 'Ví MoMo (NAPAS)',
};

const RISKY_TLDS = [
    '.top',
    '.xyz',
    '.vip',
    '.click',
    '.cc',
    '.tk',
    '.icu',
    '.buzz',
    '.cfd',
    '.work',
    '.site',
];

const OFFICIAL_SAFE_DOMAINS = [
    'kinshield.click',
    'momo.vn',
    'zalopay.vn',
    'gov.vn',
    'vietcombank.com.vn',
    'techcombank.com',
    'mbbank.com.vn',
    'bidv.com.vn',
    'vietinbank.vn',
    'acb.com.vn',
];

function stripVietnameseAccents(value: string): string {
    return value
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/đ/g, 'd');
}

function crc16CcittFalse(payload: string): string {
    let crc = 0xffff;
    const bytes = Buffer.from(payload, 'utf8');
    for (const byte of bytes) {
        crc ^= byte << 8;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
        }
    }
    return crc.toString(16).toUpperCase().padStart(4, '0');
}

function parseTlv(payload: string): Record<string, string> {
    const tags: Record<string, string> = {};
    let idx = 0;
    while (idx + 4 <= payload.length) {
        const tag = payload.slice(idx, idx + 2);
        const lenStr = payload.slice(idx + 2, idx + 4);
        if (!/^\d{2}$/.test(lenStr)) break;
        const len = Number(lenStr);
        const end = idx + 4 + len;
        if (end > payload.length) break;
        tags[tag] = payload.slice(idx + 4, end);
        idx = end;
    }
    return tags;
}

export function parseVietQrPayload(raw: string): XRayVietQrDto | null {
    if (!raw.includes('000201')) return null;
    const match = raw.match(/000201[0-9A-Za-z\-_. /:@+?=&%]{24,512}/);
    if (!match) return null;

    const candidate = match[0].trim();
    const root = parseTlv(candidate);
    if (root['00'] !== '01') return null;

    const merchantRaw = root['38'] ?? root['39'];
    if (!merchantRaw) return null;

    const merchant = parseTlv(merchantRaw);
    const beneficiary = parseTlv(merchant['01'] ?? '');
    const bankBin = beneficiary['00'] ?? '';
    const accountNumber = beneficiary['01'] ?? '';
    if (!bankBin && !accountNumber) return null;

    const amountRaw = root['54'] ?? '';
    const digits = amountRaw.split('.')[0]?.replace(/[^0-9]/g, '') ?? '';
    const amountVnd = digits.length > 0 ? Number(digits) : null;

    const additional = parseTlv(root['62'] ?? '');
    const purpose = additional['08'] ?? additional['05'] ?? '';

    let crcValid: boolean | null = null;
    const crcTag = root['63'];
    if (crcTag && crcTag.length === 4) {
        const crcPos = candidate.lastIndexOf('6304');
        if (crcPos !== -1) {
            crcValid = crc16CcittFalse(candidate.slice(0, crcPos + 4)) === crcTag.toUpperCase();
        }
    }

    return {
        aid: (merchant['00'] ?? '').toUpperCase(),
        bankBin,
        bankName: NAPAS_BANK_BINS[bankBin] ?? (bankBin ? `Ngân hàng (BIN ${bankBin})` : 'Không rõ'),
        accountNumber,
        amountVnd,
        purpose,
        crcValid,
        isDynamic: root['01'] === '12',
    };
}

function isOfficialDomain(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl.includes('://') ? rawUrl : `https://${rawUrl}`);
        const host = parsed.hostname.toLowerCase();
        return OFFICIAL_SAFE_DOMAINS.some(
            (domain) => host === domain || host.endsWith(`.${domain}`),
        );
    } catch {
        return false;
    }
}

function scoreToLevel(score: number): XRayRiskLevel {
    if (score >= 90) return 'LOCKDOWN';
    if (score >= 75) return 'BLOCK';
    if (score >= 50) return 'WARN';
    return 'SAFE';
}

@Injectable()
export class Tier1XRayPrescreenService {
    inspect(input: {
        text?: string;
        url?: string;
        vietQrPayload?: string;
    }): XRayTier1SignalsDto {
        const combined = [input.text, input.url, input.vietQrPayload]
            .filter(Boolean)
            .join(' ')
            .trim();
        const normalized = stripVietnameseAccents(combined);
        const vietQr = parseVietQrPayload(input.vietQrPayload ?? combined);

        const flags: string[] = [];
        let riskScore = 0;

        const addSignal = (score: number, message: string) => {
            riskScore = Math.max(riskScore, score);
            if (!flags.includes(message)) flags.push(message);
        };

        if (normalized.includes('.apk') || normalized.includes('cai dat file')) {
            addSignal(92, 'Phát hiện tệp cài đặt Android ngoài kho (.apk) nguy cơ chiếm quyền máy');
        }
        if (
            ['otp', '6 so', 'mat khau', 'ma pin', 'nhap the', 'cvv'].some((k) =>
                normalized.includes(k),
            )
        ) {
            addSignal(88, 'Phát hiện yêu cầu mã OTP, mật khẩu hoặc thông tin thẻ nhạy cảm');
        }
        if (
            ['khong duoc ke', 'khong chia se', 'giu bi mat', 'vu an mat', 'lenh bat'].some((k) =>
                normalized.includes(k),
            )
        ) {
            addSignal(85, 'Phát hiện dấu hiệu cô lập nạn nhân hoặc đe dọa pháp lý');
        }
        if (
            ['bien lai', 'chuyen roi', 'chua noi tien', 'bill gia', 'giao hang gap'].some((k) =>
                normalized.includes(k),
            )
        ) {
            addSignal(76, 'Nghi vấn kịch bản biên lai chuyển khoản giả, giục giao hàng gấp');
        }

        const urlCandidate = input.url?.trim() ?? '';
        if (urlCandidate && !isOfficialDomain(urlCandidate)) {
            const lowerUrl = urlCandidate.toLowerCase();
            if (RISKY_TLDS.some((tld) => lowerUrl.includes(tld))) {
                addSignal(68, 'Đường dẫn dùng đuôi tên miền rủi ro cao, thường gặp ở trang giả mạo');
            }
            if (['m0mo', 'vneid', 'dichvucong', 'vietcombank'].some((b) => lowerUrl.includes(b))) {
                addSignal(86, 'Tên miền có dấu hiệu giả mạo thương hiệu ví điện tử hoặc cơ quan nhà nước');
            }
        }

        if (vietQr) {
            if (vietQr.crcValid === false) {
                addSignal(82, 'Mã toàn vẹn CRC-16 của VietQR không hợp lệ (nghi QR bị chỉnh sửa)');
            } else {
                riskScore = Math.max(riskScore, 35);
                flags.push(
                    `Giải mã VietQR: ${vietQr.bankName} • STK ${vietQr.accountNumber}`,
                );
            }
        }

        return {
            riskScore: Math.min(99, riskScore),
            flags,
            vietQr,
        };
    }

    buildFallbackVerdict(
        tier1: XRayTier1SignalsDto,
        options?: { hasImage?: boolean; hasTextOrUrl?: boolean },
    ): XRayAnalysisResponseDto {
        const unanalyzedImageOnly =
            Boolean(options?.hasImage) && !options?.hasTextOrUrl && tier1.riskScore < 50;
        const riskScore = unanalyzedImageOnly ? 55 : tier1.riskScore;
        const level = scoreToLevel(riskScore);
        const isHigh = riskScore >= 75;
        const isWarn = riskScore >= 50 && riskScore < 75;

        const scamCategory = unanalyzedImageOnly
            ? 'Ảnh chưa được AI phân tích — cần xác minh'
            : isHigh
              ? 'Nghi vấn lừa đảo công nghệ cao'
              : isWarn
                ? 'Cần kiểm tra kỹ trước khi giao dịch'
                : 'Chưa phát hiện rủi ro rõ rệt';

        const verdict = unanalyzedImageOnly
            ? 'Hiện chưa kết nối được AI soi ảnh — cô chú không nên tin tưởng ngay ảnh này'
            : isHigh
              ? 'Phát hiện dấu hiệu lừa đảo mức cao — tuyệt đối dừng giao dịch'
              : isWarn
                ? 'Nội dung có điểm bất thường — cô chú khoan vội chuyển tiền'
                : 'Chưa phát hiện dấu hiệu lừa đảo rõ rệt ở tầng lọc nhanh';

        const elderlyVoiceScript = unanalyzedImageOnly
            ? 'Hiện máy chủ AI soi ảnh đang tạm bận nên chưa đọc được nội dung bên trong ảnh chụp này. Cô chú khoan vội chuyển tiền hay bấm đường dẫn trong ảnh, hãy gọi con kiểm tra cùng nhé.'
            : isHigh
              ? 'Cô chú dừng lại nhé, tin nhắn hoặc đường dẫn này có dấu hiệu lừa đảo rất rõ. Tuyệt đối không bấm link lạ, không cài tệp .apk và không đọc 6 số OTP cho bất kỳ ai.'
              : isWarn
                ? 'Cô chú khoan vội chuyển tiền nhé, hãy gọi trực tiếp cho người thân hoặc kiểm tra lại đúng tên người nhận trước khi xác nhận.'
                : 'Hiện chưa thấy dấu hiệu lừa đảo rõ rệt. Tuy vậy cô chú vẫn luôn giữ kín mã OTP và mật khẩu ví nhé.';

        const recommendedActions = isHigh
            ? [
                  'Dừng bấm đường dẫn, không tải tệp .apk và không chuyển tiền.',
                  'Không đọc 6 số OTP, mật khẩu hay chia sẻ màn hình.',
                  'Gọi thẳng cho người thân trong gia đình để kiểm tra lại.',
              ]
            : [
                  'Đối chiếu kỹ tên chủ tài khoản trước khi chuyển khoản.',
                  'Không chia sẻ mã OTP hoặc mật khẩu cho bất kỳ ai.',
              ];

        const statusLabel =
            level === 'LOCKDOWN'
                ? 'LOCKDOWN'
                : level === 'BLOCK'
                  ? 'NGUY HIỂM'
                  : level === 'WARN'
                    ? 'CẢNH BÁO'
                    : 'AN TOÀN';

        return {
            riskScore,
            level,
            scamCategory,
            verdict,
            elderlyVoiceScript,
            recommendedActions,
            findings: [
                {
                    agent: 'Core Tier 1 • Bộ lọc nhanh & Giải mã VietQR',
                    status: statusLabel,
                    score: riskScore,
                    detail:
                        tier1.flags.length > 0
                            ? tier1.flags.join(' • ')
                            : 'Chưa ghi nhận dấu hiệu bất thường ở tầng lọc nhanh.',
                },
            ],
            tier1Signals: tier1,
            forensics: tier1.vietQr ? { vietQr: tier1.vietQr } : null,
            matchedPatterns: [],
            engine: 'core-tier1-fallback',
            analyzedAt: new Date().toISOString(),
        };
    }
}
