// Port lưu trữ hồ sơ phụ tách biệt khỏi TypeORM để unit test chạy độc lập.
import type { UserProfileExtrasEntity } from '@/database/entities/profile/user-profile-extras.entity.js';

export const PROFILE_EXTRAS_REPOSITORY = Symbol('PROFILE_EXTRAS_REPOSITORY');

export interface ProfileExtrasRepository {
    findByUserId(userId: string): Promise<UserProfileExtrasEntity | null>;
    save(record: UserProfileExtrasEntity): Promise<UserProfileExtrasEntity>;
}
