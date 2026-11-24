import type { TokenPair } from '@nestjs/authentication';
import type { AuthUser } from '@/modules/auth/application/types/auth-user.type.js';

// Dữ liệu đăng ký và kết quả đăng nhập chung giữa workflow, controller và credential service.
export type AuthRegistrationInput = {
    email: string;
    displayName: string;
    password: string;
};

export type AuthWorkflowResult = {
    user: AuthUser;
    tokens: TokenPair;
};
