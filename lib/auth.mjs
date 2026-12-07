// Accounts for a handful of friends: scrypt password hashes in the store, stateless HMAC-signed session cookie.
import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';

const b64 = (b) => Buffer.from(b).toString('base64url');
export const userId = (name) => String(name || '').trim().toLowerCase();
export const validName = (name) => /^[\p{L}\d_.-]{2,24}$/u.test(String(name || '').trim());

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return { salt, hash: scryptSync(String(password), salt, 32).toString('hex') };
}
export function checkPassword(password, rec) {
  const a = Buffer.from(hashPassword(password, rec.salt).hash, 'hex'), b = Buffer.from(rec.hash, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}
export function sign(payload, secret) {
  const body = b64(JSON.stringify(payload));
  return body + '.' + createHmac('sha256', secret).update(body).digest('base64url');
}
export function verify(token, secret) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) return null;
  const want = createHmac('sha256', secret).update(body).digest();
  const got = Buffer.from(sig, 'base64url');
  if (got.length !== want.length || !timingSafeEqual(got, want)) return null;
  try { const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.exp > Date.now() ? p : null; } catch { return null; }
}
export const safeEqual = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
