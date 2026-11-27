// Guards used by the routes. They run before the handler and either set req.user or throw.
import { unauthorized, forbidden, HttpError } from '../lib/errors.js';

export const requireAuth = (req) => {
  if (!req.user) throw unauthorized();
};

/** A freshly created or reset account must choose its own password before doing anything else. */
export const requireSettled = (req) => {
  requireAuth(req);
  if (req.user.mustChangePassword) {
    throw new HttpError(403, 'PASSWORD_CHANGE_REQUIRED', 'Vous devez d\'abord choisir un nouveau mot de passe.');
  }
};

export const requireRole = (...roles) => (req) => {
  requireSettled(req);
  if (!roles.includes(req.user.role)) throw forbidden();
};

/** Mutating requests must come from our own front end: JSON + a custom header. A cross-site <form> can send neither. */
export const requireSameOriginIntent = (req) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return;
  const type = String(req.headers['content-type'] || '');
  if (!type.toLowerCase().startsWith('application/json') && req.headers['content-length'] !== '0' && req.headers['content-length'] !== undefined) {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type: application/json requis.');
  }
  if (req.headers['x-timegrid'] !== '1') {
    throw new HttpError(403, 'CSRF', 'En-tête X-TimeGrid manquant.');
  }
};
