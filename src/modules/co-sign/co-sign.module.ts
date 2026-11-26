// Nối HTTP, nghiệp vụ Co-Sign và PostgreSQL; điểm rủi ro nội bộ được thay bằng fixture trong suite.
import { Module } from '@nestjs/common';
import {
    CO_SIGN_RISK_SOURCE,
    type CoSignRiskSource,
} from '@/modules/co-sign/application/ports/co-sign-risk-source.js';
import { CO_SIGN_REPOSITORY } from '@/modules/co-sign/application/ports/co-sign.repository.js';
import { CoSignService } from '@/modules/co-sign/application/services/co-sign.service.js';
import { TypeOrmCoSignRepository } from '@/modules/co-sign/infrastructure/repositories/typeorm-co-sign.repository.js';
import { CoSignController } from '@/modules/co-sign/presentation/controllers/co-sign.controller.js';
import { CoSignExceptionFilter } from '@/modules/co-sign/presentation/filters/co-sign-exception.filter.js';

const riskSource: CoSignRiskSource = {
    // Phase 03 sẽ xét ngưỡng VND khi không có điểm nội bộ; test thay provider bằng fixture gắn ID.
    scoreFor: () => null,
};

// Giữ các port trong module để HTTP và các phase sau dùng cùng nghiệp vụ.
@Module({
    controllers: [CoSignController],
    providers: [
        CoSignService,
        CoSignExceptionFilter,
        { provide: CO_SIGN_REPOSITORY, useClass: TypeOrmCoSignRepository },
        { provide: CO_SIGN_RISK_SOURCE, useValue: riskSource },
    ],
})
export class CoSignModule {}
