// Tra quyền sử dụng refresh family của các danh tính JWT đã xác thực qua cùng connection PostgreSQL.
import type { EntityManager } from 'typeorm';
import type { AuthRealtimeIdentity } from '@/modules/auth/application/ports/auth-realtime-access.js';

// Dùng một snapshot để kiểm tra trạng thái tài khoản, authVersion và refresh family còn hiệu lực.
// Các bản ghi đã xoay vẫn tham chiếu cùng family, nên logout chặn toàn bộ access JWT của phiên.
// Adapter Co-Sign truyền manager của transaction đang giữ khóa family để đọc sau lúc chờ khóa.
export async function findActiveRealtimeSessionIds(
    manager: EntityManager,
    identities: readonly AuthRealtimeIdentity[],
): Promise<ReadonlySet<string>> {
    const candidates = identities.map(({ userId, sessionId, authVersion }) => ({
        userId,
        sessionId,
        authVersion,
    }));
    const rows = await manager.query<{ sessionId: string }[]>(
        `SELECT DISTINCT candidate."sessionId"
        FROM jsonb_to_recordset($1::jsonb) AS candidate("userId" uuid, "sessionId" text, "authVersion" integer)
        JOIN auth_users account ON account.id = candidate."userId"
            AND account.status = 'active' AND account.auth_version = candidate."authVersion"
        WHERE EXISTS (
            SELECT 1 FROM auth_refresh_tokens refresh
            WHERE refresh.user_id = candidate."userId"::text
                AND refresh.claims ->> 'authSessionId' = candidate."sessionId"
                AND refresh.expires_at > statement_timestamp()
                AND refresh.family_expires_at > statement_timestamp()
                AND NOT EXISTS (
                    SELECT 1 FROM auth_revoked_refresh_families revoked
                    WHERE revoked.family_id = refresh.family_id
                )
        )`,
        [JSON.stringify(candidates)],
    );
    return new Set(rows.map(({ sessionId }) => sessionId));
}
