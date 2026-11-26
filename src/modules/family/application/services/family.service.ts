// Điều phối use case ghép cặp. Mã thô chỉ tồn tại khi phát và khi nhận yêu cầu chấp nhận.
import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { CoSignPostCommitService } from '@/modules/co-sign/application/services/co-sign-post-commit.service.js';
import { FamilyError } from '@/modules/family/application/errors/family.error.js';
import { isValidFamilyThresholdVnd } from '@/modules/family/application/model/family-rules.js';
import type {
    FamilySnapshot,
    FamilySummary,
    IssuedFamilyInvitation,
} from '@/modules/family/application/model/family.types.js';
import {
    FAMILY_REPOSITORY,
    type FamilyRepository,
} from '@/modules/family/application/ports/family.repository.js';

// Chuyển mã có entropy cao thành giá trị tra cứu an toàn cho PostgreSQL.
function hashInvitationCode(code: string): string {
    return createHash('sha256').update(code).digest('hex');
}

// Dùng danh tính JWT cho mọi use case; adapter lấy quyền active trực tiếp từ database.
@Injectable()
export class FamilyService {
    constructor(
        @Inject(FAMILY_REPOSITORY) private readonly families: FamilyRepository,
        @Inject(CoSignPostCommitService)
        private readonly postCommit: Pick<
            CoSignPostCommitService,
            'publish' | 'disconnectMembership'
        >,
    ) {}

    // Tạo gia đình cùng thành viên PARENT từ người gọi đã xác thực.
    create(userId: string, name: string): Promise<FamilySnapshot> {
        return this.families.create(userId, name);
    }

    // Khôi phục danh sách gia đình theo JWT để thiết bị mới tìm được các membership active.
    list(userId: string): Promise<FamilySummary[]> {
        return this.families.listForMember(userId);
    }

    // Chỉ trả thông tin khi người gọi vẫn còn membership active.
    read(familyId: string, userId: string): Promise<FamilySnapshot> {
        return this.families.findForMember(familyId, userId);
    }

    // Phát 32 byte ngẫu nhiên; trả mã cho PARENT một lần và gửi hash vào adapter.
    async issueInvitation(
        familyId: string,
        userId: string,
    ): Promise<IssuedFamilyInvitation> {
        const code = randomBytes(32).toString('base64url');
        const invitation = await this.families.issueInvitation(
            familyId,
            userId,
            hashInvitationCode(code),
        );
        return { ...invitation, code };
    }

    // Kho chỉ nhận hash; thao tác tiêu thụ mã và tạo GUARDIAN phải hoàn tất cùng nhau.
    acceptInvitation(userId: string, code: string): Promise<FamilySnapshot> {
        return this.families.acceptInvitation(userId, hashInvitationCode(code));
    }

    // Hủy quyền nhận một lời mời còn mở trong đúng gia đình của PARENT.
    revokeInvitation(
        familyId: string,
        userId: string,
        invitationId: string,
    ): Promise<void> {
        return this.families.revokeInvitation(familyId, userId, invitationId);
    }

    // Sau khi membership và audit commit, đóng socket ngay cả khi không có yêu cầu chờ duyệt.
    // Các yêu cầu bị hủy được báo cho người còn quyền xem ở thời điểm phát.
    async revokeGuardian(
        familyId: string,
        userId: string,
        membershipId: string,
    ): Promise<void> {
        const updates = await this.families.revokeGuardian(
            familyId,
            userId,
            membershipId,
        );
        this.postCommit.disconnectMembership(familyId, membershipId);
        await this.postCommit.publish(updates);
    }

    // Bảo vệ ngưỡng ở cả nơi gọi nội bộ, rồi thực thi quyền trong transaction của adapter.
    updateThreshold(
        familyId: string,
        userId: string,
        thresholdVnd: number,
    ): Promise<FamilySnapshot> {
        if (!isValidFamilyThresholdVnd(thresholdVnd)) {
            throw new FamilyError('FAMILY_INVALID_THRESHOLD');
        }
        return this.families.updateThreshold(familyId, userId, thresholdVnd);
    }
}
