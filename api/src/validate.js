import { HttpError } from './http-kit.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const B64U = /^[A-Za-z0-9_-]+$/;
export const HANDLE = /^[a-z0-9][a-z0-9_-]{2,31}$/;

const bad = field => new HttpError(400, 'invalid_' + field);

export function uuid(value, field) {
  if (typeof value !== 'string' || !UUID.test(value)) throw bad(field);
  return value;
}

export function b64u(value, field, length) {
  if (typeof value !== 'string' || !B64U.test(value) || (length && value.length !== length)) throw bad(field);
  return value;
}

export function int(value, field, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) throw bad(field);
  return value;
}

export function text(value, field, min, max) {
  if (typeof value !== 'string') throw bad(field);
  const trimmed = value.normalize('NFC').trim();
  // Reject control characters and bidi overrides that make names spoofable.
  if (trimmed.length < min || trimmed.length > max || /[\p{Cc}‪-‮⁦-⁩]/u.test(trimmed)) {
    throw bad(field);
  }
  return trimmed;
}

export function object(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad(field);
  return value;
}

export function list(value, field, min, max) {
  if (!Array.isArray(value) || value.length < min || value.length > max) throw bad(field);
  return value;
}

export function uuidList(value, field, max) {
  const ids = list(value, field, 1, max).map(id => uuid(id, field));
  if (new Set(ids).size !== ids.length) throw bad(field);
  return ids;
}

/** Signing keys are P-256 SPKI (91 bytes), signatures P1363 (64 bytes), prekeys raw points (65 bytes). */
export const signingKey = (value, field = 'signing_key') => b64u(value, field, 122);
export const signature = (value, field = 'signature') => b64u(value, field, 86);
export const prekeyPoint = (value, field = 'prekey') => b64u(value, field, 87);
