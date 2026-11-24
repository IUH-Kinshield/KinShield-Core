import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { FamilyGateway } from '../family/family.gateway.js';
import { FamilyService } from '../family/family.service.js';
import { ReportService } from '../report/report.service.js';
import { XRayService } from './xray.service.js';

@Controller('api')
export class XRayController {
  constructor(
    private readonly xrayService: XRayService,
    private readonly reportService: ReportService,
    private readonly familyService: FamilyService,
    private readonly familyGateway: FamilyGateway,
  ) {}

  @Post('xray')
  @UseInterceptors(
    FileInterceptor('image', {
      limits: { fileSize: 5 * 1024 * 1024 },
    }),
  )
  async runXRay(
    @UploadedFile()
    file: { buffer: Buffer; mimetype: string; originalname?: string } | undefined,
    @Body()
    body: {
      text?: string;
      url?: string;
      rawQrPayload?: string;
      imageBase64?: string;
      imageMime?: string;
    },
  ) {
    let imageBuffer = file?.buffer;
    let imageMime = file?.mimetype;

    if (!imageBuffer && body?.imageBase64) {
      const cleaned = body.imageBase64.includes(',')
        ? body.imageBase64.split(',')[1]
        : body.imageBase64;
      imageBuffer = Buffer.from(cleaned, 'base64');
      imageMime = body.imageMime ?? 'image/png';
    }

    if (!imageBuffer && !body?.text?.trim() && !body?.url?.trim() && !body?.rawQrPayload?.trim()) {
      throw new BadRequestException(
        'Vui lòng nhập tin nhắn, đường link, mã QR hoặc tải ảnh cần kiểm tra.',
      );
    }

    return this.xrayService.scan({
      text: body?.text,
      url: body?.url,
      rawQrPayload: body?.rawQrPayload,
      imageBuffer,
      imageMime,
    });
  }

  @Post('family/:roomId/escalate-xray')
  escalateXRayToFamily(
    @Param('roomId') roomId: string,
    @Body()
    body: {
      scamCategory: string;
      riskScore: number;
      verdict: string;
      voiceWarningScript?: string;
      targetAccount?: string;
      amountVnd?: number;
    },
  ) {
    const state = this.familyService.escalateFromXRay({
      roomId,
      scamCategory: body.scamCategory || 'Cảnh báo X-Ray Zero-Day',
      riskScore: body.riskScore ?? 92,
      verdict: body.verdict || 'Phát hiện link/ảnh lừa đảo nguy hiểm',
      voiceWarningScript: body.voiceWarningScript,
      targetAccount: body.targetAccount,
      amountVnd: body.amountVnd,
    });

    this.familyGateway.broadcastEmergency(state);

    this.reportService.record({
      source: 'XRAY',
      roomId: state.roomId,
      scamCategory: body.scamCategory || 'Cảnh báo X-Ray Zero-Day',
      riskScore: state.riskScore,
      level: state.level,
      summary: body.verdict || 'Đã chuyển cảnh báo X-Ray sang Máy Con',
      indicators: body.targetAccount ? [`Đích: ${body.targetAccount}`] : [],
      amountProtectedVnd: body.amountVnd,
      status: 'ESCALATED_TO_GUARDIAN',
    });

    return { ok: true, roomId: state.roomId, status: state.status };
  }

  @Get('reports')
  getReports() {
    return {
      total: this.reportService.list().length,
      reports: this.reportService.list(),
    };
  }

  @Delete('reports')
  clearReports() {
    return this.reportService.clear();
  }
}
