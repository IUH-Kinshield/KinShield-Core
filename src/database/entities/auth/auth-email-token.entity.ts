// Sở hữu hash của token xác minh email và đặt lại mật khẩu; token gốc chỉ đi qua email.
import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

@Entity({ name: 'auth_email_tokens' })
@Index('idx_auth_email_tokens_user_purpose', ['userId', 'purpose'])
@Index('idx_auth_email_tokens_expiry', ['expiresAt'])
export class AuthEmailTokenEntity {
    @PrimaryColumn({ type: 'varchar', length: 64 })
    id!: string;

    @Column({ type: 'varchar', length: 24 })
    purpose!: 'password-reset' | 'email-verification';

    @Column({ name: 'user_id', type: 'text' })
    userId!: string;

    @Column({ type: 'varchar', length: 254 })
    email!: string;

    @Column({ type: 'varchar', length: 64, nullable: true })
    fingerprint!: string | null;

    @Column({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    @Column({ name: 'expires_at', type: 'timestamptz' })
    expiresAt!: Date;
}
