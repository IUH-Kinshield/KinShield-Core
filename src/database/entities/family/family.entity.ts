// Lưu cấu hình gia đình hiện tại. Các giao dịch về sau sẽ tự chụp ngưỡng khi tạo yêu cầu.
import {
    Check,
    Column,
    CreateDateColumn,
    Entity,
    PrimaryColumn,
    UpdateDateColumn,
} from 'typeorm';
import {
    DEFAULT_FAMILY_THRESHOLD_VND,
    MAX_FAMILY_THRESHOLD_VND,
    MIN_FAMILY_THRESHOLD_VND,
} from '@/modules/family/application/model/family-rules.js';

// Ràng buộc database bảo vệ biên VND kể cả khi dữ liệu được cập nhật từ worker.
@Entity({ name: 'families' })
@Check(
    'chk_families_threshold_vnd',
    `threshold_vnd BETWEEN ${MIN_FAMILY_THRESHOLD_VND} AND ${MAX_FAMILY_THRESHOLD_VND}`,
)
export class FamilyEntity {
    @PrimaryColumn('uuid')
    id!: string;

    @Column({ type: 'varchar', length: 120 })
    name!: string;

    @Column({
        name: 'threshold_vnd',
        type: 'integer',
        default: DEFAULT_FAMILY_THRESHOLD_VND,
    })
    thresholdVnd!: number;

    @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
    createdAt!: Date;

    @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
    updatedAt!: Date;
}
