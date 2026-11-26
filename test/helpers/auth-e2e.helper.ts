// Cung cấp fixture Nest API tách biệt, dùng PostgreSQL/Redis thật và bộ ghi nhận email trong bộ nhớ.
import {
    Test,
    TestingModule,
    type TestingModuleBuilder,
} from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import type {
    EmailVerificationLink,
    PasswordResetLink,
} from '@nestjs/authentication';
import { DataSource } from 'typeorm';
import { AUTH_EMAIL_PORT } from '@/modules/auth/application/ports/auth-email.port.js';
import type { AuthEmailPort } from '@/modules/auth/application/ports/auth-email.port.js';
import type { AuthEmailVerificationOtp } from '@/modules/auth/application/ports/auth-email.port.js';
import { RedisConnection } from '@/infrastructure/redis/redis.connection.js';
import { AppModule } from '@/bootstrap/api/app.module.js';
import { configureApiApp } from '@/bootstrap/api/create-api-app.js';
import { CO_SIGN_EXPIRATION_OPTIONS } from '@/modules/co-sign/application/services/co-sign-expiration.service.js';

export type CapturedAuthEmails = {
    verificationLinks: EmailVerificationLink[];
    verificationCodes: AuthEmailVerificationOtp[];
    passwordResetLinks: PasswordResetLink[];
};

export type AuthEmailCapture = {
    emails: CapturedAuthEmails;
    port: AuthEmailPort;
    clear(): void;
};

export type AuthE2EApplication = {
    app: INestApplication;
    dataSource: DataSource;
    emails: AuthEmailCapture;
    redis: RedisConnection;
    module: TestingModule;
};

// Tạo mail port giả chỉ ghi nhận link trong bộ nhớ của test.
export function createAuthEmailCapture(): AuthEmailCapture {
    const emails: CapturedAuthEmails = {
        verificationLinks: [],
        verificationCodes: [],
        passwordResetLinks: [],
    };
    return {
        emails,
        port: {
            async sendVerification(link) {
                emails.verificationLinks.push(link);
            },
            async sendVerificationOtp(otp) {
                emails.verificationCodes.push(otp);
            },
            async sendPasswordReset(link) {
                emails.passwordResetLinks.push(link);
            },
        },
        clear() {
            emails.verificationLinks.length = 0;
            emails.verificationCodes.length = 0;
            emails.passwordResetLinks.length = 0;
        },
    };
}

// Biên dịch AppModule thật, chạy migration rồi áp cấu hình HTTP giống main.ts.
// Suite có thể thêm provider fixture trước compile, còn DB, access guard và HTTP vẫn dùng cấu hình thật.
export async function createAuthE2EApplication(
    emailCapture: AuthEmailCapture,
    configure?: (builder: TestingModuleBuilder) => void,
): Promise<AuthE2EApplication> {
    const builder = Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(AUTH_EMAIL_PORT)
        .useValue(emailCapture.port)
        // Suite HTTP điều khiển deadline đồng bộ; suite restart tự bật vòng quét thực.
        .overrideProvider(CO_SIGN_EXPIRATION_OPTIONS)
        .useValue({ intervalMs: 0, batchSize: 50 });
    configure?.(builder);
    const module = await builder.compile();
    const dataSource = module.get(DataSource);
    await dataSource.runMigrations({ transaction: 'all' });

    const app = module.createNestApplication();
    configureApiApp(app);
    await app.init();

    return {
        app,
        dataSource,
        emails: emailCapture,
        redis: app.get(RedisConnection),
        module,
    };
}

// Chỉ dọn các bảng của database E2E và key có prefix riêng trong Redis LocalStack.
export async function clearAuthE2EState(
    dataSource: DataSource,
    redis: RedisConnection,
    emails: AuthEmailCapture,
): Promise<void> {
    await dataSource.query(
        `TRUNCATE TABLE
            auth_email_tokens,
            auth_revoked_refresh_families,
            auth_refresh_tokens,
            auth_sessions,
            auth_users
         CASCADE`,
    );
    const namespace = process.env.REDIS_KEY_PREFIX;
    if (!namespace) {
        throw new Error('REDIS_KEY_PREFIX must isolate auth E2E keys');
    }

    // Quét đúng prefix E2E rồi UNLINK; không dùng FLUSHDB trên Redis đang phục vụ LocalStack.
    let cursor = '0';
    do {
        const [nextCursor, keys] = await redis.client.scan(
            cursor,
            'MATCH',
            `${namespace}:*`,
            'COUNT',
            100,
        );
        if (keys.length > 0) {
            await redis.client.unlink(...keys);
        }
        cursor = nextCursor;
    } while (cursor !== '0');
    emails.clear();
}

// Chờ luồng gửi mail nền với thời hạn rõ ràng thay vì sleep cố định dễ chập chờn.
export async function waitForValue<T>(
    readValue: () => T | undefined,
    timeoutMs = 5_000,
): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = readValue();
        if (value !== undefined) {
            return value;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    throw new Error('Timed out waiting for expected E2E state');
}

// Poll trạng thái Redis đến khi TTL làm key biến mất, tránh thời gian chờ cố định trong E2E.
export async function waitForCondition(
    readCondition: () => Promise<boolean>,
    timeoutMs = 5_000,
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (await readCondition()) {
            return;
        }
        await new Promise((resolveWait) => setTimeout(resolveWait, 20));
    }
    throw new Error('Timed out waiting for expected E2E condition');
}
