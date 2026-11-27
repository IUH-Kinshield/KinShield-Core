import { readRealtimeHandshakeToken } from './handshake-token.js';

describe('readRealtimeHandshakeToken', () => {
    it('prefers a valid Bearer header over auth.token', () => {
        expect(
            readRealtimeHandshakeToken({
                headers: { authorization: 'Bearer header-token' },
                auth: { token: 'auth-token' },
            }),
        ).toBe('header-token');
    });

    it('falls back to auth.token only when the header is absent', () => {
        expect(
            readRealtimeHandshakeToken({
                headers: {},
                auth: { token: 'auth-token' },
            }),
        ).toBe('auth-token');
        expect(
            readRealtimeHandshakeToken({
                headers: { authorization: 'Basic other-token' },
                auth: { token: 'auth-token' },
            }),
        ).toBeNull();
    });

    it.each([
        [{ authorization: '' }, { token: 'auth-token' }],
        [{ authorization: 'Bearer token with spaces' }, { token: 'auth-token' }],
        [{ authorization: ['Bearer token'] }, { token: 'auth-token' }],
        [{}, { token: '' }],
        [{}, { token: 't'.repeat(4097) }],
    ])('rejects malformed or oversized credentials', (headers, auth) => {
        expect(
            readRealtimeHandshakeToken({
                headers,
                auth,
            }),
        ).toBeNull();
    });
});
