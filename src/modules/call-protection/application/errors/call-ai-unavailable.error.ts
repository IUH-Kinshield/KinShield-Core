export class CallAiUnavailableError extends Error {
    constructor() {
        super('Call analysis service is unavailable');
        this.name = 'CallAiUnavailableError';
    }
}
