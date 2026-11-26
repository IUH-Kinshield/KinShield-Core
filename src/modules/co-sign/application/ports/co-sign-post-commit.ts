// Hợp đồng dữ liệu tạm và thông báo nội bộ sau khi PostgreSQL commit.
import type {
    CoSignStatus,
    CoSignView,
} from '@/modules/co-sign/application/model/co-sign.types.js';

export const CO_SIGN_UPDATE_PUBLISHER = Symbol('CO_SIGN_UPDATE_PUBLISHER');
export const CO_SIGN_PENDING_CACHE = Symbol('CO_SIGN_PENDING_CACHE');

export type CoSignUpdate = {
    familyId: string;
    requestId: string;
    status: CoSignStatus;
    version: number;
    occurredAt: Date;
};

export type CoSignUpdatePublisher = {
    publish(update: CoSignUpdate): Promise<void>;
    disconnectMembership(familyId: string, membershipId: string): void;
};

export type CoSignPendingCache = {
    reconcile(views: CoSignView[], databaseNow: Date): Promise<void>;
    remove(requestIds: string[]): Promise<void>;
};

// Chỉ chuyển metadata cần để thông báo, và lấy thời gian từ transaction đã quyết định.
export function toCoSignUpdate(
    view: Pick<CoSignView, 'id' | 'familyId' | 'status' | 'version'>,
    occurredAt: Date,
): CoSignUpdate {
    return {
        familyId: view.familyId,
        requestId: view.id,
        status: view.status,
        version: view.version,
        occurredAt,
    };
}
