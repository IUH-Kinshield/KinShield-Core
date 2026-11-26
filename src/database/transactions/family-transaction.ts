// Primitive PostgreSQL dùng chung để Family và Co-Sign có cùng thứ tự khóa.
import type { EntityManager } from 'typeorm';
import { FamilyEntity } from '@/database/entities/family/family.entity.js';

// Giữ khóa family đến hết transaction. Co-Sign dùng khóa chia sẻ khi đọc và khóa độc quyền khi ghi.
export function lockFamilyRow(
    manager: EntityManager,
    familyId: string,
    mode: 'pessimistic_read' | 'pessimistic_write' = 'pessimistic_write',
    onLocked?: 'skip_locked',
): Promise<FamilyEntity | null> {
    return manager.findOne(FamilyEntity, {
        where: { id: familyId },
        lock: { mode, onLocked },
    });
}

// clock_timestamp lấy thời điểm đọc thực tế; gọi sau các khóa liên quan khi kiểm tra deadline.
export async function readDatabaseNow(manager: EntityManager): Promise<Date> {
    const [row] = await manager.query<{ now: Date }[]>(
        'SELECT clock_timestamp() AS now',
    );
    return row.now;
}
