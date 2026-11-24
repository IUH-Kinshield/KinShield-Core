// Sở hữu tài khoản Core; password hash chỉ được đọc qua truy vấn credential có chủ đích.
import {
    Column,
    CreateDateColumn,
    Entity,
    Index,
    PrimaryColumn,
    UpdateDateColumn,
} from 'typeorm';

@Entity({ name: 'auth_users' })
@Index('idx_auth_users_email_unique', ['email'], { unique: true })
export class AuthUserEntity {
    @PrimaryColumn('uuid')
    id!: string;

    @Column({ type: 'varchar', length: 254 })
    email!: string;

    @Column({ name: 'display_name', type: 'varchar', length: 120 })
    displayName!: string;

    @Column({
        name: 'password_hash',
        type: 'varchar',
        length: 255,
        select: false,
    })
    passwordHash!: string;

    @Column({ type: 'varchar', length: 16, default: 'active' })
    status!: 'active' | 'disabled';

    @Column({ name: 'email_verified_at', type: 'timestamptz', nullable: true })
    emailVerifiedAt!: Date | null;

    @Column({ name: 'auth_version', type: 'integer', default: 1 })
    authVersion!: number;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
    updatedAt!: Date;
}
