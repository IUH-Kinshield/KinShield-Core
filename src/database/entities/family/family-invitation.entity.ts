// Lưu vòng đời lời mời dưới dạng hash duy nhất, cùng dấu vết phát, dùng và thu hồi.
import {
    Check,
    Column,
    Entity,
    ForeignKey,
    Index,
    PrimaryColumn,
} from 'typeorm';
import { AuthUserEntity } from '@/database/entities/auth/auth-user.entity.js';
import { FamilyEntity } from '@/database/entities/family/family.entity.js';

// Lời mời chỉ có thể bị thu hồi hoặc tiêu thụ, và tiêu thụ luôn gắn người đã nhận.
@Entity({ name: 'family_invitations' })
@Index('idx_family_invitations_code_hash', ['codeHash'], { unique: true })
@Index('idx_family_invitations_family', ['familyId'])
@Check('chk_family_invitations_expiry', 'expires_at > created_at')
@Check(
    'chk_family_invitations_consumer',
    '(consumed_at IS NULL) = (consumed_by_user_id IS NULL)',
)
@Check(
    'chk_family_invitations_status',
    'consumed_at IS NULL OR revoked_at IS NULL',
)
export class FamilyInvitationEntity {
    @PrimaryColumn('uuid')
    id!: string;

    @ForeignKey(() => FamilyEntity, {
        name: 'fk_family_invitations_family',
        onDelete: 'CASCADE',
    })
    @Column({ name: 'family_id', type: 'uuid' })
    familyId!: string;

    @ForeignKey(() => AuthUserEntity, {
        name: 'fk_family_invitations_creator',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'created_by_user_id', type: 'uuid' })
    createdByUserId!: string;

    @Column({ name: 'code_hash', type: 'varchar', length: 64, select: false })
    codeHash!: string;

    @Column({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    @Column({ name: 'expires_at', type: 'timestamptz' })
    expiresAt!: Date;

    @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
    consumedAt!: Date | null;

    @ForeignKey(() => AuthUserEntity, {
        name: 'fk_family_invitations_consumer',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'consumed_by_user_id', type: 'uuid', nullable: true })
    consumedByUserId!: string | null;

    @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
    revokedAt!: Date | null;
}
