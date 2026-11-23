import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  Post,
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { Response } from 'express';
import { AiClientService } from '../ai-client/ai-client.service.js';
import { FamilyService } from './family.service.js';

@Controller('api')
export class FamilyController {
  constructor(
    private readonly familyService: FamilyService,
    private readonly aiClient: AiClientService,
  ) {}

  @Get('health')
  async getHealth() {
    const ai = await this.aiClient.checkHealth();
    return {
      service: 'kinshield-api',
      status: 'ok',
      timestamp: new Date().toISOString(),
      aiService: ai,
    };
  }

  @Get('family/:roomId')
  getRoomState(@Param('roomId') roomId: string) {
    return this.familyService.getOrCreateRoom(roomId);
  }

  @Post('family/:roomId/reset')
  resetRoom(@Param('roomId') roomId: string) {
    return this.familyService.resetRoom(roomId);
  }

  @Post('tts')
  async generateTts(
    @Body() body: { text?: string; voice?: string },
    @Res() res: Response,
  ) {
    const text = body?.text?.trim();
    if (!text) {
      throw new BadRequestException('text is required');
    }
    const audio = await this.aiClient.synthesizeTts(text, body.voice);
    if (!audio) {
      throw new ServiceUnavailableException('TTS service unavailable');
    }
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(audio);
  }
}
