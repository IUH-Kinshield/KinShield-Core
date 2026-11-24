import { Controller, Get, Header } from '@nestjs/common';
import { AiClientService } from '../ai-client/ai-client.service.js';

@Controller()
export class HealthController {
  private readonly startedAt = Date.now();

  constructor(private readonly aiClient: AiClientService) {}

  @Get(['health', 'api/health'])
  @Header('Cache-Control', 'no-store')
  async checkHealth() {
    const ai = await this.aiClient.checkHealth();
    return {
      service: 'kinshield-core',
      status: 'ok',
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      timestamp: new Date().toISOString(),
      aiService: ai,
    };
  }
}
