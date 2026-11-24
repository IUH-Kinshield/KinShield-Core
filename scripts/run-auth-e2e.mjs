// Chạy E2E với database riêng và namespace Redis riêng trên LocalStack hiện có.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const E2E_DATABASE_NAME = 'kinshield_core_auth_e2e';
const E2E_REDIS_SUFFIX = ':auth-e2e';

// Chuyển URL từ .env sang test database và chặn test vô tình gọi hạ tầng remote.
function createE2eEnvironment(source) {
    if (!source.DATABASE_URL || !source.REDIS_URL) {
        throw new Error('E2E requires DATABASE_URL and REDIS_URL in .env');
    }

    const databaseUrl = new URL(source.DATABASE_URL);
    const redisUrl = new URL(source.REDIS_URL);
    const localHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
    if (
        !localHosts.has(databaseUrl.hostname) ||
        !localHosts.has(redisUrl.hostname)
    ) {
        throw new Error(
            'E2E is restricted to the existing local infrastructure',
        );
    }

    databaseUrl.pathname = `/${E2E_DATABASE_NAME}`;
    const redisPrefix = source.REDIS_KEY_PREFIX ?? 'kinshield:core';
    return {
        ...source,
        DATABASE_URL: databaseUrl.toString(),
        NODE_ENV: 'test',
        TYPEORM_SYNCHRONIZE: 'false',
        REDIS_KEY_PREFIX: redisPrefix.endsWith(E2E_REDIS_SUFFIX)
            ? redisPrefix
            : `${redisPrefix}${E2E_REDIS_SUFFIX}`,
    };
}

// Chạy Vitest tuần tự để migration, truncate và OTP key không tranh chấp giữa test cases.
function runAuthE2e() {
    const environment = createE2eEnvironment(process.env);
    const vitestPath = fileURLToPath(
        new URL('../node_modules/vitest/vitest.mjs', import.meta.url),
    );
    const result = spawnSync(
        process.execPath,
        [
            vitestPath,
            'run',
            '--config',
            './vitest.config.e2e.ts',
            '--maxWorkers=1',
            '--no-file-parallelism',
            ...process.argv.slice(2),
        ],
        { env: environment, stdio: 'inherit' },
    );

    if (result.error) {
        process.stderr.write('Could not start the authentication E2E suite.\n');
        process.exitCode = 1;
        return;
    }
    process.exitCode = result.status ?? 1;
}

runAuthE2e();
