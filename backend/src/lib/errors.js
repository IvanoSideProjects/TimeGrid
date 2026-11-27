// One error type for everything the client is allowed to see.
// `code` is stable and machine-readable (the front end translates/branches on it);
// `message` is a French sentence that can be shown as is.
export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest   = (code, message, details) => new HttpError(400, code, message, details);
export const unauthorized = (message = 'Connexion requise.') => new HttpError(401, 'UNAUTHENTICATED', message);
export const forbidden    = (message = 'Action non autorisée.', code = 'FORBIDDEN') => new HttpError(403, code, message);
export const notFound     = (message = 'Élément introuvable.') => new HttpError(404, 'NOT_FOUND', message);
export const conflict     = (code, message, details) => new HttpError(409, code, message, details);
export const unprocessable = (code, message, details) => new HttpError(422, code, message, details);
export const tooMany      = (message, retryAfterSeconds) => {
  const e = new HttpError(429, 'RATE_LIMITED', message);
  e.retryAfter = retryAfterSeconds;
  return e;
};
