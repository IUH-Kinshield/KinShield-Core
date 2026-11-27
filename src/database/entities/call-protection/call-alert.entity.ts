import { Check, Column, Entity, ForeignKey, Index, PrimaryColumn } from 'typeorm';
import { AuthUserEntity } from '@/database/entities/auth/auth-user.entity.js';
import { FamilyMembershipEntity } from '@/database/entities/family/family-membership.entity.js';
import { FamilyEntity } from '@/database/entities/family/family.entity.js';
import type { CallAlert } from '@/modules/call-protection/application/model/call-protection.types.js';

@Entity({ name: 'call_alerts' })
@Index('idx_call_alerts_session', ['familyId', 'sessionId'], { unique: true })
@Index('idx_call_alerts_guardian_inbox', [
    'familyId',
    'guardianMembershipId',
    'createdAt',
    'id',
])
@Check('chk_call_alerts_risk_score', 'risk_score BETWEEN 90 AND 100')
@Check('chk_call_alerts_stage', 'stage BETWEEN 0 AND 4')
export class CallAlertEntity implements CallAlert {
    @PrimaryColumn('uuid')
    id!: string;

    @ForeignKey(() => FamilyEntity, {
        name: 'fk_call_alerts_family',
        onDelete: 'CASCADE',
    })
    @Column({ name: 'family_id', type: 'uuid' })
    familyId!: string;

    @ForeignKey(() => AuthUserEntity, {
        name: 'fk_call_alerts_source_user',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'source_user_id', type: 'uuid' })
    sourceUserId!: string;

    @ForeignKey(() => FamilyMembershipEntity, {
        name: 'fk_call_alerts_source_membership',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'source_membership_id', type: 'uuid' })
    sourceMembershipId!: string;

    @ForeignKey(() => FamilyMembershipEntity, {
        name: 'fk_call_alerts_guardian_membership',
        onDelete: 'RESTRICT',
    })
    @Column({ name: 'guardian_membership_id', type: 'uuid' })
    guardianMembershipId!: string;

    @Column({ name: 'session_id', type: 'uuid' })
    sessionId!: string;

    @Column({ name: 'risk_score', type: 'smallint' })
    riskScore!: number;

    @Column({ type: 'smallint' })
    stage!: CallAlert['stage'];

    @Column({ name: 'created_at', type: 'timestamptz', precision: 3 })
    createdAt!: Date;
}
