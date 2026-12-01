// Ghép dịch vụ cuộc gọi với bộ ghi tín hiệu Co-Sign và các adapter của Lớp 2.
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { CallAlertEntity } from '@/database/entities/call-protection/call-alert.entity.js';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import { RedisModule } from '@/infrastructure/redis/redis.module.js';
import { AuthModule } from '@/modules/auth/auth.module.js';
import { CALL_AI_CLIENT } from '@/modules/call-protection/application/ports/call-ai-client.js';
import { CALL_ALERT_OPERATIONS } from '@/modules/call-protection/application/ports/call-alert-operations.js';
import { CALL_ALERT_PUBLISHER } from '@/modules/call-protection/application/ports/call-alert-publisher.js';
import { CALL_ALERT_REPOSITORY } from '@/modules/call-protection/application/ports/call-alert.repository.js';
import { CALL_PROTECTION_REPOSITORY } from '@/modules/call-protection/application/ports/call-protection.repository.js';
import { CALL_SESSION_STORE } from '@/modules/call-protection/application/ports/call-session-store.js';
import { CallAlertService } from '@/modules/call-protection/application/services/call-alert.service.js';
import { CallProtectionService } from '@/modules/call-protection/application/services/call-protection.service.js';
import { HttpCallAiClient } from '@/modules/call-protection/infrastructure/ai/http-call-ai-client.js';
import { RedisCallSessionStore } from '@/modules/call-protection/infrastructure/redis/redis-call-session-store.js';
import { SocketCallAlertPublisher } from '@/modules/call-protection/infrastructure/realtime/socket-call-alert-publisher.js';
import { TypeOrmCallProtectionRepository } from '@/modules/call-protection/infrastructure/repositories/typeorm-call-protection.repository.js';
import { CallAlertController } from '@/modules/call-protection/presentation/controllers/call-alert.controller.js';
import { CallAlertExceptionFilter } from '@/modules/call-protection/presentation/filters/call-alert-exception.filter.js';
import { CallProtectionGateway } from '@/modules/call-protection/presentation/realtime/call-protection.gateway.js';
import { CoSignModule } from '@/modules/co-sign/co-sign.module.js';

@Module({
    imports: [
        AuthModule,
        CoSignModule,
        RedisModule,
        TypeOrmModule.forFeature([CallAlertEntity, FamilyMembershipEntity]),
    ],
    controllers: [CallAlertController],
    providers: [
        CallProtectionService,
        CallAlertService,
        CallAlertExceptionFilter,
        CallProtectionGateway,
        HttpCallAiClient,
        RedisCallSessionStore,
        SocketCallAlertPublisher,
        TypeOrmCallProtectionRepository,
        { provide: CALL_AI_CLIENT, useExisting: HttpCallAiClient },
        { provide: CALL_SESSION_STORE, useExisting: RedisCallSessionStore },
        {
            provide: CALL_PROTECTION_REPOSITORY,
            useExisting: TypeOrmCallProtectionRepository,
        },
        {
            provide: CALL_ALERT_REPOSITORY,
            useExisting: TypeOrmCallProtectionRepository,
        },
        { provide: CALL_ALERT_OPERATIONS, useExisting: CallAlertService },
        { provide: CALL_ALERT_PUBLISHER, useExisting: SocketCallAlertPublisher },
    ],
})
export class CallProtectionModule {}
