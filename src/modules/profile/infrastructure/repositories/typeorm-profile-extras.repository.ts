// Adapter PostgreSQL cho bảng user_profile_extras.
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { UserProfileExtrasEntity } from '@/database/entities/profile/user-profile-extras.entity.js';
import type { ProfileExtrasRepository } from '@/modules/profile/application/ports/profile-extras.repository.js';

@Injectable()
export class TypeOrmProfileExtrasRepository implements ProfileExtrasRepository {
    constructor(private readonly dataSource: DataSource) {}

    private get repo() {
        return this.dataSource.getRepository(UserProfileExtrasEntity);
    }

    findByUserId(userId: string): Promise<UserProfileExtrasEntity | null> {
        return this.repo.findOne({ where: { userId } });
    }

    save(record: UserProfileExtrasEntity): Promise<UserProfileExtrasEntity> {
        return this.repo.save(record);
    }
}
