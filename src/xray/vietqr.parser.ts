import sharp from 'sharp';
import jsQRModule from 'jsqr';
import type { VietQrInfo } from './xray.types.js';

type JsQrFn = (
  data: Uint8ClampedArray,
  width: number,
  height: number,
) => { data: string } | null;

const jsQR: JsQrFn =
  (jsQRModule as unknown as { default?: JsQrFn }).default ??
  (jsQRModule as unknown as JsQrFn);

const VN_BANK_BINS: Record<string, string> = {
  '970436': 'Vietcombank',
  '970422': 'MB Bank',
  '970407': 'Techcombank',
  '970418': 'BIDV',
  '970415': 'VietinBank',
  '970416': 'ACB',
  '970432': 'VPBank',
  '970423': 'TPBank',
  '970405': 'Agribank',
  '970403': 'Sacombank',
  '970448': 'OCB',
  '970426': 'MSB',
  '970437': 'HDBank',
  '970441': 'VIB',
  '970443': 'SHB',
  '970431': 'Eximbank',
  '970428': 'Nam A Bank',
  '970454': 'BVBank / Timo',
  '970429': 'SCB',
  '970406': 'DongA Bank',
};

function parseTlv(payload: string): Map<string, string> {
  const map = new Map<string, string>();
  let idx = 0;
  while (idx + 4 <= payload.length) {
    const tag = payload.slice(idx, idx + 2);
    const lenStr = payload.slice(idx + 2, idx + 4);
    const len = Number.parseInt(lenStr, 10);
    if (Number.isNaN(len) || len < 0 || idx + 4 + len > payload.length) {
      break;
    }
    const val = payload.slice(idx + 4, idx + 4 + len);
    map.set(tag, val);
    idx += 4 + len;
  }
  return map;
}

export function parseVietQrPayload(rawPayload: string): VietQrInfo {
  const trimmed = rawPayload.trim();
  const isUrl = /^https?:\/\//i.test(trimmed);

  if (isUrl) {
    return {
      rawPayload: trimmed,
      isVietQr: false,
      bankBin: null,
      bankName: null,
      accountNumber: null,
      amountVnd: null,
      description: null,
      embeddedUrl: trimmed,
    };
  }

  const root = parseTlv(trimmed);
  const isEmvQr = root.get('00') === '01';
  const merchantField = root.get('38') ?? root.get('39') ?? '';
  let bankBin: string | null = null;
  let accountNumber: string | null = null;

  if (merchantField) {
    const sub38 = parseTlv(merchantField);
    const beneficiary = sub38.get('01');
    if (beneficiary) {
      const sub01 = parseTlv(beneficiary);
      bankBin = sub01.get('00') ?? null;
      accountNumber = sub01.get('01') ?? null;
    }
  }

  const amountRaw = root.get('54');
  const amountVnd = amountRaw ? Number.parseInt(amountRaw, 10) || null : null;

  let description: string | null = null;
  const additional = root.get('62');
  if (additional) {
    const sub62 = parseTlv(additional);
    description = sub62.get('08') ?? sub62.get('05') ?? null;
  }

  const bankName = bankBin ? (VN_BANK_BINS[bankBin] ?? `Ngân hàng (BIN ${bankBin})`) : null;
  const isVietQr = isEmvQr && Boolean(bankBin || merchantField.includes('A000000727'));

  return {
    rawPayload: trimmed,
    isVietQr,
    bankBin,
    bankName,
    accountNumber,
    amountVnd,
    description,
    embeddedUrl: null,
  };
}

export async function decodeQrFromImageBuffer(
  buffer: Buffer,
): Promise<VietQrInfo | null> {
  try {
    const { data, info } = await sharp(buffer)
      .resize({ width: 960, height: 960, fit: 'inside', withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });

    const decoded = jsQR(new Uint8ClampedArray(data), info.width, info.height);
    if (!decoded?.data) return null;
    return parseVietQrPayload(decoded.data);
  } catch {
    return null;
  }
}
