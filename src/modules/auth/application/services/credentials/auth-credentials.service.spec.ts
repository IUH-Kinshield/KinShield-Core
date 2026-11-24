import {
    BadRequestException,
    ConflictException,
    UnauthorizedException,
} from '@nestjs/common';
import { PasswordHasher } from '@nestjs/authentication';
import { DuplicateAuthEmailError } from '@/modules/auth/application/errors/duplicate-auth-email.error.js';
import type { AuthUserRepository } from '@/modules/auth/application/ports/auth-user.repository.js';
import type { LoginAttemptLimiter } from '@/modules/auth/application/ports/login-attempt-limiter.port.js';
import type {
    AuthUser,
    AuthUserCredentials,
} from '@/modules/auth/application/types/auth-user.type.js';
import { AuthCredentialsService } from './auth-credentials.service.js';

const testUser: AuthUser = {
    id: '80f4b5ba-1725-4f7b-a685-d709934b9c08',
    email: 'user@example.test',
    displayName: 'Test User',
    emailVerified: false,
    status: 'active',
    authVersion: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
};

const testCredentials: AuthUserCredentials = {
    ...testUser,
    passwordHash: '$scrypt$stored-hash',
};

// Truy xuất spy theo tên property để assertion không gọi nhầm method có receiver.
function getMockFunction(
    target: object,
    method: string,
): ReturnType<typeof vi.fn> {
    return Reflect.get(target, method) as ReturnType<typeof vi.fn>;
}
describe('AuthCredentialsService', () => {
    let target: AuthCredentialsService;
    let mockUsers: AuthUserRepository;
    let mockAttempts: LoginAttemptLimiter;
    let mockPasswordHasher: PasswordHasher;

    beforeEach(() => {
        mockUsers = {
            create: vi.fn().mockResolvedValue(testUser),
            findById: vi.fn().mockResolvedValue(testUser),
            findByEmail: vi.fn().mockResolvedValue(testUser),
            findCredentialsByEmail: vi.fn().mockResolvedValue(testCredentials),
            findCredentialsById: vi.fn().mockResolvedValue(testCredentials),
            findPasswordResetIdentity: vi.fn().mockResolvedValue(null),
            markEmailVerified: vi.fn().mockResolvedValue(true),
            updatePasswordHashIfUnchanged: vi.fn().mockResolvedValue(true),
            changePasswordHashIfUnchanged: vi.fn().mockResolvedValue(true),
            updatePasswordAndBumpAuthVersion: vi
                .fn()
                .mockResolvedValue(undefined),
            bumpAuthVersion: vi.fn().mockResolvedValue(true),
        };
        mockAttempts = {
            consume: vi.fn().mockResolvedValue(true),
            reset: vi.fn().mockResolvedValue(undefined),
        };
        mockPasswordHasher = {
            hash: vi.fn().mockResolvedValue('$scrypt$new-hash'),
            verify: vi.fn((password: string) =>
                Promise.resolve(
                    ['correct password', 'current long password'].includes(
                        password,
                    ),
                ),
            ),
            needsRehash: vi.fn().mockReturnValue(false),
        } as unknown as PasswordHasher;
        target = new AuthCredentialsService(
            mockUsers,
            mockAttempts,
            mockPasswordHasher,
        );
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('should normalize email and store a hash when registering', async () => {
        // GIVEN: Cấp thông tin hợp lệ và một password hasher giả lập.
        const input = {
            email: '  USER@EXAMPLE.TEST ',
            displayName: '  Test User  ',
            password: 'A sufficiently long test passphrase',
        };

        // WHEN: Tạo tài khoản mới.
        const result = await target.register(input);

        // THEN: Repository chỉ nhận email chuẩn hóa, tên đã trim và password hash.
        expect(
            getMockFunction(mockPasswordHasher, 'hash'),
        ).toHaveBeenCalledWith(input.password);
        expect(getMockFunction(mockUsers, 'create')).toHaveBeenCalledWith({
            email: 'user@example.test',
            displayName: 'Test User',
            passwordHash: '$scrypt$new-hash',
        });
        expect(result).toEqual(testUser);
    });

    it('should map the unique email conflict to HTTP 409', async () => {
        // GIVEN: Mô phỏng unique index từ chối email đã tồn tại.
        getMockFunction(mockUsers, 'create').mockRejectedValue(
            new DuplicateAuthEmailError(),
        );

        // WHEN: Đăng ký bằng địa chỉ trùng.
        const result = target.register({
            email: 'user@example.test',
            displayName: 'Another User',
            password: 'A sufficiently long test passphrase',
        });

        // THEN: Chỉ lỗi unique được chuyển thành ConflictException.
        await expect(result).rejects.toBeInstanceOf(ConflictException);
        expect(getMockFunction(mockUsers, 'create')).toHaveBeenCalledTimes(1);
    });

    it('should reject a display name that becomes empty after trimming', async () => {
        // GIVEN: Tên hiển thị chỉ chứa khoảng trắng nhưng password hợp lệ.
        // WHEN: Đăng ký tài khoản mới.
        const result = target.register({
            email: 'user@example.test',
            displayName: '   ',
            password: 'A sufficiently long test passphrase',
        });

        // THEN: Dữ liệu hồ sơ bị từ chối trước khi băm hoặc ghi tài khoản.
        await expect(result).rejects.toBeInstanceOf(BadRequestException);
        expect(
            getMockFunction(mockPasswordHasher, 'hash'),
        ).not.toHaveBeenCalled();
        expect(getMockFunction(mockUsers, 'create')).not.toHaveBeenCalled();
    });

    it('should stop login before hashing when the account rate limit is reached', async () => {
        // GIVEN: Redis báo email đã vượt giới hạn thử password.
        getMockFunction(mockAttempts, 'consume').mockResolvedValue(false);

        // WHEN: Thử đăng nhập thêm lần nữa.
        const result = target.authenticate(
            'user@example.test',
            'incorrect password',
        );

        // THEN: Không chạy truy vấn credential hoặc scrypt sau khi bị chặn.
        await expect(result).rejects.toMatchObject({ status: 429 });
        expect(
            getMockFunction(mockUsers, 'findCredentialsByEmail'),
        ).not.toHaveBeenCalled();
        expect(
            getMockFunction(mockPasswordHasher, 'verify'),
        ).not.toHaveBeenCalled();
    });

    it('should run dummy password verification when the email is unknown', async () => {
        // GIVEN: Không có user nào cho địa chỉ được gửi lên.
        getMockFunction(mockUsers, 'findCredentialsByEmail').mockResolvedValue(
            null,
        );
        getMockFunction(mockPasswordHasher, 'verify').mockResolvedValue(false);

        // WHEN: Thử đăng nhập với email chưa đăng ký.
        const result = target.authenticate(
            'missing@example.test',
            'unknown password',
        );

        // THEN: PasswordHasher nhận hash undefined để giữ thời gian so sánh gần như nhau.
        await expect(result).rejects.toBeInstanceOf(UnauthorizedException);
        expect(
            getMockFunction(mockPasswordHasher, 'verify'),
        ).toHaveBeenCalledWith('unknown password', undefined);
        expect(getMockFunction(mockAttempts, 'reset')).not.toHaveBeenCalled();
    });

    it('should return the same credential error when the password is wrong', async () => {
        // GIVEN: User tồn tại nhưng password không khớp.
        getMockFunction(mockPasswordHasher, 'verify').mockResolvedValue(false);

        // WHEN: Gửi password sai.
        const result = target.authenticate(
            'user@example.test',
            'wrong password',
        );

        // THEN: Không tiết lộ email có tồn tại hay không.
        await expect(result).rejects.toMatchObject({
            status: 401,
            message: 'Invalid email or password',
        });
        expect(getMockFunction(mockAttempts, 'reset')).not.toHaveBeenCalled();
    });

    it('should verify credentials but reject a disabled account', async () => {
        // GIVEN: Account bị khóa nhưng vẫn có password hash.
        getMockFunction(mockUsers, 'findCredentialsByEmail').mockResolvedValue({
            ...testCredentials,
            status: 'disabled',
        });

        // WHEN: Thử đăng nhập bằng password đúng.
        const result = target.authenticate(
            'user@example.test',
            'correct password',
        );

        // THEN: Hash vẫn được kiểm tra trước khi trạng thái khóa từ chối tài khoản.
        await expect(result).rejects.toBeInstanceOf(UnauthorizedException);
        expect(
            getMockFunction(mockPasswordHasher, 'verify'),
        ).toHaveBeenCalledWith(
            'correct password',
            testCredentials.passwordHash,
        );
    });

    it('should strip credentials and upgrade an old password hash on login', async () => {
        // GIVEN: Hash cũ cần được nâng cấp sau khi password đúng.
        getMockFunction(mockPasswordHasher, 'needsRehash').mockReturnValue(
            true,
        );

        // WHEN: Đăng nhập thành công.
        const result = await target.authenticate(
            ' USER@EXAMPLE.TEST ',
            'correct password',
        );

        // THEN: Hash được thay bằng compare-and-set và không xuất hiện trong user object.
        expect(
            getMockFunction(mockUsers, 'updatePasswordHashIfUnchanged'),
        ).toHaveBeenCalledWith(
            testUser.id,
            testCredentials.passwordHash,
            '$scrypt$new-hash',
        );
        expect(getMockFunction(mockAttempts, 'reset')).toHaveBeenCalledWith(
            'user@example.test',
        );
        expect(result).toEqual(testUser);
        expect(result).not.toHaveProperty('passwordHash');
    });

    it('should reject login if a concurrent password change wins during rehash', async () => {
        // GIVEN: Hash hiện tại cần rehash nhưng tài khoản vừa được đổi sang password khác.
        getMockFunction(mockPasswordHasher, 'needsRehash').mockReturnValue(
            true,
        );
        getMockFunction(
            mockUsers,
            'updatePasswordHashIfUnchanged',
        ).mockResolvedValue(false);
        getMockFunction(mockUsers, 'findCredentialsById').mockResolvedValue({
            ...testCredentials,
            passwordHash: '$scrypt$concurrently-changed-hash',
        });
        getMockFunction(mockPasswordHasher, 'verify')
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false);

        // WHEN: Đăng nhập bằng password được đọc trước khi request đổi password commit.
        const result = target.authenticate(
            'user@example.test',
            'correct password',
        );

        // THEN: Hash mới được kiểm tra lại và password cũ không nhận được phiên.
        await expect(result).rejects.toMatchObject({
            status: 401,
            message: 'Invalid email or password',
        });
        expect(
            getMockFunction(mockUsers, 'updatePasswordHashIfUnchanged'),
        ).toHaveBeenCalledOnce();
        expect(getMockFunction(mockAttempts, 'reset')).not.toHaveBeenCalled();
    });

    it('should require the current password before changing credentials', async () => {
        // GIVEN: PasswordHasher xác nhận current password không đúng.
        getMockFunction(mockPasswordHasher, 'verify').mockResolvedValue(false);

        // WHEN: Yêu cầu đổi password bằng credential sai.
        const result = target.changePassword(
            testUser.id,
            'wrong current password',
            'A different long passphrase',
        );

        // THEN: Password hash không được cập nhật.
        await expect(result).rejects.toBeInstanceOf(UnauthorizedException);
        expect(
            getMockFunction(mockUsers, 'changePasswordHashIfUnchanged'),
        ).not.toHaveBeenCalled();
    });

    it('should reject reusing the current password as the replacement', async () => {
        // GIVEN: Cả current password và replacement đều khớp cùng hash hiện tại.
        getMockFunction(mockPasswordHasher, 'verify')
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(true);

        // WHEN: Yêu cầu đặt lại cùng password.
        const result = target.changePassword(
            testUser.id,
            'same long password',
            'same long password',
        );

        // THEN: Không ghi hash mới hoặc thu hồi phiên khi credential không đổi.
        await expect(result).rejects.toBeInstanceOf(BadRequestException);
        expect(
            getMockFunction(mockPasswordHasher, 'hash'),
        ).not.toHaveBeenCalled();
        expect(
            getMockFunction(mockUsers, 'changePasswordHashIfUnchanged'),
        ).not.toHaveBeenCalled();
    });

    it('should atomically bump auth version when changing password', async () => {
        // GIVEN: Repository trả user đã có auth_version mới sau cập nhật.
        const updatedUser = { ...testUser, authVersion: 2 };
        getMockFunction(mockUsers, 'findById').mockResolvedValue(updatedUser);

        // WHEN: Đổi password bằng current credential hợp lệ.
        const result = await target.changePassword(
            testUser.id,
            'current long password',
            'A different long passphrase',
        );

        // THEN: Repository so khớp hash cũ trong cùng câu UPDATE và trả auth version mới.
        expect(
            getMockFunction(mockUsers, 'changePasswordHashIfUnchanged'),
        ).toHaveBeenCalledWith(
            testUser.id,
            testCredentials.passwordHash,
            '$scrypt$new-hash',
        );
        expect(result).toEqual(updatedUser);
    });

    it('should reject a password update if another request changed credentials first', async () => {
        // GIVEN: Conditional update báo không còn hash hiện tại.
        getMockFunction(
            mockUsers,
            'changePasswordHashIfUnchanged',
        ).mockResolvedValue(false);

        // WHEN: Đổi password sau khi một request khác đã thắng race.
        const result = target.changePassword(
            testUser.id,
            'current long password',
            'A different long passphrase',
        );

        // THEN: Không tuyên bố thành công khi update không chạm đúng hàng.
        await expect(result).rejects.toBeInstanceOf(ConflictException);
    });
});
