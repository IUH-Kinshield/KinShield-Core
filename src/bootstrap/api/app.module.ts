import { Module } from '@nestjs/common';
import { HealthModule } from '@/modules/health/health.module.js';

// Chỉ lắp ghép HealthModule để core tối thiểu chạy mà không cần dịch vụ nền.
@Module({
    imports: [HealthModule],
})
export class AppModule {}
