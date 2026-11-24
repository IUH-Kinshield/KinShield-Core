// Chạy contract auth-store chính thức trên PostgreSQL thật, gồm cả thao tác dùng một lần đồng thời.
import { AuthenticationStorage } from '@nestjs/authentication';
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import type { INestApplication } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthE2EApplication } from '../helpers/auth-e2e.helper.js';
import {
    clearAuthE2EState,
    createAuthEmailCapture,
    createAuthE2EApplication,
} from '../helpers/auth-e2e.helper.js';
import { TypeOrmAuthenticationStore } from '@/modules/auth/infrastructure/authentication-store/typeorm-authentication.store.js';

type AuthenticationStoreSources = {
    sessions: TypeOrmAuthenticationStore;
    refreshTokens: TypeOrmAuthenticationStore;
    emailTokens: TypeOrmAuthenticationStore;
};

// Tái sử dụng adapter production; mỗi case đăng ký store riêng trên các bảng đã làm trống.
function createContractStore(
    context: AuthE2EApplication,
): AuthenticationStoreSources {
    const authenticationStorage = new AuthenticationStorage();
    const store = new TypeOrmAuthenticationStore(
        context.dataSource,
        authenticationStorage,
        10,
    );
    return { sessions: store, refreshTokens: store, emailTokens: store };
}

describe('Authentication storage contracts (e2e)', () => {
    let context: AuthE2EApplication;
    let app: INestApplication;
    let dataSource: DataSource;

    beforeAll(async () => {
        context = await createAuthE2EApplication(createAuthEmailCapture());
        app = context.app;
        dataSource = context.dataSource;
    }, 60_000);

    afterAll(async () => {
        await app?.close();
    }, 30_000);

    const cases = authenticationStoreContract(
        async () => {
            if (!context) {
                throw new Error('E2E application is not initialized');
            }
            return createContractStore(context);
        },
        {
            contracts: ['sessions', 'refreshTokens', 'emailTokens'],
            concurrent: true,
            maxPending: 10,
        },
    );

    it('should create refresh identifier columns as text after migrations', async () => {
        // GIVEN: PostgreSQL schema was initialized from the committed migration chain.

        // WHEN: Read the physical types for package-owned refresh identifiers.
        const columns = (await dataSource.query(
            `SELECT column_name, data_type
             FROM information_schema.columns
             WHERE table_schema = 'public'
               AND table_name = 'auth_refresh_tokens'
               AND column_name IN ('family_id', 'user_id')
             ORDER BY column_name`,
        )) as Array<{ column_name: string; data_type: string }>;

        // THEN: The runtime schema accepts opaque values such as the 22-character family ID.
        expect(columns).toEqual([
            { column_name: 'family_id', data_type: 'text' },
            { column_name: 'user_id', data_type: 'text' },
        ]);
    });

    it.each(cases)('$name', async (contractCase) => {
        // GIVEN: Bảng auth đã trống và Redis DB riêng đã được dọn cho lần kiểm tra này.
        await clearAuthE2EState(dataSource, context.redis, context.emails);

        // WHEN: Chạy các assertion về atomicity, expiry và tính bền vững của contract.
        await contractCase.run();

        // THEN: Hoàn tất không lỗi nghĩa là store production đáp ứng contract được nêu.
        expect(contractCase.contract).toBeTruthy();
    });
});
