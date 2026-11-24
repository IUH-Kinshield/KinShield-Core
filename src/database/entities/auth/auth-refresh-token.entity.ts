// Sở hữu refresh token dạng hash cùng dữ liệu cần cho rotation và replay detection.
import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'auth_refresh_tokens' })
@Index('idx_auth_refresh_tokens_family', ['familyId'])
@Index('idx_auth_refresh_tokens_user', ['userId'])
@Index('idx_auth_refresh_tokens_family_expiry', ['familyExpiresAt'])
export class AuthRefreshTokenEntity {
    @PrimaryColumn({ type: 'varchar', length: 64 })
    id!: string;

    @Column({ name: 'family_id', type: 'text' })
    familyId!: string;

    @Column({ name: 'user_id', type: 'text' })
    userId!: string;

    @Column({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    @Column({ name: 'expires_at', type: 'timestamptz' })
    expiresAt!: Date;

    @Column({ name: 'family_expires_at', type: 'timestamptz' })
    familyExpiresAt!: Date;

    @Column({ name: 'used_at', type: 'timestamptz', nullable: true })
    usedAt!: Date | null;

    @Column({ type: 'jsonb', nullable: true })
    claims!: Record<string, unknown> | null;
}
