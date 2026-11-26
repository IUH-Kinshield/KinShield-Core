// Quét index deadline mà không khóa ngược thứ tự của các endpoint Co-Sign.
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { CoSignRequestEntity } from '@/database/entities/co-sign/co-sign-request.entity.js';
import {
    lockFamilyRow,
    readDatabaseNow,
} from '@/database/transactions/family-transaction.js';
import { effectiveCoSignStatus } from '@/modules/co-sign/application/model/co-sign-rules.js';
import type {
    CoSignExpirationRepository,
    CoSignExpiryCandidate,
} from '@/modules/co-sign/application/ports/co-sign-expiration.repository.js';
import {
    toCoSignUpdate,
    type CoSignUpdate,
} from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import { finalizeCoSignRequest } from '@/modules/co-sign/infrastructure/persistence/co-sign-transitions.js';

// PostgreSQL là nguồn deadline và audit; nhiều worker có thể chọn cùng ứng viên an toàn.
@Injectable()
export class TypeOrmCoSignExpirationRepository implements CoSignExpirationRepository {
    constructor(private readonly database: DataSource) {}

    // Index status + expires_at khoanh vùng ứng viên. Giờ bắt đầu statement đủ cho bước scan.
    findDue(limit: number): Promise<CoSignExpiryCandidate[]> {
        return this.database.query<CoSignExpiryCandidate[]>(
            `SELECT id, family_id AS "familyId" FROM co_sign_requests
            WHERE status = 'PENDING_REVIEW' AND expires_at <= statement_timestamp()
            ORDER BY expires_at, id LIMIT $1`,
            [limit],
        );
    }

    // Khóa gia đình rồi request như API. SKIP LOCKED cho phép tiếp tục lô khi gặp giao dịch khác.
    // Lấy giờ DB sau khi đã khóa để kiểm lại deadline và ghi EXPIRED cùng audit, chỉ một lần.
    expire(candidate: CoSignExpiryCandidate): Promise<CoSignUpdate | null> {
        return this.database.transaction('READ COMMITTED', async (manager) => {
            const family = await lockFamilyRow(
                manager,
                candidate.familyId,
                'pessimistic_write',
                'skip_locked',
            );
            if (!family) return null;
            const request = await manager.findOne(CoSignRequestEntity, {
                where: {
                    id: candidate.id,
                    familyId: family.id,
                    status: 'PENDING_REVIEW',
                },
                lock: { mode: 'pessimistic_write', onLocked: 'skip_locked' },
            });
            if (!request) return null;
            const databaseNow = await readDatabaseNow(manager);
            if (
                effectiveCoSignStatus(
                    request.status,
                    request.expiresAt,
                    databaseNow,
                ) !== 'EXPIRED'
            )
                return null;

            await finalizeCoSignRequest(
                manager,
                request,
                'EXPIRED',
                databaseNow,
                null,
            );
            return toCoSignUpdate(request, databaseNow);
        });
    }
}
