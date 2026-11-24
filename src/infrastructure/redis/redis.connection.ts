// Sở hữu kết nối Redis dùng chung và dừng khởi động nếu không thể áp dụng giới hạn auth phân tán.
import {
    Injectable,
    Logger,
    OnModuleDestroy,
    OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Redis } from 'ioredis';

// Dùng một client có timeout hữu hạn cho throttle và giới hạn đăng nhập theo tài khoản.
@Injectable()
export class RedisConnection implements OnModuleInit, OnModuleDestroy {
    private readonly logger = new Logger(RedisConnection.name);
    readonly client: Redis;

    constructor(configService: ConfigService) {
        this.client = new Redis(configService.getOrThrow<string>('REDIS_URL'), {
            connectTimeout: 5_000,
            commandTimeout: 5_000,
            maxRetriesPerRequest: 1,
            enableOfflineQueue: false,
            retryStrategy: (attempt) => Math.min(attempt * 100, 1_000),
        });

        // Chỉ ghi log tổng quát vì URL kết nối có thể chứa thông tin xác thực.
        this.client.on('error', () => {
            this.logger.error('Redis connection reported an error');
        });
    }

    // Kiểm tra Redis ngay lúc khởi động để các bản Core không âm thầm dùng bộ đếm riêng từng process.
    async onModuleInit(): Promise<void> {
        await this.client.ping();
    }

    // Đóng socket khi dừng êm; nếu kết nối chưa sẵn sàng thì ngắt thẳng để process không bị treo.
    async onModuleDestroy(): Promise<void> {
        if (this.client.status === 'ready') {
            await this.client.quit();
            return;
        }
        this.client.disconnect();
    }
}
