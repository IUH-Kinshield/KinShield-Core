// Chia sẻ kết nối Redis đã kiểm tra cho các adapter hạ tầng của auth.
import { Global, Module } from '@nestjs/common';
import { RedisConnection } from './redis.connection.js';

// Chỉ xuất kết nối thuộc hạ tầng để nghiệp vụ không phụ thuộc trực tiếp vào Redis.
@Global()
@Module({
    providers: [RedisConnection],
    exports: [RedisConnection],
})
export class RedisModule {}
