import { Controller, Get } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Public } from '@nestjs/authentication';
import { SkipThrottle } from '@nestjs/throttler';

@ApiTags('Health')
@Controller('health')
export class HealthController {
    @Get()
    @Public()
    @SkipThrottle()
    @ApiOperation({ summary: 'Kiểm tra ứng dụng đang hoạt động' })
    @ApiOkResponse({ description: 'Tiến trình API đang hoạt động.' })
    // Trả metadata nhẹ để monitor xác nhận process còn nhận request và biết thời gian chạy.
    getHealth() {
        return {
            status: 'ok',
            timestamp: new Date().toISOString(),
            uptimeSeconds: Math.floor(process.uptime()),
        };
    }
}
