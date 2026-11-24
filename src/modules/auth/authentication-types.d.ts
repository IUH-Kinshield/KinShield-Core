import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';

declare module '@nestjs/authentication' {
    interface AuthenticationTypes {
        user: AuthUser;
    }
}
