// Sở hữu phiên server-side để PasswordResetService có thể thu hồi mọi phiên.
import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'auth_sessions' })
@Index('idx_auth_sessions_user_id', ['userId'])
@Index('idx_auth_sessions_expires_at', ['expiresAt'])
export class AuthSessionEntity {
    @PrimaryColumn({ type: 'varchar', length: 64 })
    id!: string;

    @Column({ name: 'user_id', type: 'text' })
    userId!: string;

    @Column({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    @Column({ name: 'expires_at', type: 'timestamptz' })
    expiresAt!: Date;

    @Column({ name: 'last_active_at', type: 'timestamptz' })
    lastActiveAt!: Date;

    @Column({ type: 'varchar', length: 16, nullable: true })
    mfa!: 'pending' | 'verified' | null;

    @Column({ type: 'jsonb', nullable: true })
    metadata!: Record<string, unknown> | null;
}
