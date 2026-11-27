import { redactCallTranscript } from './call-transcript-redactor.js';

describe('redactCallTranscript', () => {
    it.each([
        ['OTP 123456', 'OTP [REDACTED_CODE]'],
        ['PIN: 4567', 'PIN [REDACTED_CODE]'],
        ['Gọi số 0901234567', 'Gọi số [REDACTED_PHONE]'],
        ['Số thẻ: 1234 5678 9012 3456', 'Số thẻ: [REDACTED_CARD]'],
        ['Số tài khoản: 001234567890', 'Số tài khoản [REDACTED_ACCOUNT]'],
    ])('redacts supported sensitive data in %s', (input, expected) => {
        expect(redactCallTranscript(input)).toBe(expected);
    });

    it('preserves ordinary transcript text', () => {
        const transcript = 'Bác sĩ sẽ gọi lại vào chiều mai.';

        expect(redactCallTranscript(transcript)).toBe(transcript);
    });
});
