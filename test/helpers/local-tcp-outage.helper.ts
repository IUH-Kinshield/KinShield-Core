// Chuyển TCP riêng cho app E2E để ngắt kết nối mà không dừng LocalStack.
import {
    createConnection,
    createServer,
    type AddressInfo,
    type Socket,
} from 'node:net';

export type LocalTcpOutageRelay = {
    url: string;
    interrupt(): void;
    restore(): void;
    close(): Promise<void>;
};

// Relay chỉ đến dịch vụ loopback đã chọn. PostgreSQL còn phải đúng database E2E.
// Chỉ suite đã khóa prefix dùng Redis relay. Giữ chuỗi kết nối và dữ liệu ngoài log.
export async function startLocalTcpOutageRelay(
    connectionUrl: string,
    service: 'postgres' | 'redis',
): Promise<LocalTcpOutageRelay> {
    const target = new URL(connectionUrl);
    const validTarget =
        service === 'postgres'
            ? ['postgres:', 'postgresql:'].includes(target.protocol) &&
              target.pathname === '/kinshield_core_auth_e2e'
            : ['redis:', 'rediss:'].includes(target.protocol);
    if (
        !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
        !validTarget
    ) {
        throw new Error(
            'The outage relay requires an isolated local E2E connection',
        );
    }

    const sockets = new Set<Socket>();
    let available = true;

    // Hủy hai đầu khi có lỗi hoặc một socket đóng, tránh giữ connection sau ca test.
    const server = createServer((client) => {
        if (!available) {
            client.destroy();
            return;
        }
        const upstream = createConnection({
            host: target.hostname.replace(/^\[|\]$/g, ''),
            port: Number(target.port || (service === 'postgres' ? 5432 : 6379)),
        });
        sockets.add(client);
        sockets.add(upstream);
        const disconnect = () => {
            sockets.delete(client);
            sockets.delete(upstream);
            client.destroy();
            upstream.destroy();
        };
        client.once('error', disconnect).once('close', disconnect);
        upstream.once('error', disconnect).once('close', disconnect);
        client.pipe(upstream).pipe(client);
    });
    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => {
            server.removeListener('error', reject);
            resolve();
        });
    });

    const relayUrl = new URL(target);
    relayUrl.hostname = '127.0.0.1';
    relayUrl.port = String((server.address() as AddressInfo).port);

    // Cắt đúng connection dưới quyền relay. Lần thử mới bị từ chối cho tới khi restore.
    function interrupt(): void {
        available = false;
        for (const socket of sockets) socket.destroy();
    }

    return {
        url: relayUrl.toString(),
        interrupt,
        // Connection mới đi vào dịch vụ thật để app tự kết nối lại.
        restore: () => {
            available = true;
        },
        // Hủy các connection rồi đợi cổng test đóng hẳn.
        close: async () => {
            interrupt();
            await new Promise<void>((resolve, reject) => {
                server.close((error) => (error ? reject(error) : resolve()));
            });
        },
    };
}
