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

type StoredRisk = CoSignRiskSignal & {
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

    // Chỉ lưu đánh giá có thể ảnh hưởng Co-Sign. Redis lỗi thì producer vẫn trả kết quả phân tích.
    async record(signal: CoSignRiskSignal): Promise<string | null> {
        const score = normalizeCoSignRiskScore(signal.score);
        // Điểm dưới ngưỡng vẫn là kết quả của lớp nguồn, nhưng không cần dùng Redis.
        if (score === null || score < HIGH_CO_SIGN_RISK_SCORE) return null;
        const id = randomUUID();
        const now = Date.now();
        try {
            const saved = await this.client.set(
                `${this.prefix}:${id}`,
                JSON.stringify({
                    source: signal.source,
                    ownerUserId: signal.ownerUserId,
                    familyId: signal.familyId?.toLowerCase(),
                    recipientRef: signal.recipientRef,
                    score,
                    issuedAtMs: now,
                    validUntilMs: now + RISK_SIGNAL_TTL_MS,
                } satisfies StoredRisk),
                'PX',
                RISK_SIGNAL_TTL_MS,
                'NX',
            );
            return saved === 'OK' ? id : null;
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
