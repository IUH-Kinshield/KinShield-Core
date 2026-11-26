// Subscription Co-Sign chỉ đọc: socket nhận metadata còn mọi quyết định đi qua HTTP.
import { Inject, Logger } from '@nestjs/common';
import {
    WebSocketGateway,
    type OnGatewayConnection,
    type OnGatewayDisconnect,
    type OnGatewayInit,
} from '@nestjs/websockets';
import { isUUID } from 'class-validator';
import type { Namespace, Socket } from 'socket.io';
import {
    AUTH_REALTIME_ACCESS,
    type AuthRealtimeAccess,
    type AuthRealtimeIdentity,
} from '@/modules/auth/application/ports/auth-realtime-access.js';
import type {
    CoSignUpdate,
    CoSignUpdatePublisher,
} from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import {
    CO_SIGN_NAMESPACE,
    CO_SIGN_UPDATED,
    toCoSignEvent,
    type CoSignEvent,
} from '@/modules/co-sign/application/realtime/co-sign-event.js';
import { TypeOrmCoSignRealtimeRepository } from '@/modules/co-sign/infrastructure/repositories/typeorm-co-sign-realtime.repository.js';

type NoEvents = Record<never, never>;
type OutgoingEvents = { [CO_SIGN_UPDATED]: (event: CoSignEvent) => void };
type Subscription = AuthRealtimeIdentity & {
    familyId: string;
    membershipId: string;
};
type FamilySocket = Socket<NoEvents, OutgoingEvents, NoEvents, Subscription>;
type FamilyNamespace = Namespace<
    NoEvents,
    OutgoingEvents,
    NoEvents,
    Subscription
>;
type ConnectErrorCode =
    'UNAUTHORIZED' | 'FAMILY_FORBIDDEN' | 'REALTIME_UNAVAILABLE';

// Trong adapter nội bộ, phòng chỉ chứa các socket cùng family đã qua kiểm tra quyền.
function familyRoom(familyId: string): string {
    return `family:${familyId}`;
}

// Gắn phòng thu hồi với ID membership, kể cả khi người dùng được ghép lại bằng một ID mới.
function membershipRoom(familyId: string, membershipId: string): string {
    return `${familyRoom(familyId)}:membership:${membershipId}`;
}

// Tách mã lỗi kết nối ổn định, giữ lỗi JWT và cơ sở dữ liệu ở phía Core.
function connectError(
    code: ConnectErrorCode,
): Error & { data: { code: ConnectErrorCode } } {
    return Object.assign(new Error(code), { data: { code } });
}

// Mobile truyền JWT trong auth.token, proxy/client khác có thể dùng header Bearer chuẩn.
// Khi có Authorization, chỉ đọc header đó để tránh thông tin xác thực mâu thuẫn.
function handshakeToken(socket: FamilySocket): string | null {
    const header = socket.handshake.headers.authorization;
    const rawToken: unknown =
        header === undefined
            ? socket.handshake.auth.token
            : /^Bearer ([^\s]+)$/i.exec(header)?.[1];
    return typeof rawToken === 'string' &&
        rawToken.length > 0 &&
        rawToken.length <= 4096
        ? rawToken
        : null;
}

// Core quyết định phòng từ membership, kiểm tra lại phiên và quyền trước mỗi lần phát.
@WebSocketGateway({ namespace: CO_SIGN_NAMESPACE })
export class CoSignRealtimeGateway
    implements
        OnGatewayInit<FamilyNamespace>,
        OnGatewayConnection<FamilySocket>,
        OnGatewayDisconnect<FamilySocket>,
        CoSignUpdatePublisher
{
    private readonly logger = new Logger(CoSignRealtimeGateway.name);
    private readonly expiryTimers = new Map<string, NodeJS.Timeout>();
    private namespace?: FamilyNamespace;

    constructor(
        @Inject(AUTH_REALTIME_ACCESS) private readonly auth: AuthRealtimeAccess,
        private readonly memberships: TypeOrmCoSignRealtimeRepository,
    ) {}

    // Từ chối trước khi Socket.IO công nhận kết nối. Lỗi phụ thuộc không mở quyền.
    afterInit(namespace: FamilyNamespace): void {
        this.namespace = namespace;
        namespace.use((socket, next) => {
            void this.authorize(socket).then(
                (error) => next(error),
                () => {
                    this.logger.warn('co_sign_realtime_authorization_failed');
                    next(connectError('REALTIME_UNAVAILABLE'));
                },
            );
        });
    }

    // Xác thực JWT trước khi tra family. Vai trò client gửi kèm không dùng để cấp quyền.
    private async authorize(socket: FamilySocket): Promise<Error | undefined> {
        const token = handshakeToken(socket);
        const identity = token && (await this.auth.verifyRealtime(token));
        if (!identity) return connectError('UNAUTHORIZED');

        const familyId: unknown = socket.handshake.auth.familyId;
        if (typeof familyId !== 'string' || !isUUID(familyId, '4'))
            return connectError('FAMILY_FORBIDDEN');
        const normalizedFamilyId = familyId.toLowerCase();
        const membership = await this.memberships.activeMembership(
            normalizedFamilyId,
            identity.userId,
        );
        if (!membership) return connectError('FAMILY_FORBIDDEN');

        // I/O xác thực và tra membership có thể kéo dài qua thời điểm hết hạn.
        if (identity.expiresAtMs <= Date.now())
            return connectError('UNAUTHORIZED');
        socket.data = {
            ...identity,
            familyId: normalizedFamilyId,
            membershipId: membership.id,
        };
    }

    // Đặt timer để đóng cả socket đang rảnh và xác nhận quyền sau khi tham gia phòng.
    // Kiểm tra lần hai xử lý khi lệnh thu hồi commit giữa middleware và lúc tham gia phòng.
    async handleConnection(socket: FamilySocket): Promise<void> {
        const { familyId, membershipId, userId, expiresAtMs } = socket.data;
        const timer = setTimeout(
            () => socket.disconnect(),
            Math.max(0, expiresAtMs - Date.now()),
        );
        this.expiryTimers.set(socket.id, timer.unref());

        try {
            await socket.join([
                familyRoom(familyId),
                membershipRoom(familyId, membershipId),
            ]);
            const membership = await this.memberships.activeMembership(
                familyId,
                userId,
            );
            if (membership?.id !== membershipId) socket.disconnect();
        } catch {
            this.logger.warn('co_sign_realtime_subscription_failed');
            socket.disconnect();
        }
    }

    // Dọn timer ngay khi client ngắt, bị thu hồi hoặc hết hạn.
    handleDisconnect(socket: FamilySocket): void {
        clearTimeout(this.expiryTimers.get(socket.id));
        this.expiryTimers.delete(socket.id);
    }

    // Đóng thiết bị của membership đã thu hồi sau commit, kể cả khi không có yêu cầu pending.
    disconnectMembership(familyId: string, membershipId: string): void {
        this.namespace
            ?.in(membershipRoom(familyId, membershipId))
            .disconnectSockets();
    }

    // Kết nối giữ danh tính JWT đã xác thực từ handshake, nên không phải xác minh lại chữ ký khi phát.
    // Sau khóa family, PostgreSQL kiểm tra membership và phiên trước khi trả quyền gửi.
    // Đối chiếu exp ngay lúc gửi để loại token hết hạn trong lúc chờ database.
    async publish(update: CoSignUpdate): Promise<void> {
        const namespace = this.namespace;
        const socketIds = namespace?.adapter.rooms.get(
            familyRoom(update.familyId),
        );
        if (!namespace || !socketIds?.size) return;

        const clients: FamilySocket[] = [];
        for (const id of socketIds) {
            const socket = namespace.sockets.get(id);
            if (socket?.connected) clients.push(socket);
        }
        if (clients.length === 0) return;

        const event = toCoSignEvent(update);
        await this.memberships.withCurrentViewers(
            update,
            clients.map(({ data }) => data),
            (membershipIds, sessionIds) => {
                for (const socket of clients) {
                    // Client có thể đã rời phòng trong lúc chờ khóa. Phiên mất quyền thì đóng ngay khi phát hiện.
                    if (!socket.connected) continue;
                    const { expiresAtMs, membershipId, sessionId } =
                        socket.data;
                    if (
                        expiresAtMs <= Date.now() ||
                        !sessionIds.has(sessionId)
                    ) {
                        socket.disconnect();
                        continue;
                    }
                    if (membershipIds.has(membershipId))
                        socket.emit(CO_SIGN_UPDATED, event);
                }
            },
        );
    }
}
