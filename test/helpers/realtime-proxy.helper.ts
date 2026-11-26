// Proxy loopback cho E2E. Chuyển polling và HTTP Upgrade tới cùng một Core local.
import { once } from 'node:events';
import { createServer, request, type IncomingMessage } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';

// Khởi tạo proxy tạm trên cổng ngẫu nhiên và đóng toàn bộ kết nối khi suite kết thúc.
export async function startRealtimeTestProxy(target: URL) {
    // Giữ đường dẫn, query, Origin và các header Upgrade mà client thực sự gửi.
    const forward = (incoming: IncomingMessage) =>
        request({
            hostname: target.hostname,
            port: target.port,
            method: incoming.method,
            path: incoming.url,
            headers: { ...incoming.headers, host: target.host },
        });

    const sockets = new Set<Socket>();
    const proxy = createServer((incoming, outgoing) => {
        const upstream = forward(incoming);
        upstream.on('response', (response) => {
            outgoing.writeHead(response.statusCode ?? 502, response.headers);
            response.pipe(outgoing);
        });
        upstream.on('error', () => outgoing.destroy());
        incoming.pipe(upstream);
    });
    proxy.on('connection', (socket) => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
    });

    // Sau khi upstream nâng cấp, giữ nguyên frame hai chiều giữa client và Core.
    proxy.on('upgrade', (incoming, downstream, bufferedRequest) => {
        const upstream = forward(incoming);
        upstream.on('upgrade', (response, upstreamSocket, bufferedResponse) => {
            const headers = [
                `HTTP/${response.httpVersion} ${response.statusCode} ${response.statusMessage}`,
            ];
            for (
                let index = 0;
                index < response.rawHeaders.length;
                index += 2
            ) {
                headers.push(
                    `${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}`,
                );
            }
            downstream.write(`${headers.join('\r\n')}\r\n\r\n`);
            downstream.write(bufferedResponse);
            upstreamSocket.write(bufferedRequest);
            upstreamSocket.on('error', () => downstream.destroy());
            downstream.pipe(upstreamSocket).pipe(downstream);
            downstream.once('close', () => upstreamSocket.destroy());
        });
        // Kết thúc transport với kết nối bị Core từ chối hoặc upstream ngừng nghe.
        upstream.on('response', (response) => {
            response.resume();
            downstream.destroy();
        });
        upstream.on('error', () => downstream.destroy());
        downstream.on('error', () => upstream.destroy());
        upstream.end();
    });

    proxy.listen(0, '127.0.0.1');
    await once(proxy, 'listening');
    return {
        url: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
        // Chủ động dọn cả kết nối đã Upgrade vì HTTP close không dọn các socket đó.
        close: () => {
            for (const socket of sockets) socket.destroy();
            return new Promise<void>((resolve, reject) => {
                proxy.close((error) => (error ? reject(error) : resolve()));
            });
        },
    };
}
