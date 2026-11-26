// Điều phối một lô hết hạn và phát kết quả sau commit; dễ chạy độc lập với đồng hồ scheduler.
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
    CO_SIGN_EXPIRATION_REPOSITORY,
    type CoSignExpirationRepository,
} from '@/modules/co-sign/application/ports/co-sign-expiration.repository.js';
import { CoSignPostCommitService } from '@/modules/co-sign/application/services/co-sign-post-commit.service.js';

export const CO_SIGN_EXPIRATION_OPTIONS = Symbol('CO_SIGN_EXPIRATION_OPTIONS');
export type CoSignExpirationOptions = { intervalMs: number; batchSize: number };
export type CoSignExpirationBatch = {
    scanned: number;
    expired: number;
    failed: number;
};

// Mỗi request có transaction ngắn riêng, nên lỗi một hàng không bỏ dở các hàng sau trong lô.
@Injectable()
export class CoSignExpirationService {
    private readonly logger = new Logger(CoSignExpirationService.name);

    constructor(
        @Inject(CO_SIGN_EXPIRATION_REPOSITORY)
        private readonly repository: CoSignExpirationRepository,
        private readonly postCommit: CoSignPostCommitService,
        @Inject(CO_SIGN_EXPIRATION_OPTIONS)
        private readonly options: CoSignExpirationOptions,
    ) {}

    // Chỉ phát thay đổi thật đã commit. Hàng bị khóa, đã xử lý hoặc đổi deadline sẽ để lần sau rà lại.
    async runBatch(): Promise<CoSignExpirationBatch> {
        const candidates = await this.repository.findDue(
            this.options.batchSize,
        );
        const result = { scanned: candidates.length, expired: 0, failed: 0 };
        for (const candidate of candidates) {
            try {
                const update = await this.repository.expire(candidate);
                if (!update) continue;
                result.expired += 1;
                await this.postCommit.publish([update]);
            } catch {
                result.failed += 1;
                this.logger.warn({
                    event: 'co_sign_expiration_request_failed',
                    requestId: candidate.id,
                    occurredAt: new Date().toISOString(),
                });
            }
        }
        return result;
    }
}
