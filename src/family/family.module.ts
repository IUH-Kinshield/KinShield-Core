import { Module } from '@nestjs/common';
import { AiClientService } from '../ai-client/ai-client.service.js';
import { HealthController } from '../health/health.controller.js';
import { ReportService } from '../report/report.service.js';
import { FamilyController } from './family.controller.js';
import { FamilyGateway } from './family.gateway.js';
import { FamilyService } from './family.service.js';

@Module({
  controllers: [HealthController, FamilyController],
  providers: [AiClientService, ReportService, FamilyService, FamilyGateway],
  exports: [FamilyService, FamilyGateway, AiClientService, ReportService],
})
export class FamilyModule {}
