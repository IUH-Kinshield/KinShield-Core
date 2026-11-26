// Nối HTTP, Socket.IO, nghiệp vụ Co-Sign và PostgreSQL trong Core.
import { Module } from '@nestjs/common';
import { RedisModule } from '@/infrastructure/redis/redis.module.js';
import { AuthModule } from '@/modules/auth/auth.module.js';
import { CO_SIGN_EXPIRATION_REPOSITORY } from '@/modules/co-sign/application/ports/co-sign-expiration.repository.js';
import {
    CO_SIGN_PENDING_CACHE,
    CO_SIGN_UPDATE_PUBLISHER,
} from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import {
    CO_SIGN_RISK_SOURCE,
    type CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';
import { CO_SIGN_REPOSITORY } from '@/modules/co-sign/application/ports/co-sign.repository.js';
import {
    CO_SIGN_EXPIRATION_OPTIONS,
    CoSignExpirationService,
    type CoSignExpirationOptions,
} from '@/modules/co-sign/application/services/co-sign-expiration.service.js';
import { CoSignPostCommitService } from '@/modules/co-sign/application/services/co-sign-post-commit.service.js';
import { CoSignService } from '@/modules/co-sign/application/services/co-sign.service.js';
import { RedisCoSignPendingCache } from '@/modules/co-sign/infrastructure/cache/redis-co-sign-pending-cache.js';
import { TypeOrmCoSignExpirationRepository } from '@/modules/co-sign/infrastructure/repositories/typeorm-co-sign-expiration.repository.js';
import { TypeOrmCoSignRepository } from '@/modules/co-sign/infrastructure/repositories/typeorm-co-sign.repository.js';
import { TypeOrmCoSignRealtimeRepository } from '@/modules/co-sign/infrastructure/repositories/typeorm-co-sign-realtime.repository.js';
import { CoSignExpirationWorker } from '@/modules/co-sign/infrastructure/workers/co-sign-expiration.worker.js';
import { CoSignController } from '@/modules/co-sign/presentation/controllers/co-sign.controller.js';
import { CoSignExceptionFilter } from '@/modules/co-sign/presentation/filters/co-sign-exception.filter.js';
import { CoSignRealtimeGateway } from '@/modules/co-sign/presentation/realtime/co-sign-realtime.gateway.js';

const riskSource: CoSignRiskSource = {
    // Core dùng luật VND khi chưa nối nguồn thật. Fixture thay cổng này trong E2E.
    async find() {
        return null;
    },
};

const expirationOptions: CoSignExpirationOptions = {
    intervalMs: 1_000,
    batchSize: 50,
};

// HTTP, quét deadline và thu hồi GUARDIAN dùng chung đường phát dữ liệu đã commit.
@Module({
    imports: [AuthModule, RedisModule],
    controllers: [CoSignController],
    providers: [
        CoSignService,
        CoSignExceptionFilter,
        CoSignExpirationService,
        CoSignExpirationWorker,
        CoSignPostCommitService,
        CoSignRealtimeGateway,
        RedisCoSignPendingCache,
        TypeOrmCoSignRealtimeRepository,
        { provide: CO_SIGN_REPOSITORY, useClass: TypeOrmCoSignRepository },
        { provide: CO_SIGN_RISK_SOURCE, useValue: riskSource },
        {
            provide: CO_SIGN_EXPIRATION_REPOSITORY,
            useClass: TypeOrmCoSignExpirationRepository,
        },
        { provide: CO_SIGN_EXPIRATION_OPTIONS, useValue: expirationOptions },
        {
            provide: CO_SIGN_PENDING_CACHE,
            useExisting: RedisCoSignPendingCache,
        },
        {
            provide: CO_SIGN_UPDATE_PUBLISHER,
            useExisting: CoSignRealtimeGateway,
        },
    ],
    exports: [CoSignPostCommitService],
})
export class CoSignModule {}
