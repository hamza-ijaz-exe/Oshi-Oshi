'use strict';

const crypto = require('crypto');
const { db, now, getUser, getSetting } = require('./db');
const live = require('./live');

const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  try {
    const actual = crypto.scryptSync(String(password), salt, 64);
    const expected = Buffer.from(expectedHash, 'hex');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (_) {
    return false;
  }
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function createSession(userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  const createdAt = now();
  const expiresAt = createdAt + SESSION_TTL;
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash(token), userId, createdAt, expiresAt);
  return { token, expiresAt };
}

function deleteSession(token) {
  if (!token) return;
  const row = db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(tokenHash(token));
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
  // Signing out must drop the presence dot immediately.
  if (row) live.dropPresence(row.user_id);
}

function revokeUserSessions(userId) {
  if (!userId) return 0;
  const info = db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
  live.dropPresence(userId);
  return info.changes || 0;
}

function cleanupSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
}

function bearerToken(req) {
  const header = req.headers.authorization || '';
  if (header.startsWith('Bearer ')) return header.slice(7).trim();
  if (typeof req.query.token === 'string') return req.query.token.trim();
  return '';
}

function authUser(req) {
  const token = bearerToken(req);
  if (!token) return null;
  const session = db.prepare(
    'SELECT user_id, expires_at FROM sessions WHERE token_hash = ?'
  ).get(tokenHash(token));
  if (!session || session.expires_at <= now()) return null;
  return getUser(session.user_id);
}

function requireAuth(req, res, next) {
  const user = authUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required.' });
  }
  if (user.is_banned) {
    revokeUserSessions(user.id);
    return res.status(403).json({
      error: user.ban_reason ? `Account suspended: ${user.ban_reason}` : 'Your account has been suspended.',
      code: 'BANNED'
    });
  }
  if (getSetting('maintenance_mode', '0') === '1') {
    return res.status(503).json({
      error: getSetting('maintenance_message', 'Server maintenance in progress.'),
      code: 'MAINTENANCE'
    });
  }
  req.user = user;
  req.authToken = bearerToken(req);
  db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(now(), user.id);
  live.recordPresence(req, user);
  next();
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    displayName: user.display_name,
    yen: user.yen,
    ken: user.ken,
    rosterSlots: user.roster_slots,
    level: user.level,
    exp: user.exp,
    mutedUntil: user.muted_until || 0,
    createdAt: user.created_at,
    lastSeen: user.last_seen
  };
}

function validateCredentials(username, password) {
  const clean = String(username || '').trim();
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(clean)) {
    return 'Username must be 3-20 letters, numbers, or underscores.';
  }
  if (String(password || '').length < 6 || String(password || '').length > 128) {
    return 'Password must be 6-128 characters.';
  }
  return null;
}

module.exports = {
  hashPassword,
  verifyPassword,
  createSession,
  deleteSession,
  revokeUserSessions,
  cleanupSessions,
  authUser,
  requireAuth,
  publicUser,
  validateCredentials,
  bearerToken
};
