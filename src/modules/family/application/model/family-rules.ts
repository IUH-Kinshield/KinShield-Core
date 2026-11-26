// Giữ giới hạn VND và quy tắc thời hạn lời mời nhất quán cho application và API.
export const DEFAULT_FAMILY_THRESHOLD_VND = 5_000_000;
export const MIN_FAMILY_THRESHOLD_VND = 500_000;
export const MAX_FAMILY_THRESHOLD_VND = 500_000_000;
export const FAMILY_INVITATION_TTL_MS = 15 * 60_000;
export const FAMILY_INVITATION_CODE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

// Chỉ chấp nhận số nguyên VND trong cả hai biên của cấu hình bảo vệ.
export function isValidFamilyThresholdVnd(value: number): boolean {
    return (
        Number.isInteger(value) &&
        value >= MIN_FAMILY_THRESHOLD_VND &&
        value <= MAX_FAMILY_THRESHOLD_VND
    );
}
