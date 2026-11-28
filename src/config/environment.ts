// Chuẩn hóa và xác thực cấu hình bắt buộc trước khi Core mở kết nối hạ tầng.
type EnvironmentValues = Record<string, unknown>;

// Trả cấu hình đã có giá trị mặc định an toàn; lỗi chỉ nêu tên biến, không in secret.
export function validateCoreEnvironment(
    environment: EnvironmentValues,
): EnvironmentValues {
    const config: EnvironmentValues = {
        ...environment,
        PORT: environment.PORT ?? '4000',
        NODE_ENV: environment.NODE_ENV ?? 'development',
        TYPEORM_SYNCHRONIZE: environment.TYPEORM_SYNCHRONIZE ?? 'false',
        CORS_ORIGIN: environment.CORS_ORIGIN ?? 'http://localhost:3000',
        REDIS_URL: environment.REDIS_URL ?? 'redis://localhost:6379/0',
        REDIS_KEY_PREFIX: environment.REDIS_KEY_PREFIX ?? 'kinshield:core',
        AUTH_EMAIL_OTP_TTL_SECONDS:
            environment.AUTH_EMAIL_OTP_TTL_SECONDS ?? '600',
        AUTH_EMAIL_OTP_MAX_ATTEMPTS:
            environment.AUTH_EMAIL_OTP_MAX_ATTEMPTS ?? '5',
        SMTP_HOST: environment.SMTP_HOST ?? 'localhost',
        SMTP_PORT: environment.SMTP_PORT ?? '1025',
        SMTP_USER: environment.SMTP_USER ?? '',
        SMTP_PASSWORD: environment.SMTP_PASSWORD ?? '',
        SMTP_FROM:
            environment.SMTP_FROM ?? 'KinShield <no-reply@kinshield.click>',
        AI_SERVICE_URL: environment.AI_SERVICE_URL ?? 'http://localhost:8000',
        AI_SERVICE_TIMEOUT_MS: environment.AI_SERVICE_TIMEOUT_MS ?? '15000',
    };

    // Kiểm tra theo nhóm để báo lỗi cấu hình ngay lúc khởi động thay vì lúc có request.
    const requiredValues = [
        'DATABASE_URL',
        'AI_SERVICE_URL',
        'REDIS_URL',
        'AUTH_JWT_SECRET',
        'AUTH_JWT_ISSUER',
        'AUTH_JWT_AUDIENCE',
        'AUTH_EMAIL_VERIFICATION_URL',
        'AUTH_PASSWORD_RESET_URL',
        'SMTP_HOST',
        'SMTP_PORT',
        'SMTP_FROM',
    ];
    for (const name of requiredValues) {
        if (typeof config[name] !== 'string' || config[name].trim() === '') {
            throw new Error(`Missing required environment variable: ${name}`);
        }
    }

    // Chỉ nhận tên môi trường đã biết vì cookie Secure phụ thuộc trực tiếp vào NODE_ENV.
    if (
        !['development', 'test', 'production'].includes(
            config.NODE_ENV as string,
        )
    ) {
        throw new Error('NODE_ENV must be development, test, or production');
    }

    // Nhận rõ true/false để chuỗi bất kỳ không vô tình bật đồng bộ schema.
    if (!['true', 'false'].includes(config.TYPEORM_SYNCHRONIZE as string)) {
        throw new Error('TYPEORM_SYNCHRONIZE must be true or false');
    }

    // OTP có thời hạn ngắn và giới hạn số lần đoán để mã sáu chữ số không thể thử vô hạn.
    const otpTtlSeconds = Number(config.AUTH_EMAIL_OTP_TTL_SECONDS);
    if (
        !Number.isInteger(otpTtlSeconds) ||
        otpTtlSeconds < 60 ||
        otpTtlSeconds > 1800
    ) {
        throw new Error(
            'AUTH_EMAIL_OTP_TTL_SECONDS must be an integer between 60 and 1800',
        );
    }
    const otpMaxAttempts = Number(config.AUTH_EMAIL_OTP_MAX_ATTEMPTS);
    if (
        !Number.isInteger(otpMaxAttempts) ||
        otpMaxAttempts < 1 ||
        otpMaxAttempts > 10
    ) {
        throw new Error(
            'AUTH_EMAIL_OTP_MAX_ATTEMPTS must be an integer between 1 and 10',
        );
    }

    // HS256 dùng chung chiều ký và xác minh nên secret phải đủ entropy tối thiểu 32 byte.
    if (Buffer.byteLength(config.AUTH_JWT_SECRET as string, 'utf8') < 32) {
        throw new Error('AUTH_JWT_SECRET must contain at least 32 bytes');
    }

    // URL được xác minh theo giao thức để production không vô tình gọi SMTP/Redis thường.
    validateUrl('DATABASE_URL', config.DATABASE_URL as string, [
        'postgres:',
        'postgresql:',
    ]);
    validateUrl('AI_SERVICE_URL', config.AI_SERVICE_URL as string, [
        'http:',
        'https:',
    ]);
    validateUrl('REDIS_URL', config.REDIS_URL as string, ['redis:', 'rediss:']);
    // Prefix giới hạn ký tự để mỗi môi trường có vùng key riêng và test không xóa dữ liệu dùng chung.
    if (
        typeof config.REDIS_KEY_PREFIX !== 'string' ||
        !/^[a-zA-Z0-9:_-]+$/.test(config.REDIS_KEY_PREFIX)
    ) {
        throw new Error(
            'REDIS_KEY_PREFIX may contain only letters, numbers, colon, underscore, and hyphen',
        );
    }
    validateUrl('AUTH_JWT_ISSUER', config.AUTH_JWT_ISSUER as string, [
        'http:',
        'https:',
    ]);
    validateUrl(
        'AUTH_EMAIL_VERIFICATION_URL',
        config.AUTH_EMAIL_VERIFICATION_URL as string,
        ['http:', 'https:'],
    );
    validateUrl(
        'AUTH_PASSWORD_RESET_URL',
        config.AUTH_PASSWORD_RESET_URL as string,
        ['http:', 'https:'],
    );
    if (typeof config.API_URL === 'string' && config.API_URL.trim() !== '') {
        validateUrl('API_URL', config.API_URL, ['http:', 'https:']);
    }
    if (
        typeof config.AI_SERVICE_URL === 'string' &&
        config.AI_SERVICE_URL.trim() !== ''
    ) {
        validateUrl('AI_SERVICE_URL', config.AI_SERVICE_URL, [
            'http:',
            'https:',
        ]);
    }
    const aiTimeoutMs = Number(config.AI_SERVICE_TIMEOUT_MS);
    if (
        !Number.isInteger(aiTimeoutMs) ||
        aiTimeoutMs < 1000 ||
        aiTimeoutMs > 60000
    ) {
        throw new Error(
            'AI_SERVICE_TIMEOUT_MS must be an integer between 1000 and 60000',
        );
    }
    const corsOrigins = (config.CORS_ORIGIN as string)
        .split(',')
        .map((origin) => origin.trim())
        .filter(Boolean);
    if (corsOrigins.length === 0) {
        throw new Error('CORS_ORIGIN must contain at least one origin');
    }
    for (const origin of corsOrigins) {
        validateUrl('CORS_ORIGIN', origin, ['http:', 'https:']);
        if (new URL(origin).origin !== origin) {
            throw new Error(
                'CORS_ORIGIN entries must be exact origins without paths',
            );
        }
    }

    // Gmail và SMTP relay cần host riêng, không nhận URL hay scheme trong biến hostname.
    if (
        typeof config.SMTP_HOST !== 'string' ||
        config.SMTP_HOST.trim() === '' ||
        config.SMTP_HOST.includes('://')
    ) {
        throw new Error('SMTP_HOST must be a hostname without a protocol');
    }

    // Kiểm tra cổng ứng dụng và SMTP độc lập trước khi khởi tạo listener hoặc mail transport.
    const port = Number(config.PORT);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('PORT must be an integer between 1 and 65535');
    }
    const smtpPort = Number(config.SMTP_PORT);
    if (!Number.isInteger(smtpPort) || smtpPort < 1 || smtpPort > 65535) {
        throw new Error('SMTP_PORT must be an integer between 1 and 65535');
    }

    // SMTP auth phải có đủ cặp user/password; môi trường local có thể dùng Mailpit không xác thực.
    const hasSmtpUser =
        typeof config.SMTP_USER === 'string' && config.SMTP_USER.trim() !== '';
    const hasSmtpPassword =
        typeof config.SMTP_PASSWORD === 'string' &&
        config.SMTP_PASSWORD.trim() !== '';
    if (hasSmtpUser !== hasSmtpPassword) {
        throw new Error(
            'SMTP_USER and SMTP_PASSWORD must be configured together',
        );
    }

    // Cookie refresh dùng SameSite=Lax; production buộc HTTPS cho mọi URL public.
    if (config.NODE_ENV === 'production') {
        if (config.TYPEORM_SYNCHRONIZE === 'true') {
            throw new Error('TYPEORM_SYNCHRONIZE must be false in production');
        }

        const publicUrls = [
            'AI_SERVICE_URL',
            'AUTH_JWT_ISSUER',
            'AUTH_EMAIL_VERIFICATION_URL',
            'AUTH_PASSWORD_RESET_URL',
            ...(typeof config.API_URL === 'string' &&
            config.API_URL.trim() !== ''
                ? ['API_URL']
                : []),
        ];
        for (const name of publicUrls) {
            if (new URL(config[name] as string).protocol !== 'https:') {
                throw new Error(`${name} must use HTTPS in production`);
            }
        }
        if (
            corsOrigins.some((origin) => new URL(origin).protocol !== 'https:')
        ) {
            throw new Error('CORS_ORIGIN entries must use HTTPS in production');
        }
        if (!hasSmtpUser || !hasSmtpPassword) {
            throw new Error(
                'SMTP_USER and SMTP_PASSWORD are required in production',
            );
        }
        if ([25, 1025].includes(smtpPort)) {
            throw new Error(
                'Production SMTP_PORT must use TLS-capable port 465, 587, or a custom TLS port',
            );
        }
    }

    return config;
}

// Từ chối URL có host hoặc giao thức sai trước khi thư viện hạ tầng sử dụng chúng.
function validateUrl(name: string, value: string, protocols: string[]): void {
    let parsed: URL;
    try {
        parsed = new URL(value);
    } catch {
        throw new Error(`${name} must be a valid URL`);
    }

    if (!protocols.includes(parsed.protocol) || !parsed.hostname) {
        throw new Error(`${name} must use one of: ${protocols.join(', ')}`);
    }
}
