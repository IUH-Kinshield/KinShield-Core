// Nối HTTP, nghiệp vụ Co-Sign và PostgreSQL; điểm rủi ro nội bộ được thay bằng fixture trong suite.
import { Module } from '@nestjs/common';
import { RedisModule } from '@/infrastructure/redis/redis.module.js';
import { CO_SIGN_PENDING_CACHE } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import {
    CO_SIGN_RISK_SOURCE,
    type CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';
import { CO_SIGN_REPOSITORY } from '@/modules/co-sign/application/ports/co-sign.repository.js';
import { CoSignService } from '@/modules/co-sign/application/services/co-sign.service.js';
import { RedisCoSignPendingCache } from '@/modules/co-sign/infrastructure/cache/redis-co-sign-pending-cache.js';
import { TypeOrmCoSignExpirationRepository } from '@/modules/co-sign/infrastructure/repositories/typeorm-co-sign-expiration.repository.js';
import { TypeOrmCoSignRepository } from '@/modules/co-sign/infrastructure/repositories/typeorm-co-sign.repository.js';
import { CoSignController } from '@/modules/co-sign/presentation/controllers/co-sign.controller.js';
import { CoSignExceptionFilter } from '@/modules/co-sign/presentation/filters/co-sign-exception.filter.js';

const riskSource: CoSignRiskSource = {
    // Phase 03 sẽ xét ngưỡng VND khi không có điểm nội bộ; test thay provider bằng fixture gắn ID.
    scoreFor: () => null,
};

// API giữ PostgreSQL làm nguồn trạng thái và lưu marker pending tạm trong Redis.
@Module({
    imports: [RedisModule],
    controllers: [CoSignController],
    providers: [
        CoSignService,
        CoSignExceptionFilter,
        RedisCoSignPendingCache,
        { provide: CO_SIGN_REPOSITORY, useClass: TypeOrmCoSignRepository },
        { provide: CO_SIGN_RISK_SOURCE, useValue: riskSource },
        {
            provide: CO_SIGN_PENDING_CACHE,
            useExisting: RedisCoSignPendingCache,
        },
    ],
})
export class CoSignModule {}
