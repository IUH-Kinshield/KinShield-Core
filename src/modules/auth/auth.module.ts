// Lắp ghép nghiệp vụ credential, kho PostgreSQL, giới hạn Redis và guard JWT toàn cục.
import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AuthenticationModule } from '@nestjs/authentication';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { AuthEmailTokenEntity } from '@/database/entities/auth/auth-email-token.entity.js';
import { AuthRefreshTokenEntity } from '@/database/entities/auth/auth-refresh-token.entity.js';
import { AuthRevokedTokenFamilyEntity } from '@/database/entities/auth/auth-revoked-token-family.entity.js';
import { AuthSessionEntity } from '@/database/entities/auth/auth-session.entity.js';
import { AuthUserEntity } from '@/database/entities/auth/auth-user.entity.js';
import { RedisModule } from '@/infrastructure/redis/redis.module.js';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import { AUTH_EMAIL_PORT } from '@/modules/auth/application/ports/auth-email.port.js';
import { AUTH_REALTIME_ACCESS } from '@/modules/auth/application/ports/auth-realtime-access.js';
import { EMAIL_VERIFICATION_OTP_STORE } from '@/modules/auth/application/ports/email-verification-otp.store.js';
import { AUTH_USER_REPOSITORY } from '@/modules/auth/application/ports/auth-user.repository.js';
import { LOGIN_ATTEMPT_LIMITER } from '@/modules/auth/application/ports/login-attempt-limiter.port.js';
import { EMAIL_REQUEST_LIMITER } from '@/modules/auth/application/ports/email-request-limiter.port.js';
import { AuthEmailVerificationHandler } from '@/modules/auth/application/services/account-handlers/auth-email-verification.handler.js';
import { AuthPasswordResetHandler } from '@/modules/auth/application/services/account-handlers/auth-password-reset.handler.js';
import { AuthEmailOtpService } from '@/modules/auth/application/services/email-verification/auth-email-otp.service.js';
import { AuthWorkflowService } from '@/modules/auth/application/services/workflows/auth-workflow.service.js';
import { AuthCredentialsService } from '@/modules/auth/application/services/credentials/auth-credentials.service.js';
import { AuthSessionService } from '@/modules/auth/application/services/sessions/auth-session.service.js';
import { CoreJwtBearerProvider } from '@/modules/auth/infrastructure/providers/core-jwt-bearer.provider.js';
import { RedisLoginAttemptLimiter } from '@/modules/auth/infrastructure/rate-limiting/redis-login-attempt-limiter.js';
import { RedisEmailRequestLimiter } from '@/modules/auth/infrastructure/rate-limiting/redis-email-request-limiter.js';
import { RedisEmailVerificationOtpStore } from '@/modules/auth/infrastructure/email-verification/redis-email-verification-otp.store.js';
import { RedisThrottlerStorage } from '@/modules/auth/infrastructure/rate-limiting/redis-throttler.storage.js';
import { TypeOrmAuthenticationStore } from '@/modules/auth/infrastructure/authentication-store/typeorm-authentication.store.js';
import { AUTH_EMAIL_TOKEN_MAX_PENDING } from '@/modules/auth/infrastructure/authentication-store/authentication-store.constants.js';
import { NodemailerAuthEmailAdapter } from '@/modules/auth/infrastructure/email/nodemailer-auth-email.adapter.js';
import { TypeOrmAuthUserRepository } from '@/modules/auth/infrastructure/repositories/typeorm-auth-user.repository.js';
import { AuthController } from '@/modules/auth/presentation/controllers/auth.controller.js';
import { NativeAuthController } from '@/modules/auth/presentation/controllers/native-auth.controller.js';
import { AuthCookieOriginGuard } from '@/modules/auth/presentation/guards/auth-cookie-origin.guard.js';

// Đăng ký trả access JWT trong JSON và chỉ gửi refresh token opaque qua cookie an toàn.
@Module({
    imports: [
        RedisModule,
        TypeOrmModule.forFeature([
            AuthEmailTokenEntity,
            AuthRefreshTokenEntity,
            AuthRevokedTokenFamilyEntity,
            AuthSessionEntity,
            AuthUserEntity,
        ]),
        AuthenticationModule.forRootAsync({
            inject: [ConfigService],
            useFactory: (configService: ConfigService) => ({
                accessToken: {
                    key: configService.getOrThrow<string>('AUTH_JWT_SECRET'),
                    issuer: configService.getOrThrow<string>('AUTH_JWT_ISSUER'),
                    audience:
                        configService.getOrThrow<string>('AUTH_JWT_AUDIENCE'),
                    alg: 'HS256',
                    type: 'at+jwt',
                    ttl: '15m',
                },
                refreshToken: {
                    ttl: '30d',
                    absoluteTtl: '90d',
                },
                password: {
                    logN:
                        configService.get<string>('NODE_ENV') === 'test'
                            ? 10
                            : 17,
                },
                emailVerification: {
                    url: configService.getOrThrow<string>(
                        'AUTH_EMAIL_VERIFICATION_URL',
                    ),
                    ttl: '24h',
                },
                passwordReset: {
                    url: configService.getOrThrow<string>(
                        'AUTH_PASSWORD_RESET_URL',
                    ),
                    ttl: '1h',
                },
            }),
        }),
        ThrottlerModule.forRootAsync({
            imports: [RedisModule],
            inject: [RedisConnection, ConfigService],
            useFactory: (
                redisConnection: RedisConnection,
                configService: ConfigService,
            ) => ({
                throttlers: [
                    {
                        name: 'default',
                        limit: 120,
                        ttl: 60_000,
                        blockDuration: 60_000,
                    },
                ],
                storage: new RedisThrottlerStorage(
                    redisConnection,
                    configService.getOrThrow<string>('REDIS_KEY_PREFIX'),
                ),
            }),
        }),
    ],
    controllers: [AuthController, NativeAuthController],
    providers: [
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: AUTH_EMAIL_TOKEN_MAX_PENDING, useValue: 100_000 },
        TypeOrmAuthenticationStore,
        TypeOrmAuthUserRepository,
        {
            provide: AUTH_USER_REPOSITORY,
            useExisting: TypeOrmAuthUserRepository,
        },
        NodemailerAuthEmailAdapter,
        { provide: AUTH_EMAIL_PORT, useExisting: NodemailerAuthEmailAdapter },
        RedisLoginAttemptLimiter,
        {
            provide: LOGIN_ATTEMPT_LIMITER,
            useExisting: RedisLoginAttemptLimiter,
        },
        RedisEmailRequestLimiter,
        {
            provide: EMAIL_REQUEST_LIMITER,
            useExisting: RedisEmailRequestLimiter,
        },
        RedisEmailVerificationOtpStore,
        {
            provide: EMAIL_VERIFICATION_OTP_STORE,
            useExisting: RedisEmailVerificationOtpStore,
        },
        AuthCredentialsService,
        AuthSessionService,
        AuthEmailOtpService,
        AuthWorkflowService,
        AuthEmailVerificationHandler,
        AuthPasswordResetHandler,
        CoreJwtBearerProvider,
        { provide: AUTH_REALTIME_ACCESS, useExisting: CoreJwtBearerProvider },
        AuthCookieOriginGuard,
    ],
    exports: [AuthSessionService, AUTH_REALTIME_ACCESS],
})
export class AuthModule {}
