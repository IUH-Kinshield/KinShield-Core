// Cookie chỉ chứa refresh token opaque; JavaScript frontend không thể đọc giá trị.
export const AUTH_REFRESH_COOKIE_NAME = 'kinshield_refresh';
export const AUTH_REFRESH_COOKIE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const AUTH_REFRESH_COOKIE_PATH = '/api/auth';
