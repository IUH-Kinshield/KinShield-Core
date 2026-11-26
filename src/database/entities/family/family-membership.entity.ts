// Nguồn quyền gia đình. Membership thu hồi được lưu cho lịch sử và ngừng cấp quyền ngay.
import {
    Check,
    Column,
    CreateDateColumn,
    Entity,
    ForeignKey,
    Index,
    PrimaryColumn,
} from 'typeorm';
import { AuthUserEntity } from '@/database/entities/auth/auth-user.entity.js';
import { FamilyEntity } from '@/database/entities/family/family.entity.js';
import type { FamilyRole } from '@/modules/family/application/model/family.types.js';

// Hai chỉ mục partial giữ đúng một người active cho mỗi vai trò và mỗi user trong gia đình.
@Entity({ name: 'family_memberships' })
@Check('chk_family_memberships_role', "role IN ('PARENT', 'GUARDIAN')")
@Index('idx_family_memberships_active_user', ['familyId', 'userId'], {
    unique: true,
    where: 'revoked_at IS NULL',
})
@Index('idx_family_memberships_active_role', ['familyId', 'role'], {
    unique: true,
    where: 'revoked_at IS NULL',
})
export class FamilyMembershipEntity {
    @PrimaryColumn('uuid')
    id!: string;

    @ForeignKey(() => FamilyEntity, {
        name: 'fk_family_memberships_family',
        onDelete: 'CASCADE',
    })
    @Column({ name: 'family_id', type: 'uuid' })
    familyId!: string;

    @ForeignKey(() => AuthUserEntity, {
        name: 'fk_family_memberships_user',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'user_id', type: 'uuid' })
    userId!: string;

    @Column({ type: 'varchar', length: 16 })
    role!: FamilyRole;

    @CreateDateColumn({ name: 'joined_at', type: 'timestamptz' })
    joinedAt!: Date;

    @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
    revokedAt!: Date | null;
}
