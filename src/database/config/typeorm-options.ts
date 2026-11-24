import { join } from 'node:path';
import type { DataSourceOptions } from 'typeorm';

// Giữ mức xác minh TLS hiện tại của pg nhưng tránh các alias sẽ đổi nghĩa ở phiên bản major tới.
function normalizePostgresSslMode(
    databaseUrl: string | undefined,
): string | undefined {
    if (!databaseUrl) {
        return databaseUrl;
    }

    // Chỉ thay sslmode cũ trong query; giữ nguyên credentials và các tham số kết nối còn lại.
    return databaseUrl.replace(
        /([?&]sslmode=)(?:prefer|require|verify-ca)(?=[&#]|$)/i,
        '$1verify-full',
    );
}

// Dùng chung cấu hình cho NestJS và TypeORM CLI; schema chỉ thay đổi qua migration.
export const postgresDataSourceOptions: Extract<
    DataSourceOptions,
    { type: 'postgres' }
> = {
    type: 'postgres',
    url: normalizePostgresSslMode(process.env.DATABASE_URL),
    // Nạp entity và migration từ thư mục sau build để file mới không cần đăng ký import thủ công.
    entities: [join(import.meta.dirname, '../entities/**/*{.js,.ts}')],
    migrations: [join(import.meta.dirname, '../migrations/**/*{.js,.ts}')],
    synchronize: false,
    migrationsRun: false,
};
