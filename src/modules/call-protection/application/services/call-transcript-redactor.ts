const cardNumberPattern = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const otpPattern =
    /\b(OTP|PIN|mã\s*(?:OTP|PIN|xác\s*thực))\s*[:#-]?\s*\d{4,8}\b/gi;
const accountPattern =
    /\b(số\s*(?:tài\s*khoản|CCCD|căn cước|chứng minh|định danh)|account(?:\s+number)?|identity(?:\s+number)?)\s*[:#-]?\s*\d[\d -]{4,23}/giu;
const vietnamesePhonePattern =
    /(?<!\d)(?:\+?84|0)(?:[ .-]?\d){8,9}(?!\d)/g;

export function redactCallTranscript(transcript: string): string {
    return transcript
        .replace(cardNumberPattern, '[REDACTED_CARD]')
        .replace(otpPattern, '$1 [REDACTED_CODE]')
        .replace(accountPattern, '$1 [REDACTED_ACCOUNT]')
        .replace(vietnamesePhonePattern, '[REDACTED_PHONE]');
}
