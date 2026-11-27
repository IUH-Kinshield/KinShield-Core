import { validateCoreEnvironment } from './environment.js';

type TestEnvironment = Record<string, string>;

const validEnvironment: TestEnvironment = {
    NODE_ENV: 'development',
    TYPEORM_SYNCHRONIZE: 'true',
    PORT: '4000',
    API_URL: 'http://localhost:4000/api',
    CORS_ORIGIN: 'http://localhost:3000',
    DATABASE_URL: 'postgresql://core:password@localhost:5432/core',
    AI_SERVICE_URL: 'http://localhost:8000',
    REDIS_URL: 'redis://localhost:6379/0',
    AUTH_JWT_SECRET: 'a-secret-that-is-at-least-thirty-two-bytes-long',
    AUTH_JWT_ISSUER: 'http://localhost:4000',
    AUTH_JWT_AUDIENCE: 'kinshield-web',
    AUTH_EMAIL_VERIFICATION_URL: 'http://localhost:3000/verify-email',
    AUTH_PASSWORD_RESET_URL: 'http://localhost:3000/reset-password',
    SMTP_HOST: 'localhost',
    SMTP_PORT: '1025',
    SMTP_USER: '',
    SMTP_PASSWORD: '',
    SMTP_FROM: 'KinShield <no-reply@kinshield.click>',
};

describe('validateCoreEnvironment', () => {
    it('requires AI_SERVICE_URL', () => {
        const environment = { ...validEnvironment };
        Reflect.deleteProperty(environment, 'AI_SERVICE_URL');

        expect(() => validateCoreEnvironment(environment)).toThrow(
            'Missing required environment variable: AI_SERVICE_URL',
        );
    });

    it('rejects an AI service URL with an unsupported protocol', () => {
        expect(() =>
            validateCoreEnvironment({
                ...validEnvironment,
                AI_SERVICE_URL: 'ftp://localhost:8000',
            }),
        ).toThrow('AI_SERVICE_URL must use one of: http:, https:');
    });

    it('requires HTTPS for the production AI service URL', () => {
        expect(() =>
            validateCoreEnvironment({
                ...validEnvironment,
                NODE_ENV: 'production',
                TYPEORM_SYNCHRONIZE: 'false',
                CORS_ORIGIN: 'https://kinshield.click',
                AUTH_JWT_ISSUER: 'https://api-core.kinshield.click',
                AUTH_EMAIL_VERIFICATION_URL: 'https://kinshield.click/verify-email',
                AUTH_PASSWORD_RESET_URL: 'https://kinshield.click/reset-password',
                API_URL: 'https://api-core.kinshield.click/api',
                AI_SERVICE_URL: 'http://api-ai.kinshield.click',
                SMTP_HOST: 'smtp.gmail.com',
                SMTP_PORT: '587',
                SMTP_USER: 'mailer@gmail.com',
                SMTP_PASSWORD: 'gmail-app-password',
            }),
        ).toThrow('AI_SERVICE_URL must use HTTPS in production');
    });

    it('should accept complete local configuration and preserve the selected port', () => {
        // GIVEN: Mọi biến bắt buộc đều có giá trị phù hợp với môi trường local.
        // WHEN: Kiểm tra cấu hình trước khi Nest mở kết nối hạ tầng.
        const result = validateCoreEnvironment(validEnvironment);

        // THEN: Cổng và địa chỉ SMTP giữ nguyên để các adapter dùng thống nhất.
        expect(result.PORT).toBe('4000');
        expect(result.REDIS_URL).toBe('redis://localhost:6379/0');
        expect(result.REDIS_KEY_PREFIX).toBe('kinshield:core');
        expect(result.TYPEORM_SYNCHRONIZE).toBe('true');
        expect(result.AUTH_EMAIL_OTP_TTL_SECONDS).toBe('600');
        expect(result.AUTH_EMAIL_OTP_MAX_ATTEMPTS).toBe('5');
        expect(result.SMTP_HOST).toBe('localhost');
        expect(result.SMTP_PORT).toBe('1025');
    });

    it('should default schema synchronization off when the flag is omitted', () => {
        // GIVEN: Cấu hình local không khai báo cờ đồng bộ schema.
        const environment = { ...validEnvironment };
        Reflect.deleteProperty(environment, 'TYPEORM_SYNCHRONIZE');

        // WHEN: Kiểm tra cấu hình trước khi TypeORM mở kết nối.
        const result = validateCoreEnvironment(environment);

        // THEN: Mặc định không tự sửa schema; file .env local có thể bật tường minh.
        expect(result.TYPEORM_SYNCHRONIZE).toBe('false');
    });

    it('should reject schema synchronization in production', () => {
        // GIVEN: Production bật synchronize dù chỉ local development được phép.
        const environment = {
            ...validEnvironment,
            NODE_ENV: 'production',
            TYPEORM_SYNCHRONIZE: 'true',
            CORS_ORIGIN: 'https://kinshield.click',
            AUTH_JWT_ISSUER: 'https://api-core.kinshield.click',
            AUTH_EMAIL_VERIFICATION_URL: 'https://kinshield.click/verify-email',
            AUTH_PASSWORD_RESET_URL: 'https://kinshield.click/reset-password',
            API_URL: 'https://api-core.kinshield.click/api',
            AI_SERVICE_URL: 'https://api-ai.kinshield.click',
            SMTP_HOST: 'smtp.gmail.com',
            SMTP_PORT: '587',
            SMTP_USER: 'mailer@gmail.com',
            SMTP_PASSWORD: 'gmail-app-password',
        };

        // WHEN: Kiểm tra cấu hình production.
        // THEN: Không cho TypeORM tự thay đổi schema production.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'TYPEORM_SYNCHRONIZE must be false in production',
        );
    });

    it('should reject invalid synchronize values', () => {
        // GIVEN: Giá trị cờ không phải chuỗi boolean tường minh.
        const environment = {
            ...validEnvironment,
            TYPEORM_SYNCHRONIZE: 'sometimes',
        };

        // WHEN: Kiểm tra cấu hình trước khi khởi tạo DataSource.
        // THEN: Không coi chuỗi khác false là bật ngầm.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'TYPEORM_SYNCHRONIZE must be true or false',
        );
    });

    it('should reject OTP lifetimes outside the bounded range', () => {
        // GIVEN: OTP có thể tồn tại quá lâu nếu TTL bị cấu hình vượt giới hạn.
        const environment = {
            ...validEnvironment,
            AUTH_EMAIL_OTP_TTL_SECONDS: '3601',
        };

        // WHEN: Kiểm tra cấu hình bảo mật trước khi cấp OTP.
        // THEN: Không khởi động với mã có thời hạn dài hơn 30 phút.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'AUTH_EMAIL_OTP_TTL_SECONDS must be an integer between 60 and 1800',
        );
    });

    it('should reject Redis key prefixes containing unsupported characters', () => {
        // GIVEN: Prefix có ký tự khoảng trắng có thể làm key namespace không rõ ràng.
        const environment = {
            ...validEnvironment,
            REDIS_KEY_PREFIX: 'kinshield core',
        };

        // WHEN: Kiểm tra cấu hình trước lúc Redis adapter tạo key.
        // THEN: Namespace không hợp lệ bị từ chối để giới hạn phạm vi dọn dữ liệu.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'REDIS_KEY_PREFIX may contain only letters, numbers, colon, underscore, and hyphen',
        );
    });

    it('should reject a JWT secret shorter than 32 bytes', () => {
        // GIVEN: Cấu hình hợp lệ nhưng secret không đủ độ dài cho HS256.
        const environment = {
            ...validEnvironment,
            AUTH_JWT_SECRET: 'too-short',
        };

        // WHEN: Kiểm tra cấu hình.
        // THEN: Quá trình khởi động dừng mà không in giá trị secret.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'AUTH_JWT_SECRET must contain at least 32 bytes',
        );
    });

    it('should accept multiple exact frontend origins', () => {
        // GIVEN: Core phục vụ nhiều frontend origin được khai báo tường minh.
        const environment = {
            ...validEnvironment,
            CORS_ORIGIN: 'http://localhost:3000,https://kinshield.click',
        };

        // WHEN: Kiểm tra cấu hình.
        const result = validateCoreEnvironment(environment);

        // THEN: Danh sách origin hợp lệ được giữ để bootstrap áp dụng CORS.
        expect(result.CORS_ORIGIN).toBe(environment.CORS_ORIGIN);
    });

    it('should reject a CORS value containing a path', () => {
        // GIVEN: Origin sai vì chứa path thay vì chỉ domain và scheme.
        const environment = {
            ...validEnvironment,
            CORS_ORIGIN: 'https://kinshield.click/account',
        };

        // WHEN: Kiểm tra cấu hình.
        // THEN: Cấu hình bị từ chối để so sánh Origin không bị mở rộng ngoài ý muốn.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'CORS_ORIGIN entries must be exact origins without paths',
        );
    });

    it('should require HTTPS and secure SMTP in production', () => {
        // GIVEN: URL public vẫn là HTTP và SMTP chưa bật TLS.
        const environment = {
            ...validEnvironment,
            NODE_ENV: 'production',
            TYPEORM_SYNCHRONIZE: 'false',
            AUTH_JWT_ISSUER: 'http://api.kinshield.click',
            AI_SERVICE_URL: 'https://api-ai.kinshield.click',
        };

        // WHEN: Kiểm tra cấu hình production.
        // THEN: Cấu hình bị từ chối trước khi phát hành cookie hoặc token.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'AUTH_JWT_ISSUER must use HTTPS in production',
        );
    });

    it('should accept production Gmail SMTP with an app password on port 587', () => {
        // GIVEN: URL public dùng HTTPS và Gmail SMTP có user cùng app password.
        const environment = {
            ...validEnvironment,
            NODE_ENV: 'production',
            TYPEORM_SYNCHRONIZE: 'false',
            CORS_ORIGIN: 'https://kinshield.click',
            AUTH_JWT_ISSUER: 'https://api-core.kinshield.click',
            AUTH_EMAIL_VERIFICATION_URL: 'https://kinshield.click/verify-email',
            AUTH_PASSWORD_RESET_URL: 'https://kinshield.click/reset-password',
            API_URL: 'https://api-core.kinshield.click/api',
            AI_SERVICE_URL: 'https://api-ai.kinshield.click',
            SMTP_HOST: 'smtp.gmail.com',
            SMTP_PORT: '587',
            SMTP_USER: 'mailer@gmail.com',
            SMTP_PASSWORD: 'gmail-app-password',
        };

        // WHEN: Kiểm tra cấu hình production.
        const result = validateCoreEnvironment(environment);

        // THEN: Gmail được cấu hình qua host, cổng và app password mà không cần SMTP URL.
        expect(result.SMTP_HOST).toBe('smtp.gmail.com');
        expect(result.SMTP_PORT).toBe('587');
    });

    it('should reject production mail configuration without an app password', () => {
        // GIVEN: URL public hợp lệ nhưng Gmail SMTP thiếu thông tin xác thực.
        const environment = {
            ...validEnvironment,
            NODE_ENV: 'production',
            TYPEORM_SYNCHRONIZE: 'false',
            CORS_ORIGIN: 'https://kinshield.click',
            AUTH_JWT_ISSUER: 'https://api-core.kinshield.click',
            AUTH_EMAIL_VERIFICATION_URL: 'https://kinshield.click/verify-email',
            AUTH_PASSWORD_RESET_URL: 'https://kinshield.click/reset-password',
            API_URL: 'https://api-core.kinshield.click/api',
            SMTP_HOST: 'smtp.gmail.com',
            SMTP_PORT: '587',
            SMTP_USER: 'mailer@gmail.com',
            SMTP_PASSWORD: '',
        };

        // WHEN: Kiểm tra cấu hình production.
        // THEN: Không khởi động transport Gmail nếu app password chưa được nạp.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'SMTP_USER and SMTP_PASSWORD must be configured together',
        );
    });

    it('should reject an out-of-range listening port', () => {
        // GIVEN: Cấu hình dùng cổng vượt khỏi dải TCP hợp lệ.
        const environment = { ...validEnvironment, PORT: '70000' };

        // WHEN: Kiểm tra cấu hình.
        // THEN: Lỗi chỉ rõ ràng buộc cổng trước lúc khởi chạy listener.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'PORT must be an integer between 1 and 65535',
        );
    });

    it('should reject an unsupported node environment before cookie behavior is selected', () => {
        // GIVEN: NODE_ENV có giá trị lạ khiến cờ Secure của cookie không xác định.
        const environment = { ...validEnvironment, NODE_ENV: 'prod' };

        // WHEN: Kiểm tra cấu hình.
        // THEN: Core dừng trước khi khởi động với cookie có thuộc tính bảo mật sai.
        expect(() => validateCoreEnvironment(environment)).toThrow(
            'NODE_ENV must be development, test, or production',
        );
    });
});
