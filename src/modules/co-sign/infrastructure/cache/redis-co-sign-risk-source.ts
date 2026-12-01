// Lưu tín hiệu do Core phát trong Redis và ràng buộc mỗi mã với một giao dịch mô phỏng.
import {
    Injectable,
    type OnModuleDestroy,
    type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import {
    HIGH_CO_SIGN_RISK_SCORE,
    normalizeCoSignRiskScore,
} from '@/modules/co-sign/application/model/co-sign-rules.js';
import {
    CO_SIGN_CALL_RISK_SCORE,
    CO_SIGN_RISK_REASON_BY_SOURCE,
    type CoSignRiskAssessment,
    type CoSignRiskRecorder,
    type CoSignRiskReference,
    type CoSignRiskSignal,
    type CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';

const RISK_SIGNAL_TTL_MS = 300_000;

// Kiểm tra chủ sở hữu và tham chiếu VietQR trước khi ghi để giao dịch sai không chiếm mã.
// KEEPTTL giữ hạn gốc, kể cả lần thử lại cùng giao dịch sau khi mất phản hồi.
const bindAssessment = `
local raw = redis.call('GET', KEYS[1])
if not raw then return nil end
local risk = cjson.decode(raw)
if risk.ownerUserId ~= ARGV[1] then return nil end
if risk.familyId and risk.familyId ~= ARGV[2] then return nil end
if risk.recipientRef and risk.recipientRef ~= ARGV[4] then return nil end
if risk.source == 'CALL' then
    local now = redis.call('TIME')
    if (tonumber(now[1]) * 1000 + math.floor(tonumber(now[2]) / 1000)) >= risk.validUntilMs then return nil end
end
if risk.transactionId then
    if risk.transactionId ~= ARGV[3] then return nil end
    return raw
end
risk.familyId = ARGV[2]
risk.transactionId = ARGV[3]
risk.recipientRef = ARGV[4]
local bound = cjson.encode(risk)
if not redis.call('SET', KEYS[1], bound, 'XX', 'KEEPTTL') then return nil end
return bound
`;

type StoredRisk = {
    source: CoSignRiskSignal['source'];
    ownerUserId: string;
    familyId?: string;
    recipientRef?: string;
    score: number;
    issuedAtMs: number;
    validUntilMs: number;
};

type BoundRisk = StoredRisk &
    Pick<CoSignRiskReference, 'familyId' | 'transactionId' | 'recipientRef'>;

// Adapter giữ riêng điểm và định danh, không lưu bằng chứng thô hay đưa ID vào sự kiện Guardian.
@Injectable()
export class RedisCoSignRiskSource
    implements
        CoSignRiskSource,
        CoSignRiskRecorder,
        OnModuleInit,
        OnModuleDestroy
{
    private readonly prefix: string;
    private readonly client: Redis;

    constructor(redis: RedisConnection, config: ConfigService) {
        this.prefix = `${config.getOrThrow<string>('REDIS_KEY_PREFIX')}:co-sign:risk`;
        // Dùng cùng Redis nhưng có timeout riêng để X-Ray và khóa ghi Co-Sign không chờ auth.
        this.client = redis.client.duplicate({
            lazyConnect: true,
            enableOfflineQueue: false,
            autoResendUnfulfilledCommands: false,
            connectTimeout: 1_000,
            commandTimeout: 120,
            maxRetriesPerRequest: 0,
        });
    }

    // Redis chưa sẵn sàng vẫn cho khởi động adapter và chạy luật số tiền.
    onModuleInit(): void {
        void this.client.connect().catch(() => undefined);
    }

    // Ngắt kết nối riêng, các mã đã lưu vẫn hết hạn theo TTL gốc.
    onModuleDestroy(): void {
        this.client.disconnect();
    }

    // X-Ray cấp mã theo lần soi. Cuộc gọi dùng ID phiên để các kết quả lặp cùng tranh một khóa NX.
    // Giữ bản ghi cuộc gọi đến khi phiên kết thúc để phiên dài không cấp lại mã đã hết hạn.
    // Thời hạn dùng trong Lớp 3 luôn là 5 phút từ lần ghi đầu tiên, kể cả khi Lua gắn giao dịch.
    async record(signal: CoSignRiskSignal): Promise<string | null> {
        const score = normalizeCoSignRiskScore(signal.score);
        const isCall = signal.source === 'CALL';
        const now = Date.now();
        // Phiên đã hết hạn không được tạo lại mã, kể cả khi phân tích tới muộn.
        if (
            score === null ||
            score <
                (isCall ? CO_SIGN_CALL_RISK_SCORE : HIGH_CO_SIGN_RISK_SCORE) ||
            (isCall && signal.sessionExpiresAtMs <= now)
        )
            return null;
        const id = isCall ? signal.sessionId : randomUUID();
        const key = `${this.prefix}:${id}`;
        const validUntilMs = now + RISK_SIGNAL_TTL_MS;
        const retentionMs = isCall
            ? Math.max(validUntilMs, signal.sessionExpiresAtMs) - now
            : RISK_SIGNAL_TTL_MS;
        try {
            const saved = await this.client.set(
                key,
                JSON.stringify({
                    source: signal.source,
                    ownerUserId: signal.ownerUserId,
                    familyId: isCall
                        ? signal.familyId.toLowerCase()
                        : undefined,
                    recipientRef: isCall ? undefined : signal.recipientRef,
                    score,
                    issuedAtMs: now,
                    validUntilMs,
                } satisfies StoredRisk),
                'PX',
                retentionMs,
                'NX',
            );
            if (saved === 'OK') return id;
            if (!isCall) return null;

            // Trả lại đúng mã đang còn hạn cho cùng nội dung phiên, không kéo dài TTL hoặc thay điểm gốc.
            const existing = await this.client.get(key);
            if (!existing) return null;
            const risk = JSON.parse(existing) as StoredRisk;
            return risk.source === 'CALL' &&
                risk.ownerUserId === signal.ownerUserId &&
                risk.familyId === signal.familyId.toLowerCase() &&
                Date.now() < risk.validUntilMs
                ? id
                : null;
        } catch {
            return null;
        }
    }

    // Use case đã kiểm quyền Cha/Mẹ trước khi tới Redis.
    // Script trả về null cho mã mất hạn hoặc thuộc phạm vi khác.
    // Kết quả tới sau timeout bị bỏ qua và không tác động snapshot của Lớp 3.
    async find(
        reference: Readonly<CoSignRiskReference>,
        signal: AbortSignal,
    ): Promise<CoSignRiskAssessment | null> {
        if (signal.aborted) return null;
        const stored = await this.client.eval(
            bindAssessment,
            1,
            `${this.prefix}:${reference.assessmentId.toLowerCase()}`,
            reference.ownerUserId,
            reference.familyId,
            reference.transactionId,
            reference.recipientRef,
        );
        if (signal.aborted || typeof stored !== 'string') return null;
        // Trả phạm vi từ bản ghi để lớp ứng dụng đối chiếu lại độc lập với script.
        const risk = JSON.parse(stored) as BoundRisk;
        return {
            assessmentId: reference.assessmentId,
            ownerUserId: risk.ownerUserId,
            familyId: risk.familyId,
            transactionId: risk.transactionId,
            recipientRef: risk.recipientRef,
            source: risk.source,
            reasonCode: CO_SIGN_RISK_REASON_BY_SOURCE[risk.source],
            score: risk.score,
            issuedAt: new Date(risk.issuedAtMs),
            validUntil: new Date(risk.validUntilMs),
        };
    }
}
