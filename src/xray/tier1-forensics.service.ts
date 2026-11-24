import { Injectable } from '@nestjs/common';
import { lookup } from 'node:dns/promises';
import { distance } from 'fastest-levenshtein';
import {
  decodeQrFromImageBuffer,
  parseVietQrPayload,
} from './vietqr.parser.js';
import type { Tier1SignalResult, VietQrInfo } from './xray.types.js';

const OFFICIAL_DOMAINS = new Set([
  'momo.vn',
  'dichvucong.gov.vn',
  'vneid.gov.vn',
  'bocongan.gov.vn',
  'vietcombank.com.vn',
  'techcombank.com',
  'mbbank.com.vn',
  'bidv.com.vn',
  'vietinbank.vn',
  'acb.com.vn',
  'vpbank.com.vn',
  'tpb.vn',
  'agribank.com.vn',
  'sacombank.com.vn',
  'ghn.vn',
  'giaohangtietkiem.vn',
  'viettelpost.com.vn',
  'vnpost.vn',
  'shopee.vn',
  'zalo.me',
  'facebook.com',
  'google.com',
]);

const VN_PROTECTED_BRANDS = [
  'momo',
  'vneid',
  'dichvucong',
  'vietcombank',
  'techcombank',
  'mbbank',
  'bidv',
  'vietinbank',
  'agribank',
  'vpbank',
  'tpbank',
  'sacombank',
  'giaohangnhanh',
  'viettelpost',
  'vnpost',
  'shopee',
  'zalopay',
];

const RISKY_TLDS = new Set([
  '.top',
  '.xyz',
  '.vip',
  '.click',
  '.cc',
  '.tk',
  '.ml',
  '.ga',
  '.icu',
  '.buzz',
  '.cfd',
  '.work',
  '.site',
]);

const SHORT_LINK_HOSTS = new Set([
  'bit.ly',
  'tinyurl.com',
  't.ly',
  'bom.so',
  's.net.vn',
  'cutt.ly',
  'rb.gy',
  'shorturl.at',
]);

const SAMPLE_VN_BLACKLIST = [
  'dichvucong-vneid-vn.top',
  'm0mo-hoantien.xyz',
  'giao-hang-nhanh-vn.top',
  'momo-tri-an.vip',
  'vneid-capnhat.xyz',
];

@Injectable()
export class Tier1ForensicsService {
  extractUrls(text?: string, explicitUrl?: string): string[] {
    const found = new Set<string>();
    const combined = `${explicitUrl ?? ''} ${text ?? ''}`;
    const regex = /https?:\/\/[^\s"'<>)\]]+/gi;
    for (const match of combined.match(regex) ?? []) {
      found.add(match.replace(/[.,;!?]+$/, ''));
    }

    // Also catch bare domain like m0mo-hoantien.xyz if passed in explicitUrl
    if (explicitUrl?.trim() && !/^https?:\/\//i.test(explicitUrl.trim())) {
      const cleaned = explicitUrl.trim().replace(/\[\.\]/g, '.');
      if (/^[a-z0-9.-]+\.[a-z]{2,}/i.test(cleaned)) {
        found.add(`https://${cleaned}`);
      }
    }
    return Array.from(found);
  }

  private normalizeHomoglyphs(label: string): string {
    return label
      .toLowerCase()
      .replace(/0/g, 'o')
      .replace(/1/g, 'l')
      .replace(/3/g, 'e')
      .replace(/5/g, 's')
      .replace(/rn/g, 'm');
  }

  private isOfficialHost(host: string): boolean {
    const lower = host.toLowerCase().replace(/^www\./, '');
    if (OFFICIAL_DOMAINS.has(lower)) return true;
    for (const dom of OFFICIAL_DOMAINS) {
      if (lower.endsWith(`.${dom}`)) return true;
    }
    return false;
  }

  private detectBrandTyposquatting(host: string): string | null {
    const cleanHost = host.toLowerCase().replace(/^www\./, '');
    if (this.isOfficialHost(cleanHost)) return null;

    const normalized = this.normalizeHomoglyphs(cleanHost);
    const tokens = normalized.split(/[.-]/).filter((t) => t.length >= 3);

    for (const brand of VN_PROTECTED_BRANDS) {
      // Exact brand substring inside a non-official domain (e.g. dichvucong-vneid-vn.top)
      if (normalized.includes(brand)) {
        return brand;
      }
      // Levenshtein distance <= 1 on tokens (e.g. mom0, vne1d, shoppe)
      for (const tok of tokens) {
        if (Math.abs(tok.length - brand.length) <= 1 && distance(tok, brand) <= 1) {
          return brand;
        }
      }
    }
    return null;
  }

  private async quickDnsCheck(host: string): Promise<boolean | null> {
    try {
      await Promise.race([
        lookup(host),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), 500)),
      ]);
      return true;
    } catch {
      return null;
    }
  }

  async analyze(params: {
    text?: string;
    url?: string;
    imageBuffer?: Buffer;
    rawQrPayload?: string;
  }): Promise<Tier1SignalResult> {
    const started = performance.now();
    const flags: string[] = [];
    let riskScore = 0;

    let vietQr: VietQrInfo | null = null;
    if (params.imageBuffer) {
      vietQr = await decodeQrFromImageBuffer(params.imageBuffer);
    } else if (params.rawQrPayload) {
      vietQr = parseVietQrPayload(params.rawQrPayload);
    }

    const urls = this.extractUrls(params.text, params.url);
    if (vietQr?.embeddedUrl && !urls.includes(vietQr.embeddedUrl)) {
      urls.push(vietQr.embeddedUrl);
      flags.push(`Mã QR chứa đường link ẩn: ${vietQr.embeddedUrl}`);
      riskScore += 18;
    }

    if (vietQr?.isVietQr) {
      flags.push(
        `Giải mã VietQR: ${vietQr.bankName ?? 'Ngân hàng'} • STK ${vietQr.accountNumber ?? 'Không rõ'}`,
      );
    }

    const fullLower = `${params.text ?? ''} ${params.url ?? ''} ${urls.join(' ')}`.toLowerCase();
    const hasApk = /\.apk(\?|$|\s)/i.test(fullLower);
    if (hasApk) {
      flags.push('Phát hiện liên kết tải file cài đặt Android (.apk) ngoài kho ứng dụng');
      riskScore += 55;
    }

    let hasShortLink = false;
    let hasRiskyTld = false;
    let typosquattingTarget: string | null = null;
    let isOfficialDomain = false;
    let usesHttps: boolean | null = null;
    let dnsResolved: boolean | null = null;

    if (urls.length > 0) {
      const dnsTasks: Promise<boolean | null>[] = [];

      for (const rawUrl of urls) {
        try {
          const parsed = new URL(rawUrl);
          const host = parsed.hostname.toLowerCase();
          usesHttps = parsed.protocol === 'https:';

          if (!usesHttps) {
            flags.push(`Đường dẫn không mã hóa HTTPS (${host})`);
            riskScore += 20;
          }

          if (SAMPLE_VN_BLACKLIST.some((b) => host === b || host.endsWith(`.${b}`))) {
            flags.push(`Khớp danh sách đen phishing cộng đồng VN (${host})`);
            riskScore += 70;
          }

          if (this.isOfficialHost(host)) {
            isOfficialDomain = true;
          } else {
            const matchedBrand = this.detectBrandTyposquatting(host);
            if (matchedBrand) {
              typosquattingTarget = matchedBrand;
              flags.push(
                `Phát hiện giả mạo tên thương hiệu "${matchedBrand.toUpperCase()}" trên domain lạ (${host})`,
              );
              riskScore += 52;
            }
          }

          if (SHORT_LINK_HOSTS.has(host.replace(/^www\./, ''))) {
            hasShortLink = true;
            flags.push(`Link rút gọn che giấu đích đến (${host})`);
            riskScore += 24;
          }

          const tld = '.' + (host.split('.').pop() ?? '');
          if (RISKY_TLDS.has(tld)) {
            hasRiskyTld = true;
            flags.push(`Tên miền dùng đuôi rủi ro cao (${tld}) thường bị kẻ lừa đảo lợi dụng`);
            riskScore += 28;
          }

          if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
            flags.push(`Truy cập trực tiếp bằng địa chỉ IP trần (${host})`);
            riskScore += 35;
          }

          dnsTasks.push(this.quickDnsCheck(host));
        } catch {
          // Ignore malformed URLs
        }
      }

      const dnsResults = await Promise.allSettled(dnsTasks);
      const first = dnsResults[0];
      if (first && first.status === 'fulfilled') {
        dnsResolved = first.value;
      }
    }

    const latencyMs = Math.max(1, Math.round(performance.now() - started));
    return {
      latencyMs,
      riskScore: Math.min(99, riskScore),
      extractedUrls: urls,
      flags,
      signals: {
        hasApk,
        hasShortLink,
        hasRiskyTld,
        typosquattingTarget,
        isOfficialDomain,
        usesHttps,
        dnsResolved,
      },
      vietQr,
    };
  }
}
