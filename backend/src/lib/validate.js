// Tiny input validation: every function returns the cleaned value or throws a 422 the client can show.
import { unprocessable, badRequest } from './errors.js';
import { isDate, isTime } from './dates.js';

const fail = (field, message) => unprocessable('INVALID_FIELD', message, { field });

export function asObject(v, what = 'corps de requête') {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) throw badRequest('INVALID_BODY', `Le ${what} doit être un objet JSON.`);
  return v;
}

export function str(v, field, { min = 0, max = 200, optional = false, trim = true } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail(field, `Le champ « ${field} » est requis.`);
  }
  if (typeof v !== 'string') throw fail(field, `Le champ « ${field} » doit être un texte.`);
  const s = trim ? v.trim() : v;
  if (s.length < min) throw fail(field, `Le champ « ${field} » est trop court.`);
  if (s.length > max) throw fail(field, `Le champ « ${field} » est trop long (${max} caractères maximum).`);
  return s;
}

export function int(v, field, { min = -Infinity, max = Infinity, optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail(field, `Le champ « ${field} » est requis.`);
  }
  if (!Number.isInteger(v) || v < min || v > max) throw fail(field, `Le champ « ${field} » est invalide.`);
  return v;
}

export function bool(v, field, { optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail(field, `Le champ « ${field} » est requis.`);
  }
  if (typeof v !== 'boolean') throw fail(field, `Le champ « ${field} » doit être vrai ou faux.`);
  return v;
}

export function oneOf(v, field, allowed, { optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail(field, `Le champ « ${field} » est requis.`);
  }
  if (!allowed.includes(v)) throw fail(field, `Valeur invalide pour « ${field} ».`);
  return v;
}

export function date(v, field, { optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail(field, `Le champ « ${field} » est requis.`);
  }
  if (!isDate(v)) throw fail(field, `« ${field} » doit être une date AAAA-MM-JJ valide.`);
  return v;
}

export function time(v, field) {
  if (!isTime(v)) throw fail(field, `« ${field} » doit être une heure HH:MM valide.`);
  return v;
}

export function color(v, field, { optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional) return undefined;
    throw fail(field, `Le champ « ${field} » est requis.`);
  }
  if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) throw fail(field, `« ${field} » doit être une couleur #RRGGBB.`);
  return v.toLowerCase();
}

/** ids coming from the query string: '12' -> 12 */
export function queryInt(v, field, { optional = true } = {}) {
  if (v === undefined || v === '') {
    if (optional) return undefined;
    throw fail(field, `Le paramètre « ${field} » est requis.`);
  }
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw fail(field, `Le paramètre « ${field} » est invalide.`);
  return n;
}
