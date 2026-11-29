import { ConfigService } from '@nestjs/config';
import { CallAiUnavailableError } from '@/modules/call-protection/application/errors/call-ai-unavailable.error.js';
import { HttpCallAiClient } from './http-call-ai-client.js';

const validAnalysisResponse = {
    risk_score: 76,
    level: 'BLOCK',
    kill_chain_stage: 3,
    counter_question: 'Why do they need the code?',
    voice_warning: 'Do not share your verification code.',
};

describe('HttpCallAiClient', () => {
    let client: HttpCallAiClient;
    let fetchMock: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        client = new HttpCallAiClient(
            new ConfigService({ AI_SERVICE_URL: 'http://localhost:8000' }),
        );
        fetchMock = vi.fn();
        vi.stubGlobal('fetch', fetchMock);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
    });

    it('maps call analysis requests and validates the response', async () => {
        fetchMock.mockResolvedValue(
            new Response(JSON.stringify(validAnalysisResponse), {
                status: 200,
                headers: { 'content-type': 'application/json' },
            }),
        );

        await expect(
            client.analyze({
                sessionId: 'session-id',
                transcriptChunk: 'redacted text',
                history: ['prior redacted text'],
            }),
        ).resolves.toEqual({
            riskScore: 76,
            level: 'BLOCK',
            stage: 3,
            counterQuestion: 'Why do they need the code?',
            voiceWarning: 'Do not share your verification code.',
        });
        expect(fetchMock).toHaveBeenCalledWith(
            new URL('/ai/call-chunk', 'http://localhost:8000'),
            expect.objectContaining({
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    room_id: 'session-id',
                    transcript_chunk: 'redacted text',
                    history: ['prior redacted text'],
                }),
                signal: expect.any(AbortSignal),
            }),
        );
    });

    it('maps voice_warning_script returned by KinShield-AI', async () => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({
                    risk_score: 94,
                    level: 'LOCKDOWN',
                    kill_chain_stage: 4,
                    counter_question: 'Cho tôi xin số hiệu công an?',
                    voice_warning_script: 'Cô chú dừng lại ngay nhé.',
                }),
                {
                    status: 200,
                    headers: { 'content-type': 'application/json' },
                },
            ),
        );

        await expect(
            client.analyze({
                sessionId: 'session-id',
                transcriptChunk: 'redacted text',
                history: [],
            }),
        ).resolves.toEqual({
            riskScore: 94,
            level: 'LOCKDOWN',
            stage: 4,
            counterQuestion: 'Cho tôi xin số hiệu công an?',
            voiceWarning: 'Cô chú dừng lại ngay nhé.',
        });
    });

    it.each([
        ['risk score', { risk_score: 101 }],
        ['analysis level', { level: 'UNKNOWN' }],
        ['stage', { kill_chain_stage: 5 }],
        ['nullable warning field', { voice_warning: 3 }],
    ])('rejects an invalid %s', async (_label, change) => {
        fetchMock.mockResolvedValue(
            new Response(
                JSON.stringify({ ...validAnalysisResponse, ...change }),
                { status: 200 },
            ),
        );

        await expect(
            client.analyze({
                sessionId: 'session-id',
                transcriptChunk: 'redacted text',
                history: [],
            }),
        ).rejects.toBeInstanceOf(CallAiUnavailableError);
    });

    it('rejects malformed JSON and unsuccessful HTTP responses', async () => {
        fetchMock.mockResolvedValueOnce(
            new Response('not json', { status: 200 }),
        );
        fetchMock.mockResolvedValueOnce(new Response('failure', { status: 503 }));

        const input = {
            sessionId: 'session-id',
            transcriptChunk: 'redacted text',
            history: [],
        };
        await expect(client.analyze(input)).rejects.toBeInstanceOf(
            CallAiUnavailableError,
        );
        await expect(client.analyze(input)).rejects.toBeInstanceOf(
            CallAiUnavailableError,
        );
    });

    it('aborts and rejects a request that exceeds its timeout', async () => {
        vi.useFakeTimers();
        fetchMock.mockImplementation(
            (_input: RequestInfo | URL, init?: RequestInit) =>
                new Promise((_resolve, reject) => {
                    init?.signal?.addEventListener('abort', () => {
                        reject(new Error('aborted'));
                    });
                }),
        );

        const result = client.analyze({
            sessionId: 'session-id',
            transcriptChunk: 'redacted text',
            history: [],
        });
        const rejected = expect(result).rejects.toBeInstanceOf(
            CallAiUnavailableError,
        );
        await vi.advanceTimersByTimeAsync(10_000);

        await rejected;
        expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
    });

    it('sends TTS requests and returns MP3 bytes', async () => {
        fetchMock.mockResolvedValue(
            new Response(new Uint8Array([1, 2, 3]), {
                status: 200,
                headers: { 'content-type': 'audio/mpeg' },
            }),
        );

        await expect(client.synthesize('warning text')).resolves.toEqual(
            new Uint8Array([1, 2, 3]),
        );
        expect(fetchMock).toHaveBeenCalledWith(
            new URL('/ai/tts', 'http://localhost:8000'),
            expect.objectContaining({
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ text: 'warning text' }),
            }),
        );
    });

    it('rejects TTS responses that are not MP3 audio', async () => {
        fetchMock.mockResolvedValue(
            new Response('not audio', {
                status: 200,
                headers: { 'content-type': 'text/plain' },
            }),
        );

        await expect(client.synthesize('warning text')).rejects.toBeInstanceOf(
            CallAiUnavailableError,
        );
    });
});
