// Module hồ sơ phụ đồng bộ ảnh đại diện, danh bạ khẩn cấp và tùy chọn an toàn vào PostgreSQL.
import { Module } from '@nestjs/common';
import { PROFILE_EXTRAS_REPOSITORY } from '@/modules/profile/application/ports/profile-extras.repository.js';
import { ProfileExtrasService } from '@/modules/profile/application/services/profile-extras.service.js';
import { TypeOrmProfileExtrasRepository } from '@/modules/profile/infrastructure/repositories/typeorm-profile-extras.repository.js';
import { ProfileController } from '@/modules/profile/presentation/controllers/profile.controller.js';

@Module({
    controllers: [ProfileController],
    providers: [
        ProfileExtrasService,
        {
            provide: PROFILE_EXTRAS_REPOSITORY,
            useClass: TypeOrmProfileExtrasRepository,
        },
    ],
    exports: [ProfileExtrasService],
})
export class ProfileModule {}
