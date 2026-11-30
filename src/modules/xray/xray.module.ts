// Module Lớp 1 X-Ray kết nối tầng lọc nhanh Core với KinShield-AI.
import { Module } from '@nestjs/common';
import { CoSignModule } from '@/modules/co-sign/co-sign.module.js';
import { Tier1XRayPrescreenService } from '@/modules/xray/application/services/tier1-xray-prescreen.service.js';
import { XRayService } from '@/modules/xray/application/services/xray.service.js';
import { KinShieldAiXRayClient } from '@/modules/xray/infrastructure/clients/kinshield-ai-xray.client.js';
import { XRayController } from '@/modules/xray/presentation/controllers/xray.controller.js';

@Module({
    imports: [CoSignModule],
    controllers: [XRayController],
    providers: [Tier1XRayPrescreenService, KinShieldAiXRayClient, XRayService],
    exports: [XRayService],
})
export class XRayModule {}
