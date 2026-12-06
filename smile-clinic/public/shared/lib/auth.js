import { q, insert, update } from '../db.js';
import { runtime } from './runtime.js';
import { unauthorized, forbidden } from './errors.js';
import { randomToken, sha256Hex, hashPassword, verifyPassword, needsRehash } from './crypto.js';

export const COOKIE_NAME = 'clinic_session';

export { hashPassword, verifyPassword, needsRehash };

const tokenHash = (token) => sha256Hex(token);

export async function createSession(userId, userAgent) {
  const token = randomToken();
  const now = new Date();
  const expires = new Date(now.getTime() + runtime.sessionDays * 86400_000);
  insert('sessions', {
    token_hash: await tokenHash(token),
    user_id: userId,
    created_at: now.toISOString(),
    expires_at: expires.toISOString(),
    last_seen: now.toISOString(),
    user_agent: (userAgent || '').slice(0, 250),
  });
  return { token, expires };
}

export async function destroySession(token) {
  if (token) q.run('DELETE FROM sessions WHERE token_hash = ?', await tokenHash(token));
}

export async function userFromToken(token) {
  if (!token) return null;
  const row = q.get(
    `SELECT s.token_hash, s.expires_at, u.id, u.name, u.email, u.role, u.color,
            u.active, u.restricted_to
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`,
    await tokenHash(token),
  );
  if (!row) return null;
  if (new Date(row.expires_at) < new Date()) {
    q.run('DELETE FROM sessions WHERE token_hash = ?', row.token_hash);
    return null;
  }
  if (!row.active) return null;

  // A device in daily use should never be asked to sign in again. Without
  // this the window runs from the day of sign-in, so a receptionist's phone
  // logs itself out every week however often it is used — which reads, quite
  // reasonably, as the account not staying open on that phone.
  //
  // The write is skipped while the session is young, so the common request
  // costs one UPDATE of last_seen rather than two of the row.
  const now = new Date();
  const full = runtime.sessionDays * 86400_000;
  const remaining = new Date(row.expires_at) - now;
  const fields = { last_seen: now.toISOString() };
  if (remaining < full - 86400_000) {
    fields.expires_at = new Date(now.getTime() + full).toISOString();
  }
  const columns = Object.keys(fields);
  q.run(
    `UPDATE sessions SET ${columns.map((c) => `${c} = ?`).join(', ')} WHERE token_hash = ?`,
    ...columns.map((c) => fields[c]), row.token_hash,
  );
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    color: row.color,
    // Without this every permission check sees an unrestricted account: the
    // restriction is read from the signed-in user, not looked up again.
    restricted_to: row.restricted_to || '',
    // Set only when the window moved, so the caller knows to tell the browser
    // too: a cookie that expires on its original date would sign the device
    // out regardless of what the server now thinks.
    renewedUntil: fields.expires_at ? new Date(fields.expires_at) : null,
  };
}

export function purgeExpiredSessions() {
  q.run('DELETE FROM sessions WHERE expires_at < ?', new Date().toISOString());
}

export function sessionCookie(token, expires) {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Strict',
    `Expires=${expires.toUTCString()}`,
  ];
  if (runtime.secureCookies) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie() {
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}

/**
 * Permission matrix. A permission is `<resource>:<action>`; '*' means every
 * action on that resource. Roles mirror how a small clinic actually divides
 * work, so a receptionist can run the desk without touching clinical records.
 */
const PERMISSIONS = {
  admin: ['*'],
  dentist: [
    'patients:*', 'appointments:*', 'clinical:*', 'treatments:*',
    'procedures:read', 'invoices:read', 'payments:read', 'reports:read',
    'reports:financial', 'users:read',
    'messages:read', 'messages:write', 'stock:*',
  ],
  receptionist: [
    // Writing up what was done is desk work in a small clinic: the dentist
    // says it, somebody at the front writes it down. Reading the odontogram
    // stays read-only — the chart itself is the dentist's.
    'patients:*', 'appointments:*', 'clinical:read',
    'treatments:read', 'treatments:write',
    'procedures:read', 'invoices:*', 'payments:*', 'expenses:read',
    'reports:read', 'reports:financial', 'users:read',
    'messages:read', 'messages:write', 'stock:*',
  ],
  accountant: [
    'patients:read', 'appointments:read', 'treatments:read', 'procedures:read',
    'invoices:*', 'payments:*', 'expenses:*', 'reports:*', 'users:read',
    'messages:read', 'messages:write', 'stock:read',
  ],
};

/**
 * What an account restricted to the diary may touch.
 *
 * Booking somebody in needs more than the appointment itself: you have to
 * find the person, or write them down if they have never been before, say
 * what they are coming for and which dentist they are seeing, and send them
 * a reminder. That is the whole list. Money, clinical notes, treatments,
 * the reports and the stock cupboard are not on it, and neither is anything
 * that would let the restriction be lifted from inside the app.
 */
const APPOINTMENTS_ONLY = new Set([
  'appointments:read', 'appointments:write', 'appointments:delete',
  'patients:read', 'patients:write',
  'procedures:read', 'users:read',
  'messages:read', 'messages:write',
]);

/**
 * What the money is.
 *
 * Everything an account can do in this clinic, so that a restriction phrased
 * as "all of it except the money" can be written down as exactly that rather
 * than as a list of what is left, which would quietly stop granting anything
 * added later.
 */
const ALL_PERMISSIONS = [
  'appointments:read', 'appointments:write', 'appointments:delete',
  'patients:read', 'patients:write', 'patients:delete',
  'clinical:read', 'clinical:write',
  'treatments:read', 'treatments:write',
  'procedures:read', 'procedures:write',
  'invoices:read', 'invoices:write', 'invoices:void',
  'payments:read', 'payments:write', 'payments:refund', 'payments:delete',
  'expenses:read', 'expenses:write',
  'reports:read', 'reports:financial',
  'messages:read', 'messages:write', 'messages:manage',
  'stock:read', 'stock:write',
  'users:read', 'users:write',
  'settings:write', 'sync:manage',
];

/**
 * The clinic's own books, as opposed to what a patient owes.
 *
 * These are two different kinds of money and a front desk needs one of them.
 * Somebody chasing a debt has to know who has not paid and how much, which
 * means the balances, the invoices and what has been paid against them. What
 * the practice itself earned this month, what it spent, and whether it is up
 * or down are a different question, and not the desk's.
 *
 * It takes payments, because a patient paying at the desk is the desk's
 * whole point. What it cannot do is write a debt off, hand money back, or
 * remove a payment once it is recorded.
 */
const THE_BOOKS = new Set([
  'expenses:read', 'expenses:write',
  'invoices:write', 'invoices:void',
  // Taking money and giving it back are different jobs. A desk takes the
  // cash a patient hands over and writes it down; handing money back, or
  // making a payment disappear afterwards, is how a till is robbed quietly,
  // and stays with whoever keeps the books.
  'payments:refund', 'payments:delete',
  'reports:financial',
]);

/** Each restriction, as a question asked of one permission. */
const RESTRICTIONS = {
  appointments: (permission) => APPOINTMENTS_ONLY.has(permission),
  no_books: (permission) => !THE_BOOKS.has(permission),
};

export function can(user, permission) {
  if (!user) return false;
  // A restriction is applied before the role, and applies to an administrator
  // exactly as it does to anybody else.
  const allows = RESTRICTIONS[user.restricted_to];
  if (allows && !allows(permission)) return false;
  const granted = PERMISSIONS[user.role] || [];
  if (granted.includes('*')) return true;
  const [resource] = permission.split(':');
  return granted.includes(permission) || granted.includes(`${resource}:*`);
}

export function requireAuth(user) {
  if (!user) throw unauthorized();
  return user;
}

export function requirePermission(user, permission) {
  requireAuth(user);
  if (!can(user, permission)) throw forbidden(`Your role (${user.role}) cannot ${permission}`);
  return user;
}

/**
 * What to tell the app this account may do.
 *
 * Takes the whole account, not just the role, so a restricted one is
 * described as restricted — otherwise the screen would offer buttons that
 * the server then refuses, which reads as the app being broken.
 */
export function permissionsFor(user) {
  const role = typeof user === 'string' ? user : user?.role;
  const granted = PERMISSIONS[role] || [];
  const allows = typeof user === 'object' && RESTRICTIONS[user?.restricted_to];
  if (!allows) return granted;

  // Spelled out rather than starred: the app is told exactly what is left,
  // which also means a restricted administrator's '*' has to be expanded
  // instead of handed over whole.
  const byRole = (permission) => granted.includes('*')
    || granted.includes(permission)
    || granted.includes(`${permission.split(':')[0]}:*`);
  return ALL_PERMISSIONS.filter((permission) => byRole(permission) && allows(permission));
}
