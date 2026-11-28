// Sở hữu cấu hình HTTP dùng chung cho API local, Docker và Vercel.
// File đăng ký middleware, prefix, validation và tài liệu; bootstrap riêng chịu trách nhiệm listen.
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import express from 'express';
import { AUTH_REFRESH_COOKIE_NAME } from '@/modules/auth/presentation/constants/auth-cookie.constants.js';
import { AppModule } from '@/bootstrap/api/app.module.js';
import { ApiSocketIoAdapter } from '@/bootstrap/api/socket-io.adapter.js';

// Tạo HTTP app dùng chung; cấu hình riêng được tách để E2E kiểm tra đúng bootstrap production.
export async function createApiApp() {
    const app = await NestFactory.create(AppModule);
    configureApiApp(app);

    return app;
}

// Áp cùng CORS, Socket.IO, cookie parser, validation và Swagger cho app thật lẫn app E2E.
export function configureApiApp(app: INestApplication): void {
    const corsOrigins = (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);

    // Credentialed CORS chỉ cho phép danh sách origin tường minh, không nhận wildcard.
    app.enableCors({
        origin: corsOrigins,
        credentials: true,
    });
    app.useWebSocketAdapter(new ApiSocketIoAdapter(app, corsOrigins));
    app.use(express.json({ limit: '2mb' }));
    app.use(cookieParser());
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

    // Mô tả bearer access token và refresh cookie để Swagger dùng đúng cơ chế của từng endpoint.
    const swaggerConfig = new DocumentBuilder()
        .setTitle('KinShield Core API')
        .setDescription(
            'API KinShield Core, bao gồm xác thực tài khoản và quản lý phiên.',
        )
        .setVersion('1.0')
        .addBearerAuth(
            { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
            'access-token',
        )
        .addCookieAuth(
            AUTH_REFRESH_COOKIE_NAME,
            { type: 'apiKey', in: 'cookie' },
            'refresh-token-cookie',
        )
        .build();
    const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
    SwaggerModule.setup('api/docs', app, swaggerDocument);
}
