// Biểu diễn xung đột email duy nhất mà presentation chuyển thành HTTP 409.
export class DuplicateAuthEmailError extends Error {
    constructor() {
        super('An account already exists for this email address');
        this.name = 'DuplicateAuthEmailError';
    }
}
