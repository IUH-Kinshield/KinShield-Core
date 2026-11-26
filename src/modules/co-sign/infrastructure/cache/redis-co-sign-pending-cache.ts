// Chiếu metadata pending sang Redis với hạn tuyệt đối; PostgreSQL vẫn quyết định quyền và trạng thái.
import {
    Injectable,
    Logger,
    type OnModuleDestroy,
    type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import type { CoSignView } from '@/modules/co-sign/application/model/co-sign.types.js';
import type { CoSignPendingCache } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';

// Tách socket ngắn hạn của cache khỏi Redis auth bắt buộc, dùng cùng máy chủ và prefix môi trường.
@Injectable()
export class RedisCoSignPendingCache
    implements CoSignPendingCache, OnModuleInit, OnModuleDestroy
{
    private readonly logger = new Logger(RedisCoSignPendingCache.name);
    private readonly prefix: string;
    private degraded = false;
    readonly client: Redis;

    constructor(connection: RedisConnection, config: ConfigService) {
        this.prefix = `${config.getOrThrow<string>('REDIS_KEY_PREFIX')}:co-sign:pending`;
        this.client = connection.client.duplicate({
            lazyConnect: true,
            enableOfflineQueue: false,
            // Sau reconnect chỉ thực thi lượt đồng bộ mới, thay vì gửi lại lệnh từ snapshot cũ.
            autoResendUnfulfilledCommands: false,
            connectTimeout: 1_000,
            commandTimeout: 250,
            maxRetriesPerRequest: 0,
        });
        this.client.on('error', () => this.reportUnavailable());
        this.client.on('ready', () => {
            this.degraded = false;
        });
    }

    // Kết nối cache theo kiểu best-effort để bootstrap không đợi chức năng tạm này.
    onModuleInit(): void {
        void this.client.connect().catch(() => this.reportUnavailable());
    }

    // Hủy retry của socket riêng khi Core dừng; key giữ hạn tuyệt đối qua restart.
    onModuleDestroy(): void {
        this.client.disconnect();
    }

    // Mỗi view đã qua kiểm quyền DB. NX khôi phục marker pending bằng hạn tuyệt đối gốc.
    // Nếu kết quả cuối từng commit lúc mất cache, lần đọc sau reconnect sẽ dọn marker còn sót.
    // Pipeline giới hạn một lượt Redis và chỉ giữ metadata cần cho deadline.
    async reconcile(views: CoSignView[], databaseNow: Date): Promise<void> {
        if (this.client.status !== 'ready') return;
        const pipeline = this.client.pipeline();
        for (const view of views) {
            if (view.status === 'NOT_REQUIRED') continue;
            if (
                view.status !== 'PENDING_REVIEW' ||
                !view.expiresAt ||
                view.expiresAt <= databaseNow
            ) {
                pipeline.del(this.key(view.id));
                continue;
            }
            pipeline.set(
                this.key(view.id),
                JSON.stringify({
                    requestId: view.id,
                    familyId: view.familyId,
                    version: view.version,
                    expiresAt: view.expiresAt.toISOString(),
                }),
                'PXAT',
                view.expiresAt.getTime(),
                'NX',
            );
        }
        if (!pipeline.length) return;
        try {
            const replies = await pipeline.exec();
            if (replies?.some(([error]) => error !== null))
                this.reportUnavailable();
            else this.degraded = false;
        } catch {
            this.reportUnavailable();
        }
    }

    // Xóa marker sau commit; nếu Redis gián đoạn marker vẫn tự biến mất ở hạn tuyệt đối.
    async remove(requestIds: string[]): Promise<void> {
        if (!requestIds.length || this.client.status !== 'ready') return;
        try {
            await this.client.del(...requestIds.map((id) => this.key(id)));
            this.degraded = false;
        } catch {
            this.reportUnavailable();
        }
    }

    // Chỉ dùng prefix đã được cấu hình và ID yêu cầu sinh bởi Core.
    private key(requestId: string): string {
        return `${this.prefix}:${requestId}`;
    }

    // Chỉ log khi bắt đầu lỗi, tránh in URL, lệnh hoặc payload Redis.
    private reportUnavailable(): void {
        if (this.degraded) return;
        this.degraded = true;
        this.logger.warn({
            event: 'co_sign_cache_unavailable',
            occurredAt: new Date().toISOString(),
        });
    }
}
