export class CallSessionAlreadyExistsError extends Error {
    constructor() {
        super('Call monitoring session already exists');
        this.name = 'CallSessionAlreadyExistsError';
    }
}

export class CallSessionExpiredError extends Error {
    constructor() {
        super('Call monitoring session has expired');
        this.name = 'CallSessionExpiredError';
    }
}

export class CallSessionNotFoundError extends Error {
    constructor() {
        super('Call monitoring session is unavailable');
        this.name = 'CallSessionNotFoundError';
    }
}

export class CallSessionSequenceError extends Error {
    constructor() {
        super('Call monitoring chunk sequence is invalid');
        this.name = 'CallSessionSequenceError';
    }
}

export class CallSessionRateLimitError extends Error {
    constructor() {
        super('Call monitoring chunk rate limit exceeded');
        this.name = 'CallSessionRateLimitError';
    }
}

export class CallSessionStateError extends Error {
    constructor() {
        super('Call monitoring session state is invalid');
        this.name = 'CallSessionStateError';
    }
}
