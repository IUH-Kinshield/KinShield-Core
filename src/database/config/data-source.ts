import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { postgresDataSourceOptions } from '@/database/config/typeorm-options.js';

// TypeORM CLI chỉ chạy migration tường minh; không đồng bộ schema trước khi áp dụng migration.
export default new DataSource({
    ...postgresDataSourceOptions,
    synchronize: false,
    migrationsRun: false,
});
