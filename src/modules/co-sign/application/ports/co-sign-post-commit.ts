// Cổng đồng bộ dữ liệu pending sau khi đọc trạng thái PostgreSQL.
import type { CoSignView } from '@/modules/co-sign/application/co-sign.types.js';

export const CO_SIGN_PENDING_CACHE = Symbol('CO_SIGN_PENDING_CACHE');

export type CoSignPendingCache = {
    reconcile(views: CoSignView[], databaseNow: Date): Promise<void>;
    remove(requestIds: string[]): Promise<void>;
};
