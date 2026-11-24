import { Module } from '@nestjs/common';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { FamilyModule } from './family/family.module.js';
import { XRayModule } from './xray/xray.module.js';

@Module({
  imports: [FamilyModule, XRayModule],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
