// Ghép nối use case family với controller HTTP và adapter PostgreSQL.
import { Module } from '@nestjs/common';
import { CoSignModule } from '@/modules/co-sign/co-sign.module.js';
import { FAMILY_REPOSITORY } from '@/modules/family/application/ports/family.repository.js';
import { FamilyService } from '@/modules/family/application/services/family.service.js';
import { TypeOrmFamilyRepository } from '@/modules/family/infrastructure/repositories/typeorm-family.repository.js';
import { FamilyController } from '@/modules/family/presentation/controllers/family.controller.js';
import { FamilyExceptionFilter } from '@/modules/family/presentation/filters/family-exception.filter.js';

// Ghép cặp và thông báo sau commit khi thu hồi làm thay đổi yêu cầu Co-Sign.
@Module({
    imports: [CoSignModule],
    controllers: [FamilyController],
    providers: [
        FamilyService,
        FamilyExceptionFilter,
        { provide: FAMILY_REPOSITORY, useClass: TypeOrmFamilyRepository },
    ],
})
export class FamilyModule {}
