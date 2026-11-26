// Lưu session, refresh family và email token một lần bằng thao tác PostgreSQL nguyên tử.
import { Inject, Injectable } from '@nestjs/common';
import { AuthenticationStorage } from '@nestjs/authentication';
import type {
    EmailTokenPurpose,
    EmailTokenRecord,
    EmailTokenStore,
    RefreshTokenRecord,
    RefreshTokenStore,
    SessionRecord,
    SessionStore,
} from '@nestjs/authentication';
import { DataSource, LessThanOrEqual } from 'typeorm';
import { AuthEmailTokenEntity } from '@/database/entities/auth/auth-email-token.entity.js';
import { AuthRefreshTokenEntity } from '@/database/entities/auth/auth-refresh-token.entity.js';
import { AuthRevokedTokenFamilyEntity } from '@/database/entities/auth/auth-revoked-token-family.entity.js';
import { AuthSessionEntity } from '@/database/entities/auth/auth-session.entity.js';
import type { AuthRealtimeIdentity } from '@/modules/auth/application/ports/auth-realtime-access.js';
import { findActiveRealtimeSessionIds } from '@/modules/auth/infrastructure/authentication-store/active-realtime-sessions.js';
import { AUTH_EMAIL_TOKEN_MAX_PENDING } from './authentication-store.constants.js';

// Dùng chung adapter để ba loại trạng thái auth tuân thủ cùng transaction và chính sách dọn dữ liệu.
@Injectable()
export class TypeOrmAuthenticationStore
    implements SessionStore, RefreshTokenStore, EmailTokenStore
{
    private readonly sessions;
    private readonly refreshTokens;
    private readonly revokedFamilies;
    private readonly emailTokens;

    constructor(
        private readonly dataSource: DataSource,
        authenticationStorage: AuthenticationStorage,
        @Inject(AUTH_EMAIL_TOKEN_MAX_PENDING)
        private readonly maxPendingEmailTokens: number,
    ) {
        this.sessions = dataSource.getRepository(AuthSessionEntity);
        this.refreshTokens = dataSource.getRepository(AuthRefreshTokenEntity);
        this.revokedFamilies = dataSource.getRepository(
            AuthRevokedTokenFamilyEntity,
        );
        this.emailTokens = dataSource.getRepository(AuthEmailTokenEntity);

        // Đăng ký adapter thật trước khi module auth khóa các storage contract.
        authenticationStorage.registerSource({
            sessions: this,
            refreshTokens: this,
            emailTokens: this,
        });
    }

    // Đọc phiên theo hash; session metadata không bao giờ chứa token gốc.
    async getSession(id: string): Promise<SessionRecord | undefined> {
        const record = await this.sessions.findOne({ where: { id } });
        return record ? this.toSessionRecord(record) : undefined;
    }

    // Lưu phiên mới và dọn phiên đã hết hạn để storage không phình theo thời gian.
    async createSession(record: SessionRecord): Promise<void> {
        await this.sessions.delete({
            expiresAt: LessThanOrEqual(record.createdAt),
        });
        await this.dataSource.query(
            `
                INSERT INTO auth_sessions
                    (id, user_id, created_at, expires_at, last_active_at, mfa, metadata)
                VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
            `,
            [
                record.id,
                record.userId,
                record.createdAt,
                record.expiresAt,
                record.lastActiveAt,
                record.mfa ?? null,
                record.metadata == null
                    ? null
                    : JSON.stringify(record.metadata),
            ],
        );
    }

    // Chỉ cập nhật hoạt động của phiên còn tồn tại và chỉ tiến về phía trước.
    async touchSession(id: string, lastActiveAt: Date): Promise<void> {
        await this.sessions
            .createQueryBuilder()
            .update(AuthSessionEntity)
            .set({ lastActiveAt })
            .where('id = :id', { id })
            .andWhere('last_active_at < :lastActiveAt', { lastActiveAt })
            .execute();
    }

    // Xóa phiên bằng một DELETE để rotation và logout không thể cùng thắng.
    async deleteSession(id: string): Promise<boolean> {
        const result = await this.sessions.delete({ id });
        return result.affected === 1;
    }

    // Trả cả phiên hết hạn vì SessionService là nơi quyết định hiệu lực theo clock của nó.
    async listUserSessions(userId: string): Promise<SessionRecord[]> {
        const records = await this.sessions.find({ where: { userId } });
        return records.map((record) => this.toSessionRecord(record));
    }

    // Xóa toàn bộ phiên hiện có; SessionService đọc lại và lặp nếu có rotation đồng thời.
    async deleteUserSessions(userId: string): Promise<void> {
        await this.sessions.delete({ userId });
    }

    // Trả token hash đã dùng/hết hạn để TokenService tự phân loại reuse và expiry.
    async getRefreshToken(id: string): Promise<RefreshTokenRecord | undefined> {
        const record = await this.refreshTokens.findOne({ where: { id } });
        return record ? this.toRefreshTokenRecord(record) : undefined;
    }

    // Handshake dùng cùng quy tắc trạng thái phiên với lúc phát sự kiện Co-Sign.
    async isRealtimeSessionActive(
        identity: AuthRealtimeIdentity,
    ): Promise<boolean> {
        const active = await findActiveRealtimeSessionIds(
            this.dataSource.manager,
            [identity],
        );
        return active.has(identity.sessionId);
    }

    // Ghi token mới, đồng thời xóa các token/family đã quá hạn tuyệt đối.
    async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
        await this.refreshTokens.delete({
            familyExpiresAt: LessThanOrEqual(record.createdAt),
        });
        await this.revokedFamilies.delete({
            familyExpiresAt: LessThanOrEqual(record.createdAt),
        });
        await this.dataSource.query(
            `
                INSERT INTO auth_refresh_tokens
                    (id, family_id, user_id, created_at, expires_at,
                     family_expires_at, used_at, claims)
                VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
            `,
            [
                record.id,
                record.familyId,
                record.userId,
                record.createdAt,
                record.expiresAt,
                record.familyExpiresAt,
                record.usedAt ?? null,
                record.claims == null ? null : JSON.stringify(record.claims),
            ],
        );
    }

    // Compare-and-set bảo đảm đúng một request được phép dùng refresh token.
    async markRefreshTokenUsed(id: string, at: Date): Promise<boolean> {
        const result = await this.refreshTokens
            .createQueryBuilder()
            .update(AuthRefreshTokenEntity)
            .set({ usedAt: at })
            .where('id = :id', { id })
            .andWhere('used_at IS NULL')
            .execute();
        return result.affected === 1;
    }

    // Ghi revocation kể cả khi token con chưa kịp lưu; family đó vẫn bị chặn sau race.
    async revokeRefreshTokenFamily(familyId: string): Promise<void> {
        await this.dataSource.query(
            `
                INSERT INTO auth_revoked_refresh_families
                    (family_id, revoked_at, family_expires_at)
                SELECT $1, now(), COALESCE(MAX(family_expires_at), now() + interval '90 days')
                FROM auth_refresh_tokens
                WHERE family_id = $1
                ON CONFLICT (family_id) DO UPDATE
                SET revoked_at = LEAST(auth_revoked_refresh_families.revoked_at, EXCLUDED.revoked_at),
                    family_expires_at = GREATEST(auth_revoked_refresh_families.family_expires_at, EXCLUDED.family_expires_at)
            `,
            [familyId],
        );
    }

    // Kiểm tra marker bền vững thay vì chỉ đánh dấu token đang có trong bảng.
    async isRefreshTokenFamilyRevoked(familyId: string): Promise<boolean> {
        return this.revokedFamilies.exists({ where: { familyId } });
    }

    // Thu hồi mọi family có token đã lưu; tránh dùng clock của DB vì TokenService có thể dùng clock khác.
    async revokeUserRefreshTokens(userId: string): Promise<void> {
        await this.dataSource.query(
            `
                INSERT INTO auth_revoked_refresh_families
                    (family_id, revoked_at, family_expires_at)
                SELECT family_id, now(), MAX(family_expires_at)
                FROM auth_refresh_tokens
                WHERE user_id = $1
                GROUP BY family_id
                ON CONFLICT (family_id) DO NOTHING
            `,
            [userId],
        );
    }

    // Lưu token email sau khi dọn hết hạn và giới hạn số bản ghi đang chờ ở mức cấu hình.
    async saveEmailToken(record: EmailTokenRecord): Promise<void> {
        await this.dataSource.transaction(async (manager) => {
            const repository = manager.getRepository(AuthEmailTokenEntity);
            // Khóa ghi tuần tự để nhiều request song song không vượt giới hạn bản ghi đã cấu hình.
            await manager.query(
                'LOCK TABLE auth_email_tokens IN SHARE ROW EXCLUSIVE MODE',
            );
            await repository.delete({
                expiresAt: LessThanOrEqual(record.createdAt),
            });
            await repository.insert({
                id: record.id,
                purpose: record.purpose,
                userId: record.userId,
                email: record.email,
                fingerprint: record.fingerprint ?? null,
                createdAt: record.createdAt,
                expiresAt: record.expiresAt,
            });

            // Giữ các link có hạn dùng dài nhất; link hết hạn sớm nhất bị loại trước.
            await manager.query(
                `
                    WITH overflow AS (
                        SELECT id
                        FROM auth_email_tokens
                        ORDER BY expires_at DESC, id DESC
                        OFFSET $1
                    )
                    DELETE FROM auth_email_tokens
                    WHERE id IN (SELECT id FROM overflow)
                `,
                [this.maxPendingEmailTokens],
            );
        });
    }

    // DELETE ... RETURNING làm thao tác dùng link đúng một lần kể cả khi có request đồng thời.
    async consumeEmailToken(
        id: string,
        purpose: EmailTokenPurpose,
    ): Promise<EmailTokenRecord | undefined> {
        const [records] = (await this.dataSource.query(
            `
                DELETE FROM auth_email_tokens
                WHERE id = $1 AND purpose = $2
                RETURNING id, purpose, user_id AS "userId", email,
                    fingerprint, created_at AS "createdAt", expires_at AS "expiresAt"
            `,
            [id, purpose],
        )) as [AuthEmailTokenEntity[], number];
        const [record] = records;
        return record ? this.toEmailTokenRecord(record) : undefined;
    }

    // Xóa các link còn lại cùng mục đích sau khi một token của user đã thành công.
    async deleteUserEmailTokens(
        userId: string,
        purpose: EmailTokenPurpose,
    ): Promise<void> {
        await this.emailTokens.delete({ userId, purpose });
    }

    // Bỏ null khỏi các optional fields theo hợp đồng store của module Nest.
    private toSessionRecord(record: AuthSessionEntity): SessionRecord {
        return {
            id: record.id,
            userId: record.userId,
            createdAt: record.createdAt,
            expiresAt: record.expiresAt,
            lastActiveAt: record.lastActiveAt,
            ...(record.mfa ? { mfa: record.mfa } : {}),
            ...(record.metadata ? { metadata: record.metadata } : {}),
        };
    }

    // Giữ optional claims/usedAt vắng mặt thay vì trả null cho package.
    private toRefreshTokenRecord(
        record: AuthRefreshTokenEntity,
    ): RefreshTokenRecord {
        return {
            id: record.id,
            familyId: record.familyId,
            userId: record.userId,
            createdAt: record.createdAt,
            expiresAt: record.expiresAt,
            familyExpiresAt: record.familyExpiresAt,
            ...(record.usedAt ? { usedAt: record.usedAt } : {}),
            ...(record.claims ? { claims: record.claims } : {}),
        };
    }

    // Không trả fingerprint rỗng khi bản ghi được tạo cho xác minh email.
    private toEmailTokenRecord(record: AuthEmailTokenEntity): EmailTokenRecord {
        return {
            id: record.id,
            purpose: record.purpose,
            userId: record.userId,
            email: record.email,
            createdAt: record.createdAt,
            expiresAt: record.expiresAt,
            ...(record.fingerprint ? { fingerprint: record.fingerprint } : {}),
        };
    }
}
