import { describe, expect, it } from 'vitest';
import { Tier1ForensicsService } from './tier1-forensics.service.js';
import { parseVietQrPayload } from './vietqr.parser.js';

describe('Tier1ForensicsService & VietQR Parser', () => {
  const service = new Tier1ForensicsService();

  it('catches zero-day brand typosquatting on m0mo-hoantien.xyz', async () => {
    const res = await service.analyze({
      text: 'Nhan hoan tien tai https://m0mo-hoantien.xyz/nhan-qua',
    });
    expect(res.riskScore).toBeGreaterThanOrEqual(75);
    expect(res.signals.typosquattingTarget).toBe('momo');
    expect(res.signals.hasRiskyTld).toBe(true);
    expect(res.latencyMs).toBeLessThan(1000);
  });

  it('catches fake VNeID .apk link', async () => {
    const res = await service.analyze({
      url: 'https://dichvucong-vneid-vn.top/cap-nhat.apk',
    });
    expect(res.signals.hasApk).toBe(true);
    expect(res.signals.typosquattingTarget).toBeTruthy();
    expect(res.riskScore).toBeGreaterThanOrEqual(90);
  });

  it('whitelists official momo.vn domain', async () => {
    const res = await service.analyze({
      url: 'https://momo.vn/chong-lua-dao',
    });
    expect(res.signals.isOfficialDomain).toBe(true);
    expect(res.signals.typosquattingTarget).toBeNull();
    expect(res.riskScore).toBe(0);
  });

  it('decodes VietQR EMVCo payload into bank name, account number, and amount', () => {
    const sampleVietQr =
      '00020101021238540010A00000072701240006970422011009998887770208QRIBFTTA5303704540750000005802VN62180814COC PHONG TRO16304ABCD';
    const info = parseVietQrPayload(sampleVietQr);
    expect(info.isVietQr).toBe(true);
    expect(info.bankBin).toBe('970422');
    expect(info.bankName).toBe('MB Bank');
    expect(info.accountNumber).toBe('0999888777');
    expect(info.amountVnd).toBe(5_000_000);
    expect(info.description).toBe('COC PHONG TRO1');
  });
});
