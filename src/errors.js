/** An error whose message is safe to show. `code` is stable for the client; `fields` maps inputs to messages. */
export class AppError extends Error {
  constructor(message, status = 400, code = null, { fields = null, details = null } = {}) {
    super(message);
    this.status = status;
    this.code = code || DEFAULT_CODES[status] || 'ERROR';
    this.fields = fields;
    this.details = details;
  }
}

export const DEFAULT_CODES = {
  400: 'VALIDATION',
  401: 'NO_SESSION',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'TOO_LARGE',
  415: 'UNSUPPORTED_TYPE',
  429: 'RATE_LIMITED'
};

export function fail(message, status = 400, code = null, extra = {}) {
  throw new AppError(message, status, code, extra);
}

/** A validation problem that belongs to one input. */
export const failField = (field, message, status = 400) => fail(message, status, null, { fields: { [field]: message } });

/** Ids in paths and bodies are positive integers; anything else is treated as not found. */
export function positiveId(raw) {
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw > 0 ? raw : 0;
  return typeof raw === 'string' && /^[1-9]\d{0,15}$/.test(raw) ? Number(raw) : 0;
}
