// Composition root của HTTP API, nạp hạ tầng chung và các module nghiệp vụ.
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { validateCoreEnvironment } from '@/config/environment.js';
import { postgresDataSourceOptions } from '@/database/config/typeorm-options.js';
import { AuthModule } from '@/modules/auth/auth.module.js';
import { CoSignModule } from '@/modules/co-sign/co-sign.module.js';
import { CallProtectionModule } from '@/modules/call-protection/call-protection.module.js';
import { FamilyModule } from '@/modules/family/family.module.js';
import { HealthModule } from '@/modules/health/health.module.js';
import { ProfileModule } from '@/modules/profile/profile.module.js';
import { XRayModule } from '@/modules/xray/xray.module.js';

// Lắp ghép cấu hình, PostgreSQL, auth và health theo cờ schema của từng môi trường.
@Module({
    imports: [
        ConfigModule.forRoot({
            isGlobal: true,
            validate: validateCoreEnvironment,
        }),
        TypeOrmModule.forRoot({
            ...postgresDataSourceOptions,
            // Đồng bộ schema và chạy migration loại trừ nhau; bật tự chạy migration khi khởi động (trừ khi TYPEORM_MIGRATIONS_RUN=false).
            migrationsRun:
                !postgresDataSourceOptions.synchronize &&
                Boolean(postgresDataSourceOptions.migrationsRun),
        }),
        AuthModule,
        FamilyModule,
        CoSignModule,
        CallProtectionModule,
        ProfileModule,
        XRayModule,
        HealthModule,
    ],
})
export class AppModule {}
