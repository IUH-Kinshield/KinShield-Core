import { Module } from '@nestjs/common';
import { FamilyModule } from '../family/family.module.js';
import { Tier1ForensicsService } from './tier1-forensics.service.js';
import { XRayController } from './xray.controller.js';
import { XRayService } from './xray.service.js';

@Module({
  imports: [FamilyModule],
  controllers: [XRayController],
  providers: [Tier1ForensicsService, XRayService],
})
export class XRayModule {}
