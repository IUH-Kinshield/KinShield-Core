// Lịch quét deadline chạy cùng vòng đời Core, khởi động lại từ PostgreSQL.
import {
    Inject,
    Injectable,
    Logger,
    type OnApplicationBootstrap,
    type OnModuleDestroy,
} from '@nestjs/common';
import {
    CO_SIGN_EXPIRATION_OPTIONS,
    CoSignExpirationService,
    type CoSignExpirationOptions,
} from '@/modules/co-sign/application/services/co-sign-expiration.service.js';

// Một vòng quét mỗi lần trong một Core. Các instance khác cùng dùng khóa PostgreSQL.
@Injectable()
export class CoSignExpirationWorker
    implements OnApplicationBootstrap, OnModuleDestroy
{
    private readonly logger = new Logger(CoSignExpirationWorker.name);
    private timer?: NodeJS.Timeout;
    private running?: Promise<void>;
    private stopping = false;

    constructor(
        private readonly expiration: CoSignExpirationService,
        @Inject(CO_SIGN_EXPIRATION_OPTIONS)
        private readonly options: CoSignExpirationOptions,
    ) {}

    // Chạy ngay sau bootstrap để xử lý các yêu cầu hết hạn lúc Core ngừng.
    onApplicationBootstrap(): void {
        if (this.options.intervalMs > 0) this.schedule(0);
    }

    // Dừng đặt lịch mới, chờ lô đang chạy trước khi Nest đóng DataSource.
    async onModuleDestroy(): Promise<void> {
        this.stopping = true;
        clearTimeout(this.timer);
        await this.running;
    }

    // Chỉ lên lịch sau khi lô trước kết thúc, kể cả khi PostgreSQL tạm mất kết nối.
    private schedule(delay: number): void {
        if (this.stopping) return;
        this.timer = setTimeout(() => {
            this.running = this.scan();
        }, delay).unref();
    }

    // Log sự kiện và giờ chạy; lỗi driver có thể chứa thông tin kết nối nên giữ ngoài log này.
    private async scan(): Promise<void> {
        try {
            await this.expiration.runBatch();
        } catch {
            this.logger.warn({
                event: 'co_sign_expiration_scan_failed',
                occurredAt: new Date().toISOString(),
            });
        } finally {
            this.schedule(this.options.intervalMs);
        }
    }
}
