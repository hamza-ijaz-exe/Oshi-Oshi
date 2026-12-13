'use strict';

// Announcements are written from the moderation console (not from the game) and
// read by every player. Players never write here, so nothing in this module
// trusts a player-supplied author.
const { db, now } = require('./db');

const KINDS = ['update', 'event', 'alert', 'info'];
const TITLE_MAX = 140;
const BODY_MAX = 12000;

function codedError(message, code = 'INVALID') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizeKind(kind) {
  const value = String(kind || '').trim().toLowerCase();
  return KINDS.includes(value) ? value : 'update';
}

function shape(row) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    kind: normalizeKind(row.kind),
    pinned: Boolean(row.pinned),
    author: row.author || 'MODERATION',
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    edited: Boolean(row.edited),
    read: Boolean(row.read)
  };
}

function listForUser(userId) {
  const rows = db.prepare(`
    SELECT a.*, CASE WHEN r.announcement_id IS NULL THEN 0 ELSE 1 END AS read
    FROM announcements a
    LEFT JOIN announcement_reads r
      ON r.announcement_id = a.id AND r.user_id = ?
    ORDER BY a.pinned DESC, a.created_at DESC, a.id DESC
    LIMIT 200
  `).all(userId);
  const items = rows.map(shape);
  return { announcements: items, unread: items.filter((item) => !item.read).length };
}

function unreadCount(userId) {
  return db.prepare(`
    SELECT COUNT(*) AS count FROM announcements a
    WHERE NOT EXISTS (
      SELECT 1 FROM announcement_reads r WHERE r.announcement_id = a.id AND r.user_id = ?
    )
  `).get(userId).count;
}

function markAllRead(userId) {
  const stamp = now();
  db.prepare(`
    INSERT OR IGNORE INTO announcement_reads (user_id, announcement_id, read_at)
    SELECT ?, id, ? FROM announcements
  `).run(userId, stamp);
  return { unread: 0 };
}

function markRead(userId, announcementId) {
  const id = Number(announcementId);
  if (!Number.isInteger(id) || id <= 0) throw codedError('A valid announcement id is required.');
  if (!db.prepare('SELECT id FROM announcements WHERE id = ?').get(id)) {
    throw codedError('Announcement not found.', 'NOT_FOUND');
  }
  db.prepare('INSERT OR IGNORE INTO announcement_reads (user_id, announcement_id, read_at) VALUES (?, ?, ?)')
    .run(userId, id, now());
  return { unread: unreadCount(userId) };
}

function validate({ title, body }, { partial = false } = {}) {
  const next = {};
  if (!partial || title !== undefined) {
    const value = String(title || '').trim();
    if (value.length < 3) throw codedError('Give the announcement a title of at least 3 characters.');
    if (value.length > TITLE_MAX) throw codedError(`Titles are limited to ${TITLE_MAX} characters.`);
    next.title = value;
  }
  if (!partial || body !== undefined) {
    const value = String(body || '').replace(/\r\n/g, '\n').trim();
    if (!value) throw codedError('The announcement needs a body.');
    if (value.length > BODY_MAX) throw codedError(`Announcements are limited to ${BODY_MAX} characters.`);
    next.body = value;
  }
  return next;
}

function create({ title, body, kind, pinned, author } = {}) {
  const clean = validate({ title, body });
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO announcements (title, body, kind, pinned, author, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    clean.title,
    clean.body,
    normalizeKind(kind),
    pinned ? 1 : 0,
    String(author || 'MODERATION').trim().slice(0, 60) || 'MODERATION',
    stamp,
    stamp
  );
  return get(Number(result.lastInsertRowid));
}

function get(id) {
  const row = db.prepare('SELECT * FROM announcements WHERE id = ?').get(Number(id));
  return row ? shape(row) : null;
}

function update(id, patch = {}) {
  const announcementId = Number(id);
  const existing = db.prepare('SELECT * FROM announcements WHERE id = ?').get(announcementId);
  if (!existing) throw codedError('Announcement not found.', 'NOT_FOUND');
  const clean = validate(patch, { partial: true });
  const next = {
    title: clean.title !== undefined ? clean.title : existing.title,
    body: clean.body !== undefined ? clean.body : existing.body,
    kind: patch.kind !== undefined ? normalizeKind(patch.kind) : existing.kind,
    pinned: patch.pinned !== undefined ? (patch.pinned ? 1 : 0) : existing.pinned
  };
  db.prepare('UPDATE announcements SET title = ?, body = ?, kind = ?, pinned = ?, edited = 1, updated_at = ? WHERE id = ?')
    .run(next.title, next.body, next.kind, next.pinned, now(), announcementId);
  return get(announcementId);
}

function remove(id) {
  const announcementId = Number(id);
  const existing = db.prepare('SELECT id FROM announcements WHERE id = ?').get(announcementId);
  if (!existing) throw codedError('Announcement not found.', 'NOT_FOUND');
  db.prepare('DELETE FROM announcements WHERE id = ?').run(announcementId);
  return { removed: true, id: announcementId };
}

module.exports = {
  KINDS,
  listForUser,
  unreadCount,
  markAllRead,
  markRead,
  create,
  update,
  remove,
  get
};
