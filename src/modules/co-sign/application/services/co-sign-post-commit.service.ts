// Phát thay đổi đã commit và đồng bộ dữ liệu tạm, độc lập với kết quả yêu cầu HTTP.
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
    CO_SIGN_PENDING_CACHE,
    CO_SIGN_UPDATE_PUBLISHER,
    type CoSignPendingCache,
    type CoSignUpdate,
    type CoSignUpdatePublisher,
} from '@/modules/co-sign/application/ports/co-sign-post-commit.js';

// Điểm chung cho HTTP, thu hồi GUARDIAN và worker. Chỉ gọi sau khi kho đã trả kết quả commit.
@Injectable()
export class CoSignPostCommitService {
    private readonly logger = new Logger(CoSignPostCommitService.name);

    constructor(
        @Inject(CO_SIGN_PENDING_CACHE)
        private readonly cache: CoSignPendingCache,
        @Inject(CO_SIGN_UPDATE_PUBLISHER)
        private readonly publisher: CoSignUpdatePublisher,
    ) {}

    // Đóng subscription sau khi thu hồi commit. Lỗi vận chuyển không đổi kết quả HTTP đã ghi.
    disconnectMembership(familyId: string, membershipId: string): void {
        try {
            this.publisher.disconnectMembership(familyId, membershipId);
        } catch {
            this.logger.warn({
                event: 'co_sign_subscription_disconnect_failed',
                familyId,
            });
        }
    }

    // Xóa key pending cho các kết quả cuối và phát metadata từng thay đổi đã commit.
    // Lỗi kết nối hậu kỳ được ghi log riêng để không biến một quyết định đã commit thành lỗi HTTP.
    async publish(updates: CoSignUpdate[]): Promise<void> {
        const resolved = updates.filter(
            ({ status }) => status !== 'PENDING_REVIEW',
        );
        if (resolved.length) {
            await this.cache.remove(resolved.map(({ requestId }) => requestId));
        }
        for (const update of updates) {
            const context = {
                requestId: update.requestId,
                status: update.status,
                version: update.version,
                occurredAt: update.occurredAt.toISOString(),
            };
            this.logger.debug(context);
            try {
                await this.publisher.publish(update);
            } catch {
                this.logger.warn({
                    event: 'co_sign_publish_failed',
                    ...context,
                });
            }
        }
    }
}
