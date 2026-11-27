import type { IncomingHttpHeaders } from 'node:http';

type RealtimeHandshake = {
    headers: Pick<IncomingHttpHeaders, 'authorization'>;
    auth?: Record<string, unknown>;
};

export function readRealtimeHandshakeToken(
    handshake: RealtimeHandshake,
): string | null {
    const header = handshake.headers.authorization;
    const rawToken: unknown =
        header === undefined
            ? handshake.auth?.token
            : typeof header === 'string'
              ? /^Bearer ([^\s]+)$/i.exec(header)?.[1]
              : undefined;

    return typeof rawToken === 'string' &&
        rawToken.length > 0 &&
        rawToken.length <= 4096
        ? rawToken
        : null;
}
