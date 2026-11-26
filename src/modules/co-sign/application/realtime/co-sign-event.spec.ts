// Bảo vệ phạm vi người xem và hợp đồng metadata khi thay đổi dữ liệu nội bộ Co-Sign.
import type { CoSignUpdate } from '@/modules/co-sign/application/ports/co-sign-post-commit.js';
import {
    canReceiveCoSignUpdate,
    toCoSignEvent,
} from '@/modules/co-sign/application/realtime/co-sign-event.js';

const update: CoSignUpdate = {
    familyId: 'family',
    requestId: 'request',
    status: 'PENDING_REVIEW',
    version: 1,
    occurredAt: new Date(0),
};
const request = {
    createdBy: 'parent',
    guardianMembershipId: 'assigned',
    status: update.status,
};

describe('Co-Sign event contract', () => {
    // Payload công khai chỉ lấy ba trường cần để đồng bộ lại snapshot.
    it('only exposes metadata authorized for socket delivery', () => {
        expect(toCoSignEvent(update)).toEqual({
            requestId: 'request',
            status: 'PENDING_REVIEW',
            version: 1,
        });
    });

    // Guardian ghép lại có membership mới và không nhận sự kiện gắn với membership cũ.
    it('filters by request owner and exact assigned membership', () => {
        expect(
            canReceiveCoSignUpdate(request, {
                id: 'owner',
                userId: 'parent',
                role: 'PARENT',
            }),
        ).toBe(true);
        expect(
            canReceiveCoSignUpdate(request, {
                id: 'other',
                userId: 'other',
                role: 'PARENT',
            }),
        ).toBe(false);
        expect(
            canReceiveCoSignUpdate(request, {
                id: 'assigned',
                userId: 'guardian',
                role: 'GUARDIAN',
            }),
        ).toBe(true);
        expect(
            canReceiveCoSignUpdate(request, {
                id: 'new',
                userId: 'guardian',
                role: 'GUARDIAN',
            }),
        ).toBe(false);
    });

    // NOT_REQUIRED vẫn thuộc phạm vi riêng của PARENT ngay cả nếu dữ liệu đính ID guardian.
    it('never delivers a NOT_REQUIRED event to a guardian', () => {
        expect(
            canReceiveCoSignUpdate(
                { ...request, status: 'NOT_REQUIRED' },
                {
                    id: 'assigned',
                    userId: 'guardian',
                    role: 'GUARDIAN',
                },
            ),
        ).toBe(false);
    });
});
