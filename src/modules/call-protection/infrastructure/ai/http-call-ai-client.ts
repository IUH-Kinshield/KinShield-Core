import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CallAiUnavailableError } from '@/modules/call-protection/application/errors/call-ai-unavailable.error.js';
import type {
    CallAiClient,
    CallAnalysis,
} from '@/modules/call-protection/application/ports/call-ai-client.js';

const AI_REQUEST_TIMEOUT_MS = 10_000;
const allowedLevels = new Set(['SAFE', 'WARN', 'BLOCK', 'LOCKDOWN']);

@Injectable()
export class HttpCallAiClient implements CallAiClient {
    private readonly baseUrl: string;

    constructor(configService: ConfigService) {
        this.baseUrl = configService
            .getOrThrow<string>('AI_SERVICE_URL')
            .trim()
            .replace(/\/+$/, '')
            .replace(/\/(ai|api)$/i, '');
    }

    async analyze(input: {
        sessionId: string;
        transcriptChunk: string;
        history: string[];
    }): Promise<CallAnalysis> {
        return this.post(
            '/ai/call-chunk',
            {
                room_id: input.sessionId,
                transcript_chunk: input.transcriptChunk,
                history: input.history,
            },
            async (response) => {
                let payload: unknown;
                try {
                    payload = await response.json();
                } catch {
                    throw new CallAiUnavailableError();
                }

                if (!isValidAnalysis(payload)) {
                    throw new CallAiUnavailableError();
                }

                return {
                    riskScore: payload.risk_score,
                    level: payload.level,
                    stage: payload.kill_chain_stage,
                    counterQuestion: payload.counter_question,
                    voiceWarning:
                        payload.voice_warning_script ??
                        payload.voice_warning ??
                        null,
                };
            },
        );
    }

    async synthesize(text: string): Promise<Uint8Array> {
        return this.post('/ai/tts', { text }, async (response) => {
            const contentType = response.headers
                .get('content-type')
                ?.split(';', 1)[0]
                ?.trim()
                .toLowerCase();
            if (contentType !== 'audio/mpeg') {
                throw new CallAiUnavailableError();
            }

            try {
                return new Uint8Array(await response.arrayBuffer());
            } catch {
                throw new CallAiUnavailableError();
            }
        });
    }

    private async post<T>(
        path: string,
        body: object,
        consume: (response: Response) => Promise<T>,
    ): Promise<T> {
        const controller = new AbortController();
        let timeout: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
            timeout = setTimeout(() => {
                controller.abort();
                reject(new CallAiUnavailableError());
            }, AI_REQUEST_TIMEOUT_MS);
        });

        try {
            return await Promise.race([
                (async () => {
                    const response = await fetch(new URL(path, this.baseUrl), {
                        method: 'POST',
                        headers: { 'content-type': 'application/json' },
                        body: JSON.stringify(body),
                        signal: controller.signal,
                    });
                    if (!response.ok) {
                        throw new CallAiUnavailableError();
                    }
                    return consume(response);
                })(),
                timeoutPromise,
            ]);
        } catch {
            throw new CallAiUnavailableError();
        } finally {
            clearTimeout(timeout);
        }
    }
}

function isValidAnalysis(value: unknown): value is {
    risk_score: number;
    level: CallAnalysis['level'];
    kill_chain_stage: CallAnalysis['stage'];
    counter_question: string | null;
    voice_warning?: string | null;
    voice_warning_script?: string | null;
} {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return false;
    }

    const payload = value as Record<string, unknown>;
    const riskScore = payload.risk_score;
    const stage = payload.kill_chain_stage;
    const hasVoiceWarning = 'voice_warning' in payload;
    const hasVoiceWarningScript = 'voice_warning_script' in payload;
    const validVoiceWarning =
        !hasVoiceWarning ||
        typeof payload.voice_warning === 'string' ||
        payload.voice_warning === null;
    const validVoiceWarningScript =
        !hasVoiceWarningScript ||
        typeof payload.voice_warning_script === 'string' ||
        payload.voice_warning_script === null;

    return (
        typeof riskScore === 'number' &&
        Number.isInteger(riskScore) &&
        riskScore >= 0 &&
        riskScore <= 100 &&
        typeof payload.level === 'string' &&
        allowedLevels.has(payload.level) &&
        typeof stage === 'number' &&
        Number.isInteger(stage) &&
        stage >= 0 &&
        stage <= 4 &&
        (typeof payload.counter_question === 'string' ||
            payload.counter_question === null) &&
        (hasVoiceWarning || hasVoiceWarningScript) &&
        validVoiceWarning &&
        validVoiceWarningScript
    );
}
