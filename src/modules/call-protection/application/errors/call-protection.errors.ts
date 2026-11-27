export class CallProtectionAccessError extends Error {
    constructor() {
        super('Call monitoring access denied');
        this.name = 'CallProtectionAccessError';
    }
}

export class CallProtectionInputError extends Error {
    constructor() {
        super('Invalid call monitoring payload');
        this.name = 'CallProtectionInputError';
    }
}

export class CallAlertPersistenceError extends Error {
    constructor() {
        super('SOS delivery could not be confirmed');
        this.name = 'CallAlertPersistenceError';
    }
}
