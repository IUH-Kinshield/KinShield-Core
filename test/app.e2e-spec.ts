import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import {
    createAuthEmailCapture,
    createAuthE2EApplication,
} from './helpers/auth-e2e.helper.js';

describe('Health API (e2e)', () => {
    let app: INestApplication;

    beforeAll(async () => {
        const context = await createAuthE2EApplication(
            createAuthEmailCapture(),
        );
        app = context.app;
    }, 60_000);

    it('should return the health status without authentication', async () => {
        // GIVEN: API module và route dùng cùng cấu hình với main.ts.
        // WHEN: Health probe gọi endpoint công khai.
        // THEN: API báo trạng thái sẵn sàng mà không cần bearer token.
        await request(app.getHttpServer()).get('/api/health').expect(200);
    });

    afterAll(async () => {
        await app?.close();
    }, 30_000);
});
