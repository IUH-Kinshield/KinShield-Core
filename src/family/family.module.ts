import { Module } from '@nestjs/common';
import { AiClientService } from '../ai-client/ai-client.service.js';
import { FamilyController } from './family.controller.js';
import { FamilyGateway } from './family.gateway.js';
import { FamilyService } from './family.service.js';

@Module({
  controllers: [FamilyController],
  providers: [AiClientService, FamilyService, FamilyGateway],
  exports: [FamilyService, AiClientService],
})
export class FamilyModule {}
