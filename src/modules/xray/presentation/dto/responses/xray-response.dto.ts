// Hợp đồng phản hồi chuẩn hóa của Lớp 1 X-Ray trả về cho Mobile và Web.
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export type XRayRiskLevel = 'SAFE' | 'WARN' | 'BLOCK' | 'LOCKDOWN';

export class XRayAgentFindingDto {
    @ApiProperty({ example: 'Agent 1 • Intake & OCR / VietQR' })
    agent!: string;

    @ApiProperty({ example: 'NGUY HIỂM' })
    status!: string;

    @ApiProperty({ example: 92 })
    score!: number;

    @ApiProperty({
        example: 'Phát hiện yêu cầu mã OTP hoặc tệp .apk ngoài kho.',
    })
    detail!: string;
}

export class XRayVietQrDto {
    @ApiProperty({ example: 'A000000727' })
    aid!: string;

    @ApiProperty({ example: '970436' })
    bankBin!: string;

    @ApiProperty({ example: 'Vietcombank' })
    bankName!: string;

    @ApiProperty({ example: '0123456789' })
    accountNumber!: string;

    @ApiPropertyOptional({ example: 5000000, nullable: true })
    amountVnd!: number | null;

    @ApiProperty({ example: 'COC PHONG 1' })
    purpose!: string;

    @ApiPropertyOptional({ example: true, nullable: true })
    crcValid!: boolean | null;

    @ApiProperty({ example: true })
    isDynamic!: boolean;
}

export class XRayTier1SignalsDto {
    @ApiProperty({ example: 78 })
    riskScore!: number;

    @ApiProperty({ type: [String] })
    flags!: string[];

    @ApiPropertyOptional({ type: XRayVietQrDto, nullable: true })
    vietQr!: XRayVietQrDto | null;
}

export class XRayAnalysisResponseDto {
    @ApiProperty({ example: 94 })
    riskScore!: number;

    @ApiProperty({ enum: ['SAFE', 'WARN', 'BLOCK', 'LOCKDOWN'] })
    level!: XRayRiskLevel;

    @ApiProperty({ example: 'Giả mạo Công an / Dịch vụ công VNeID' })
    scamCategory!: string;

    @ApiProperty({
        example: 'Phát hiện nguy cơ cao: Giả mạo Công an / Dịch vụ công VNeID',
    })
    verdict!: string;

    @ApiProperty({
        example:
            'Cô chú dừng lại nhé, tuyệt đối không bấm link lạ và không đọc 6 số OTP.',
    })
    elderlyVoiceScript!: string;

    @ApiProperty({ type: [String] })
    recommendedActions!: string[];

    @ApiProperty({ type: [XRayAgentFindingDto] })
    findings!: XRayAgentFindingDto[];

    @ApiProperty({ type: XRayTier1SignalsDto })
    tier1Signals!: XRayTier1SignalsDto;

    @ApiPropertyOptional({ type: Object, nullable: true })
    forensics!: Record<string, unknown> | null;

    @ApiProperty({ type: [Object] })
    matchedPatterns!: Record<string, unknown>[];

    @ApiProperty({ example: 'claude-sonnet-4-20250514' })
    engine!: string;

    @ApiProperty({ example: '2026-11-28T02:40:00.000Z' })
    analyzedAt!: string;

    @ApiPropertyOptional({
        format: 'uuid',
        description:
            'Mã đánh giá ngắn hạn cho giao dịch Co-Sign của chính người phân tích.',
    })
    riskAssessmentId?: string;

    @ApiPropertyOptional({
        format: 'uuid',
        description:
            'Tham chiếu người nhận mô phỏng đi cùng mã đánh giá khi Core đọc được VietQR hợp lệ.',
    })
    riskRecipientRef?: string;
}
