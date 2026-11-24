import { createApiApp } from './create-api-app.js';

// Bootstrap API chung cho Nest CLI, Docker và entrypoint CommonJS của Vercel.
async function bootstrap() {
    const app = await createApiApp();

    // Ưu tiên PORT của nền tảng; local mặc định 4000 đồng bộ với file env.
    const port = process.env.PORT ?? 4000;
    const environment = process.env.NODE_ENV ?? 'development';
    await app.listen(port);

    // Dùng URL thực tế sau listen để log khớp bind address và cấu hình công khai.
    const appUrl = await app.getUrl();
    const apiBaseUrl = (process.env.API_URL ?? `${appUrl}/api`).replace(
        /\/+$/,
        '',
    );

    console.log(`
╭─ KINSHIELD CORE API ────────────────────────────────────
│  STATUS       RUNNING
│  ENVIRONMENT  ${environment.toUpperCase()}
│  API          ${apiBaseUrl}
│  SWAGGER      ${apiBaseUrl}/docs
│  HEALTH       ${apiBaseUrl}/health
│  PORT         ${port}
╰─────────────────────────────────────────────────────────

`);
}

void bootstrap();
