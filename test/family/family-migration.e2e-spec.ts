// Kiểm tra migration Phase 02 trong PostgreSQL LocalStack trên database tạm của từng ca.
import 'reflect-metadata';
import { randomBytes, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { postgresDataSourceOptions } from '@/database/config/typeorm-options.js';
import { CreateAuthenticationTables1795478400000 } from '@/database/migrations/1795478400000-CreateAuthenticationTables.js';
import { UseOpaqueAuthenticationIdentifiers1795478500000 } from '@/database/migrations/1795478500000-UseOpaqueAuthenticationIdentifiers.js';
import { CreateFamilyPairingTables1795651200000 } from '@/database/migrations/1795651200000-CreateFamilyPairingTables.js';

const authMigrations = [
    CreateAuthenticationTables1795478400000,
    UseOpaqueAuthenticationIdentifiers1795478500000,
];
const familyMigrationName = 'CreateFamilyPairingTables1795651200000';
const coSignMigrationName = 'CreateCoSignTables1795651300000';
const familyMigrations = [
    ...authMigrations,
    CreateFamilyPairingTables1795651200000,
];
const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

// Chỉ dùng thông tin kết nối local của runner; tạo và xóa đúng database ngẫu nhiên do ca này sở hữu.
async function withTemporaryDatabase(
    testDatabase: (url: string) => Promise<void>,
): Promise<void> {
    const url = new URL(process.env.DATABASE_URL ?? '');
    if (
        !localHosts.has(url.hostname) ||
        url.pathname !== '/kinshield_core_auth_e2e'
    ) {
        throw new Error('Family migration tests require the local E2E runner');
    }

    const name = `kinshield_family_e2e_${randomBytes(8).toString('hex')}`;
    url.pathname = '/postgres';
    const admin = new Client({ connectionString: url.toString() });
    await admin.connect();

    try {
        // Tên database chỉ ghép từ tiền tố cố định và chuỗi hex do chính test tạo.
        await admin.query(`CREATE DATABASE "${name}"`);
        url.pathname = `/${name}`;
        try {
            await testDatabase(url.toString());
        } finally {
            await admin.query(`DROP DATABASE "${name}"`);
        }
    } finally {
        await admin.end();
    }
}

// Dùng đúng metadata production và tắt synchronize để mọi thay đổi schema đến từ migration.
async function withDataSource<T>(
    url: string,
    run: (database: DataSource) => Promise<T>,
    migrations = postgresDataSourceOptions.migrations,
): Promise<T> {
    const database = await new DataSource({
        ...postgresDataSourceOptions,
        url,
        migrations,
        synchronize: false,
    }).initialize();

    try {
        return await run(database);
    } finally {
        await database.destroy();
    }
}

// Kiểm tra thứ tự migration trên database trống và dùng lỗi PostgreSQL xác nhận constraint thực thi.
it('P02-07 migrates an empty database and enforces active member and invitation uniqueness', async () => {
    await withTemporaryDatabase(async (url) => {
        await withDataSource(url, async (database) => {
            const migrations = await database.runMigrations();
            expect(migrations.map(({ name }) => name)).toEqual([
                'CreateAuthenticationTables1795478400000',
                'UseOpaqueAuthenticationIdentifiers1795478500000',
                familyMigrationName,
                coSignMigrationName,
            ]);
            // Local synchronize phải khớp migration Family và Co-Sign; chỉ xem SQL TypeORM tính.
            const schemaChanges = await database.driver
                .createSchemaBuilder()
                .log();
            expect(
                schemaChanges.upQueries
                    .map(({ query }) => query)
                    .filter((query) =>
                        /\b(?:families|family_memberships|family_invitations|co_sign_requests|co_sign_audit_events)\b/.test(
                            query,
                        ),
                    ),
            ).toEqual([]);

            const familyId = randomUUID();
            const firstUser = randomUUID();
            const secondUser = randomUUID();
            await database.query(
                `INSERT INTO auth_users (id, email, display_name, password_hash)
                 VALUES ($1, 'parent@example.test', 'Parent', 'synthetic-hash'),
                        ($2, 'guardian@example.test', 'Guardian', 'synthetic-hash')`,
                [firstUser, secondUser],
            );
            const [family] = await database.query<{ threshold_vnd: number }[]>(
                'INSERT INTO families (id, name) VALUES ($1, $2) RETURNING threshold_vnd',
                [familyId, 'Gia đình kiểm thử'],
            );
            expect(family.threshold_vnd).toBe(5_000_000);
            await expect(
                database.query(
                    'UPDATE families SET threshold_vnd = 499999 WHERE id = $1',
                    [familyId],
                ),
            ).rejects.toMatchObject({
                code: '23514',
                constraint: 'chk_families_threshold_vnd',
            });

            const addMember = `INSERT INTO family_memberships (id, family_id, user_id, role)
                VALUES ($1, $2, $3, $4)`;
            await database.query(addMember, [
                randomUUID(),
                familyId,
                firstUser,
                'PARENT',
            ]);
            await expect(
                database.query(addMember, [
                    randomUUID(),
                    familyId,
                    firstUser,
                    'GUARDIAN',
                ]),
            ).rejects.toMatchObject({
                code: '23505',
                constraint: 'idx_family_memberships_active_user',
            });
            await expect(
                database.query(addMember, [
                    randomUUID(),
                    familyId,
                    secondUser,
                    'PARENT',
                ]),
            ).rejects.toMatchObject({
                code: '23505',
                constraint: 'idx_family_memberships_active_role',
            });

            const addInvite = `INSERT INTO family_invitations (id, family_id, created_by_user_id, code_hash, created_at, expires_at)
                VALUES ($1, $2, $3, $4, now(), now() + interval '15 minutes')`;
            const hash = randomBytes(32).toString('hex');
            await database.query(addInvite, [
                randomUUID(),
                familyId,
                firstUser,
                hash,
            ]);
            await expect(
                database.query(addInvite, [
                    randomUUID(),
                    familyId,
                    firstUser,
                    hash,
                ]),
            ).rejects.toMatchObject({
                code: '23505',
                constraint: 'idx_family_invitations_code_hash',
            });
            await expect(database.runMigrations()).resolves.toEqual([]);
        });
    });
});

// Chạy nâng cấp từ auth rồi rollback Co-Sign trước Family, giữ nguyên bản ghi auth.
it('upgrades an existing auth database and rolls back Co-Sign and Family in order', async () => {
    await withTemporaryDatabase(async (url) => {
        const authUserId = randomUUID();
        const familyId = randomUUID();
        const readAuth = 'SELECT * FROM auth_users WHERE id = $1';
        const beforeUpgrade = await withDataSource(
            url,
            async (database) => {
                expect(await database.runMigrations()).toHaveLength(2);
                await database.query(
                    `INSERT INTO auth_users (id, email, display_name, password_hash)
                 VALUES ($1, 'existing@example.test', 'Existing Account', 'synthetic-hash')`,
                    [authUserId],
                );
                return database.query<Record<string, unknown>[]>(readAuth, [
                    authUserId,
                ]);
            },
            authMigrations,
        );

        // Dựng snapshot Phase 02 có dữ liệu trước khi chạy riêng migration Co-Sign.
        const familySnapshot = await withDataSource(
            url,
            async (database) => {
                const migrations = await database.runMigrations();
                expect(migrations.map(({ name }) => name)).toEqual([
                    familyMigrationName,
                ]);
                await database.query(
                    'INSERT INTO families (id, name) VALUES ($1, $2)',
                    [familyId, 'Gia đình có sẵn'],
                );
                await database.query(
                    "INSERT INTO family_memberships (id, family_id, user_id, role) VALUES ($1, $2, $3, 'PARENT')",
                    [randomUUID(), familyId, authUserId],
                );
                return database.query(
                    'SELECT * FROM family_memberships WHERE family_id = $1',
                    [familyId],
                );
            },
            familyMigrations,
        );

        await withDataSource(url, async (database) => {
            const migrations = await database.runMigrations();
            expect(migrations.map(({ name }) => name)).toEqual([
                coSignMigrationName,
            ]);
            await expect(
                database.query(
                    'SELECT * FROM family_memberships WHERE family_id = $1',
                    [familyId],
                ),
            ).resolves.toEqual(familySnapshot);
            await expect(
                database.query(readAuth, [authUserId]),
            ).resolves.toEqual(beforeUpgrade);
            await expect(database.runMigrations()).resolves.toEqual([]);

            // Rollback Phase 03 phải gỡ hai bảng mới và giữ bảng Family cho ứng dụng Phase 02.
            await database.undoLastMigration();
            await expect(
                database.query(`
                SELECT to_regclass('co_sign_requests') AS requests,
                    to_regclass('co_sign_audit_events') AS audit,
                    to_regclass('families') IS NOT NULL AS family_exists
            `),
            ).resolves.toEqual([
                { requests: null, audit: null, family_exists: true },
            ]);
            await expect(
                database.query(
                    'SELECT * FROM family_memberships WHERE family_id = $1',
                    [familyId],
                ),
            ).resolves.toEqual(familySnapshot);

            await database.undoLastMigration();
            await expect(
                database.query(`SELECT to_regclass('families') AS family,
                to_regclass('family_memberships') AS membership, to_regclass('family_invitations') AS invitation`),
            ).resolves.toEqual([
                { family: null, membership: null, invitation: null },
            ]);
            await expect(
                database.query(readAuth, [authUserId]),
            ).resolves.toEqual(beforeUpgrade);
        });
    });
});
