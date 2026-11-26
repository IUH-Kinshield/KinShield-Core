// Kiểm tra vòng đời scheduler bằng đồng hồ giả, độc lập với truy vấn và timer thật.
import { Logger } from '@nestjs/common';
import { CoSignExpirationService } from '@/modules/co-sign/application/services/co-sign-expiration.service.js';
import { CoSignPostCommitService } from '@/modules/co-sign/application/services/co-sign-post-commit.service.js';
import { CoSignExpirationWorker } from '@/modules/co-sign/infrastructure/workers/co-sign-expiration.worker.js';

const options = { intervalMs: 1_000, batchSize: 2 };

// Giữ service thật để kiểm pipeline lô; giả lập cổng PostgreSQL và hậu commit cho unit test.
function createWorkerFixture() {
    const findDue = vi.fn<() => Promise<[]>>().mockResolvedValue([]);
    const expiration = new CoSignExpirationService(
        { findDue, expire: vi.fn() },
        new CoSignPostCommitService(
            { reconcile: vi.fn(), remove: vi.fn() },
            { publish: vi.fn(), disconnectMembership: vi.fn() },
        ),
        options,
    );
    return { target: new CoSignExpirationWorker(expiration, options), findDue };
}

describe('CoSignExpirationWorker', () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    // Lỗi quét lúc bootstrap không tắt worker. Lô kế tiếp vẫn chạy theo khoảng đã cấu hình.
    it('retries a failed scan and stops scheduling at shutdown', async () => {
        const { target, findDue } = createWorkerFixture();
        findDue.mockRejectedValueOnce(new Error('synthetic DB outage'));
        const warning = vi
            .spyOn(Logger.prototype, 'warn')
            .mockImplementation(() => undefined);
        target.onApplicationBootstrap();
        await vi.advanceTimersByTimeAsync(0);
        expect(findDue).toHaveBeenCalledTimes(1);
        expect(warning).toHaveBeenCalledWith(
            expect.objectContaining({
                event: 'co_sign_expiration_scan_failed',
            }),
        );
        await vi.advanceTimersByTimeAsync(options.intervalMs);
        expect(findDue).toHaveBeenCalledTimes(2);
        expect(findDue).toHaveBeenLastCalledWith(options.batchSize);
        await target.onModuleDestroy();
        await vi.advanceTimersByTimeAsync(options.intervalMs * 2);
        expect(findDue).toHaveBeenCalledTimes(2);
    });

    // Một lô chậm không tạo lô chồng; shutdown chờ lô đang giữ kết nối kết thúc rồi mới trả về.
    it('keeps one batch in flight and waits for it during shutdown', async () => {
        const { target, findDue } = createWorkerFixture();
        let finishBatch!: (value: []) => void;
        const batch = new Promise<[]>((resolve) => {
            finishBatch = resolve;
        });
        findDue.mockReturnValueOnce(batch);
        target.onApplicationBootstrap();
        await vi.advanceTimersByTimeAsync(options.intervalMs * 3);
        expect(findDue).toHaveBeenCalledTimes(1);
        const stopped = vi.fn();
        const shutdown = target.onModuleDestroy().then(stopped);
        await vi.advanceTimersByTimeAsync(0);
        expect(stopped).not.toHaveBeenCalled();
        finishBatch([]);
        await shutdown;
        expect(stopped).toHaveBeenCalledOnce();
        await vi.advanceTimersByTimeAsync(options.intervalMs * 2);
        expect(findDue).toHaveBeenCalledTimes(1);
    });
});
