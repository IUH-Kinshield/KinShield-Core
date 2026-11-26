// Dùng danh sách CORS chung cho cả polling và nâng cấp WebSocket của Socket.IO.
import type { INestApplication } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { Server, ServerOptions } from 'socket.io';

// Gắn Socket.IO vào HTTP server hiện tại, giữ đường dẫn mặc định /socket.io.
export class ApiSocketIoAdapter extends IoAdapter {
    constructor(
        app: INestApplication,
        private readonly origins: string[],
    ) {
        super(app);
    }

    // CORS xử lý polling; allowRequest kiểm tra Origin khi WebSocket mở trực tiếp.
    // App native có thể không gửi Origin và vẫn phải qua xác thực ở namespace.
    override createIOServer(
        port: number | undefined,
        options?: ServerOptions,
    ): Server {
        return super.createIOServer(port, {
            ...options,
            cors: { origin: this.origins, credentials: true },
            allowRequest: (request, callback) => {
                const { origin } = request.headers;
                callback(
                    null,
                    origin === undefined || this.origins.includes(origin),
                );
            },
        } as ServerOptions);
    }
}
