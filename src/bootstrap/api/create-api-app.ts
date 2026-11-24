// Sở hữu cấu hình HTTP dùng chung cho API local, Docker và Vercel.
// File đăng ký middleware, prefix, validation và tài liệu; bootstrap riêng chịu trách nhiệm listen.
import { ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module.js';

// Tạo HTTP app với cùng chính sách CORS, validation và Swagger cho mọi entrypoint.
export async function createApiApp() {
    const app = await NestFactory.create(AppModule);

    // Chỉ cho phép frontend đã cấu hình gửi request có cookie; fallback giữ môi trường local chạy được.
    const corsOrigin = process.env.CORS_ORIGIN ?? 'http://localhost:3000';
    app.enableCors({
        origin: corsOrigin,
        credentials: true,
    });

    // Đăng ký lifecycle hooks và tiền tố để giữ nguyên hợp đồng endpoint hiện tại.
    app.enableShutdownHooks();
    app.setGlobalPrefix('api');

    // Chuyển query/body sang DTO và từ chối thuộc tính ngoài hợp đồng đầu vào.
    app.useGlobalPipes(
        new ValidationPipe({
            transform: true,
            whitelist: true,
            forbidNonWhitelisted: true,
        }),
    );

    // Cung cấp tài liệu API tại cùng đường dẫn ở cả local lẫn production.
    const swaggerConfig = new DocumentBuilder()
        .setTitle('KinShield Core API')
        .setDescription('API kiểm tra trạng thái KinShield Core')
        .setVersion('1.0')
        .build();
    const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, swaggerDocument);

    return app;
}
