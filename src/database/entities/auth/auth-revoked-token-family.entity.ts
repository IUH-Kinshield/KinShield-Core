// Ghi nhận thu hồi theo family để token con sinh ra sau race vẫn bị từ chối.
import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity({ name: 'auth_revoked_refresh_families' })
export class AuthRevokedTokenFamilyEntity {
    @PrimaryColumn({ name: 'family_id', type: 'text' })
    familyId!: string;

    @Column({ name: 'revoked_at', type: 'timestamptz' })
    revokedAt!: Date;

    @Column({ name: 'family_expires_at', type: 'timestamptz' })
    familyExpiresAt!: Date;
}
