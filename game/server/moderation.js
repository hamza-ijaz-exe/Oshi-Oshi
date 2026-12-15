'use strict';

// Full server-side Moderation Console engine. Handles moderation sessions,
// overview telemetry, player editing/bans/mutes/roster edits, catalog edits,
// banners/auctions/market/lobbies, global chat moderation, live DB backups,
// wipes, restores, and server settings.
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');
const {
  db, DATA_DIR, DB_PATH, SEED_PATH, initDB, tx, now,
  getUser, getSetting, setSetting, addActivity, notify
} = require('./db');
const auth = require('./auth');
const game = require('./game');
const anilist = require('./anilist');
const announcements = require('./announcements');
const chat = require('./chat');
const live = require('./live');

const MOD_TTL = 12 * 60 * 60 * 1000;
const modSessions = new Map(); // tokenHash -> { createdAt, expiresAt, ip }

function codedError(message, code = 'INVALID') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function moderationKey() {
  // Server-only secret: configure MODERATION_KEY in the host environment
  // (Wispbyte). Never ship a fallback here — this repository is public.
  return String(process.env.MODERATION_KEY || '');
}

function isConfigured() {
  return moderationKey().length > 0;
}

function constantEqual(a, b) {
  const bufA = Buffer.from(String(a || ''));
  const bufB = Buffer.from(String(b || ''));
  return bufA.length > 0 && bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex');
}

function verifyPassword(supplied) {
  return constantEqual(supplied, moderationKey());
}

function createModSession(ip = '') {
  const token = crypto.randomBytes(32).toString('base64url');
  const stamp = now();
  modSessions.set(tokenHash(token), { createdAt: stamp, expiresAt: stamp + MOD_TTL, ip });
  return { token, expiresAt: stamp + MOD_TTL };
}

function verifyModToken(token) {
  if (!token) return false;
  const hash = tokenHash(token);
  const entry = modSessions.get(hash);
  if (!entry) return false;
  if (entry.expiresAt <= now()) {
    modSessions.delete(hash);
    return false;
  }
  return true;
}

function deleteModSession(token) {
  if (!token) return;
  modSessions.delete(tokenHash(token));
}

function safeStatSize(filePath) {
  try { return fs.statSync(filePath).size; } catch (_) { return 0; }
}

// ---------------------------------------------------------------------------
// Overview & Telemetry
// ---------------------------------------------------------------------------

function getOverview() {
  const stamp = now();
  const users = db.prepare(`
    SELECT COUNT(*) AS total,
           COALESCE(SUM(yen), 0) AS totalYen,
           COALESCE(SUM(ken), 0) AS totalKen,
           SUM(CASE WHEN is_banned = 1 THEN 1 ELSE 0 END) AS banned,
           SUM(CASE WHEN muted_until = -1 OR muted_until > ? THEN 1 ELSE 0 END) AS muted
    FROM users
  `).get(stamp);

  const since24h = stamp - 24 * 60 * 60 * 1000;
  const txRows = db.prepare(
    'SELECT currency, SUM(amount) AS total FROM transactions WHERE created_at >= ? GROUP BY currency'
  ).all(since24h);
  const net24h = { yen: 0, ken: 0 };
  for (const row of txRows) {
    if (row.currency === 'yen' || row.currency === 'ken') net24h[row.currency] = row.total || 0;
  }

  const catalog = db.prepare(`
    SELECT COUNT(*) AS totalMedia,
           SUM(CASE WHEN media_type = 'MANGA' THEN 1 ELSE 0 END) AS mangaCount,
           SUM(CASE WHEN media_type != 'MANGA' THEN 1 ELSE 0 END) AS animeCount,
           SUM(CASE WHEN source = 'anilist' THEN 1 ELSE 0 END) AS anilistCount,
           SUM(CASE WHEN is_adult = 1 THEN 1 ELSE 0 END) AS adultCount
    FROM anime
  `).get();

  const rarities = Object.fromEntries(
    db.prepare('SELECT rarity, COUNT(*) AS count FROM characters GROUP BY rarity')
      .all().map((row) => [row.rarity, row.count])
  );
  const totalCharacters = Object.values(rarities).reduce((s, v) => s + v, 0);

  const active = {
    roster: db.prepare("SELECT COUNT(*) AS count FROM roster WHERE status = 'active'").get().count,
    runaway: db.prepare("SELECT COUNT(*) AS count FROM roster WHERE status = 'runaway'").get().count,
    auctions: db.prepare("SELECT COUNT(*) AS count FROM auctions WHERE status = 'active' AND ends_at > ?").get(stamp).count,
    listings: db.prepare("SELECT COUNT(*) AS count FROM market_listings WHERE status = 'open' AND ends_at > ?").get(stamp).count,
    lobbies: db.prepare("SELECT COUNT(*) AS count FROM guess_lobbies WHERE status IN ('lobby', 'active')").get().count,
    quests: db.prepare("SELECT COUNT(*) AS count FROM quests WHERE status = 'active'").get().count,
    idle: db.prepare("SELECT COUNT(*) AS count FROM idle_work WHERE status = 'active'").get().count,
    chatMessages: db.prepare('SELECT COUNT(*) AS count FROM chat_messages WHERE deleted_at = 0').get().count,
    announcements: db.prepare('SELECT COUNT(*) AS count FROM announcements').get().count
  };

  const online = live.getOnline();
  const mem = process.memoryUsage();

  return {
    serverTime: stamp,
    uptimeSec: Math.floor(process.uptime()),
    memoryMb: Math.round(mem.rss / 1048576),
    heapMb: Math.round(mem.heapUsed / 1048576),
    onlineCount: online.length,
    online,
    users,
    net24h,
    catalog: { ...catalog, totalCharacters, rarities },
    active,
    db: {
      path: DB_PATH,
      sizeBytes: safeStatSize(DB_PATH),
      walBytes: safeStatSize(`${DB_PATH}-wal`),
      seedBytes: safeStatSize(SEED_PATH)
    },
    settings: getSettings()
  };
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

function listPlayers({ q = '', sort = 'worth', page = 1, limit = 40 } = {}) {
  const search = String(q || '').trim().toLowerCase();
  const pageNum = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(limit) || 40));
  const onlineMap = new Map(live.getOnline().map((item) => [item.userId, item]));

  const rows = db.prepare(`
    SELECT u.*,
           (SELECT COUNT(*) FROM roster r WHERE r.user_id = u.id AND r.status = 'active') AS roster_count,
           (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.expires_at > ?) AS session_count
    FROM users u
  `).all(now());

  const stamp = now();
  let items = rows.map((user) => {
    const online = onlineMap.get(user.id) || null;
    const stats = game.getRosterStats(user.id);
    return {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      yen: user.yen || 0,
      ken: user.ken || 0,
      totalWorth: (user.yen || 0) + (user.ken || 0) * 100000,
      level: user.level || 1,
      exp: user.exp || 0,
      rosterCount: user.roster_count || 0,
      rosterSlots: user.roster_slots || 30,
      power: stats.power,
      isBanned: Boolean(user.is_banned),
      banReason: user.ban_reason || '',
      mutedUntil: user.muted_until || 0,
      isMuted: user.muted_until === -1 || (user.muted_until || 0) > stamp,
      sessionCount: user.session_count || 0,
      online: Boolean(online),
      platform: online?.platform || null,
      ip: online?.ip || null,
      lastAction: online?.lastAction || null,
      createdAt: user.created_at,
      lastSeen: user.last_seen
    };
  });

  if (search) {
    items = items.filter((item) =>
      item.username.toLowerCase().includes(search) ||
      item.displayName.toLowerCase().includes(search) ||
      item.id.toLowerCase().includes(search)
    );
  }

  if (sort === 'online') {
    items.sort((a, b) => Number(b.online) - Number(a.online) || b.lastSeen - a.lastSeen);
  } else if (sort === 'newest') {
    items.sort((a, b) => b.createdAt - a.createdAt);
  } else if (sort === 'power') {
    items.sort((a, b) => b.power - a.power || b.totalWorth - a.totalWorth);
  } else {
    items.sort((a, b) => b.totalWorth - a.totalWorth || b.power - a.power);
  }

  const total = items.length;
  const offset = (pageNum - 1) * pageSize;
  return {
    players: items.slice(offset, offset + pageSize),
    total,
    page: pageNum,
    pages: Math.max(1, Math.ceil(total / pageSize))
  };
}

function getPlayerDossier(userId) {
  const user = getUser(userId);
  if (!user) throw codedError('Player not found.', 'NOT_FOUND');

  const stamp = now();
  const roster = game.getRosterRows(userId, true).map((row) => {
    const pub = game.rosterPublic(row);
    const quest = db.prepare("SELECT id, name, difficulty, ends_at FROM quests WHERE roster_id = ? AND status = 'active'").get(row.id);
    const idle = db.prepare("SELECT id, name, ends_at FROM idle_work WHERE roster_id = ? AND status = 'active'").get(row.id);
    const listed = db.prepare("SELECT id, ends_at FROM market_listings WHERE roster_id = ? AND status = 'open'").get(row.id);
    return { ...pub, busy: quest ? { kind: 'quest', ...quest } : idle ? { kind: 'idle', ...idle } : listed ? { kind: 'market', ...listed } : null };
  });

  const pity = db.prepare(`
    SELECT bp.*, b.title, b.kind, b.active
    FROM banner_pity bp LEFT JOIN banners b ON b.id = bp.banner_id
    WHERE bp.user_id = ? ORDER BY b.active DESC, bp.banner_id DESC
  `).all(userId);

  const daily = db.prepare('SELECT * FROM daily_state WHERE user_id = ?').get(userId) || null;
  const pullCooldowns = db.prepare('SELECT * FROM pull_cooldowns WHERE user_id = ?').all(userId);
  const collections = db.prepare('SELECT * FROM collections WHERE user_id = ? ORDER BY created_at DESC').all(userId);
  const wishlist = db.prepare(`
    SELECT w.character_id, w.created_at, c.name_full, c.rarity
    FROM wishlist w JOIN characters c ON c.id = w.character_id
    WHERE w.user_id = ? ORDER BY w.created_at DESC
  `).all(userId);
  const transactions = db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 60').all(userId);
  const activity = db.prepare('SELECT * FROM activity WHERE user_id = ? ORDER BY created_at DESC LIMIT 60').all(userId);
  const summonLog = db.prepare(`
    SELECT s.*, c.name_full FROM summon_log s LEFT JOIN characters c ON c.id = s.character_id
    WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 40
  `).all(userId);
  const notifications = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').all(userId);
  const sessions = db.prepare('SELECT created_at, expires_at FROM sessions WHERE user_id = ? AND expires_at > ?').all(userId, stamp);
  const online = live.getOnline().find((item) => item.userId === userId) || null;

  return {
    player: {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      yen: user.yen || 0,
      ken: user.ken || 0,
      level: user.level || 1,
      exp: user.exp || 0,
      rosterSlots: user.roster_slots || 30,
      isBanned: Boolean(user.is_banned),
      banReason: user.ban_reason || '',
      mutedUntil: user.muted_until || 0,
      // Same computation the players list uses: without it the dossier's
      // UNMUTE button stayed disabled after MUTE because isMuted was undefined.
      isMuted: user.muted_until === -1 || (user.muted_until || 0) > stamp,
      createdAt: user.created_at,
      lastSeen: user.last_seen,
      online,
      activeSessions: sessions.length
    },
    stats: game.getRosterStats(userId),
    roster,
    pity,
    daily,
    pullCooldowns,
    collections,
    wishlist,
    transactions,
    activity,
    summonLog,
    notifications
  };
}

function updatePlayer(userId, patch = {}) {
  const user = getUser(userId);
  if (!user) throw codedError('Player not found.', 'NOT_FOUND');

  const updates = [];
  const params = [];

  if (patch.username !== undefined) {
    const clean = String(patch.username || '').trim();
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(clean)) {
      throw codedError('Username must be 3-20 letters, numbers, or underscores.');
    }
    const existing = db.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE AND id <> ?').get(clean, userId);
    if (existing) throw codedError('That username is already taken.');
    updates.push('username = ?');
    params.push(clean);
  }
  if (patch.displayName !== undefined) {
    const dn = String(patch.displayName || '').trim().slice(0, 30);
    if (!dn) throw codedError('Display name cannot be blank.');
    updates.push('display_name = ?');
    params.push(dn);
  }
  for (const [key, col, min, max] of [
    ['yen', 'yen', 0, 1e15],
    ['ken', 'ken', 0, 1e12],
    ['level', 'level', 1, 100],
    ['exp', 'exp', 0, 1e12],
    ['rosterSlots', 'roster_slots', 1, 5000]
  ]) {
    if (patch[key] !== undefined) {
      const val = Math.trunc(Number(patch[key]));
      if (!Number.isFinite(val) || val < min || val > max) {
        throw codedError(`${key} must be between ${min} and ${max.toLocaleString()}.`);
      }
      updates.push(`${col} = ?`);
      params.push(val);
    }
  }
  if (patch.password !== undefined && String(patch.password).length > 0) {
    const pw = String(patch.password);
    if (pw.length < 6 || pw.length > 128) throw codedError('Password must be 6-128 characters.');
    const info = auth.hashPassword(pw);
    updates.push('password_hash = ?', 'password_salt = ?');
    params.push(info.hash, info.salt);
  }
  let bannedNow = false;
  if (patch.isBanned !== undefined) {
    const flag = patch.isBanned ? 1 : 0;
    updates.push('is_banned = ?');
    params.push(flag);
    if (flag === 1) bannedNow = true;
  }
  if (patch.banReason !== undefined) {
    updates.push('ban_reason = ?');
    params.push(String(patch.banReason || '').trim().slice(0, 240));
  }
  if (patch.mutedUntil !== undefined) {
    const raw = Number(patch.mutedUntil);
    const val = raw === -1 ? -1 : Math.max(0, Math.trunc(raw || 0));
    updates.push('muted_until = ?');
    params.push(val);
  }

  if (!updates.length) throw codedError('No changes supplied.');
  params.push(userId);
  db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  if (bannedNow) auth.revokeUserSessions(userId);

  live.pushEvent('moderation', {
    userId,
    username: user.username,
    message: `Updated account @${user.username} (${Object.keys(patch).join(', ')}).`
  });
  return getPlayerDossier(userId);
}

function kickPlayer(userId) {
  const user = getUser(userId);
  if (!user) throw codedError('Player not found.', 'NOT_FOUND');
  const kicked = auth.revokeUserSessions(userId);
  live.pushEvent('moderation', { userId, username: user.username, message: `Kicked @${user.username} (${kicked} session(s) revoked).` });
  return { kicked };
}

function deletePlayer(userId) {
  const user = getUser(userId);
  if (!user) throw codedError('Player not found.', 'NOT_FOUND');
  auth.revokeUserSessions(userId);
  tx(() => {
    db.prepare('UPDATE auctions SET highest_bidder = NULL WHERE highest_bidder = ?').run(userId);
    db.prepare('UPDATE raffles SET winner_user_id = NULL WHERE winner_user_id = ?').run(userId);
    // character_drops.picked_by has no ON DELETE CASCADE, so a player who ever
    // claimed a drop used to abort this delete with "FOREIGN KEY constraint
    // failed". Keep the drop history, just unlink the claimer.
    db.prepare('UPDATE character_drops SET picked_by = NULL, picked_at = NULL WHERE picked_by = ?').run(userId);
    db.prepare('DELETE FROM bids WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM guess_lobby_players WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM guess_lobbies WHERE host_id = ?').run(userId);
    db.prepare('DELETE FROM market_offers WHERE buyer_id = ?').run(userId);
    db.prepare('DELETE FROM market_listings WHERE seller_id = ?').run(userId);
    // Catch-all for any other table (or legacy schema) with a foreign key into
    // users, so the final DELETE FROM users can never fail on an FK.
    purgeRowsReferencing('users', userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  });
  live.pushEvent('moderation', { message: `Deleted player account @${user.username}.` });
  return { deleted: true, username: user.username };
}

function notifyPlayer(userId, message, kind = 'info') {
  const user = getUser(userId);
  if (!user) throw codedError('Player not found.', 'NOT_FOUND');
  const clean = String(message || '').trim().slice(0, 500);
  if (!clean) throw codedError('Message is required.');
  const safeKind = ['info', 'success', 'danger', 'warning'].includes(kind) ? kind : 'info';
  notify(userId, clean, safeKind);
  live.pushEvent('moderation', { userId, username: user.username, message: `Notified @${user.username}: ${clean}` });
  return { ok: true };
}

function resetCooldowns(userId, scope = 'all') {
  const user = getUser(userId);
  if (!user) throw codedError('Player not found.', 'NOT_FOUND');
  db.prepare('INSERT OR IGNORE INTO daily_state (user_id) VALUES (?)').run(userId);
  if (scope === 'all' || scope === 'daily') {
    db.prepare('UPDATE daily_state SET last_login_day = NULL WHERE user_id = ?').run(userId);
  }
  if (scope === 'all' || scope === 'weekly') {
    db.prepare('UPDATE daily_state SET last_weekly_week = NULL, last_sunday_week = NULL WHERE user_id = ?').run(userId);
  }
  if (scope === 'all' || scope === 'guess') {
    db.prepare('UPDATE daily_state SET last_guess_at = 0, last_guess_day = NULL WHERE user_id = ?').run(userId);
  }
  if (scope === 'all' || scope === 'marathon') {
    db.prepare('UPDATE daily_state SET last_marathon_at = 0 WHERE user_id = ?').run(userId);
  }
  if (scope === 'all' || scope === 'reflex') {
    db.prepare('UPDATE daily_state SET last_reflex_at = 0 WHERE user_id = ?').run(userId);
  }
  if (scope === 'all' || scope === 'mp') {
    db.prepare('UPDATE daily_state SET last_mp_reward_at = 0 WHERE user_id = ?').run(userId);
  }
  if (scope === 'all' || scope === 'trivia') {
    db.prepare('UPDATE daily_state SET last_trivia_easy = NULL, last_trivia_medium = NULL, last_trivia_hard = NULL WHERE user_id = ?').run(userId);
  }
  if (scope === 'all' || scope === 'pulls') {
    db.prepare('DELETE FROM pull_cooldowns WHERE user_id = ?').run(userId);
  }
  live.pushEvent('moderation', { userId, username: user.username, message: `Reset ${scope} cooldowns for @${user.username}.` });
  return { ok: true };
}

function giveCharacter(userId, { characterId, rarity = null, level = 1 } = {}) {
  const user = getUser(userId);
  if (!user) throw codedError('Player not found.', 'NOT_FOUND');
  const char = game.getCharacter(Number(characterId));
  if (!char) throw codedError('Character not found.', 'NOT_FOUND');
  const safeRarity = game.RARITIES.includes(rarity) ? rarity : (char.rarity || 'Common');
  const safeLevel = Math.max(1, Math.min(100, Math.trunc(Number(level) || 1)));
  const stamp = now();
  const res = db.prepare(`
    INSERT INTO roster (
      user_id, character_id, rarity, level, exp, stars, hunger, energy,
      needs_updated_at, last_care_at, status, source, acquired_at
    ) VALUES (?, ?, ?, ?, 0, 1, 100, 100, ?, ?, 'active', 'moderation', ?)
  `).run(userId, char.id, safeRarity, safeLevel, stamp, stamp, stamp);
  addActivity(userId, 'gift', `Granted ${char.name_full} [${safeRarity}] LV.${safeLevel} by moderation.`, { characterId: char.id });
  notify(userId, `Moderation granted you ${char.name_full} [${safeRarity}] LV.${safeLevel}.`, 'success');
  live.pushEvent('moderation', { userId, username: user.username, message: `Granted ${char.name_full} [${safeRarity}] to @${user.username}.` });
  return { rosterId: Number(res.lastInsertRowid) };
}

function editRosterRow(userId, rosterId, patch = {}) {
  const row = db.prepare('SELECT * FROM roster WHERE id = ? AND user_id = ?').get(Number(rosterId), userId);
  if (!row) throw codedError('Roster character not found.', 'NOT_FOUND');
  const updates = [];
  const params = [];
  if (patch.level !== undefined) {
    updates.push('level = ?');
    params.push(Math.max(1, Math.min(100, Math.trunc(Number(patch.level) || 1))));
  }
  if (patch.stars !== undefined) {
    updates.push('stars = ?');
    params.push(Math.max(1, Math.min(5, Math.trunc(Number(patch.stars) || 1))));
  }
  if (patch.hunger !== undefined) {
    updates.push('hunger = ?');
    params.push(Math.max(0, Math.min(100, Number(patch.hunger) || 0)));
  }
  if (patch.energy !== undefined) {
    updates.push('energy = ?');
    params.push(Math.max(0, Math.min(100, Number(patch.energy) || 0)));
  }
  if (patch.trust !== undefined) {
    updates.push('trust = ?');
    params.push(Math.max(0, Math.min(100, Number(patch.trust) || 0)));
  }
  if (patch.status !== undefined && ['active', 'runaway'].includes(patch.status)) {
    updates.push('status = ?');
    params.push(patch.status);
  }
  if (patch.rarity !== undefined && game.RARITIES.includes(patch.rarity)) {
    updates.push('rarity = ?');
    params.push(patch.rarity);
  }
  if (patch.recall) {
    db.prepare("UPDATE quests SET status = 'cancelled' WHERE roster_id = ? AND status = 'active'").run(row.id);
    db.prepare("UPDATE idle_work SET status = 'cancelled' WHERE roster_id = ? AND status = 'active'").run(row.id);
    updates.push('rest_ends_at = 0');
  }
  if (updates.length) {
    updates.push('needs_updated_at = ?');
    params.push(now(), row.id);
    db.prepare(`UPDATE roster SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  }
  return { ok: true };
}

function removeRosterRow(userId, rosterId) {
  const row = db.prepare('SELECT * FROM roster WHERE id = ? AND user_id = ?').get(Number(rosterId), userId);
  if (!row) throw codedError('Roster character not found.', 'NOT_FOUND');
  tx(() => {
    db.prepare("UPDATE quests SET status = 'cancelled' WHERE roster_id = ? AND status = 'active'").run(row.id);
    db.prepare("UPDATE idle_work SET status = 'cancelled' WHERE roster_id = ? AND status = 'active'").run(row.id);
    const openListings = db.prepare("SELECT id FROM market_listings WHERE roster_id = ? AND status = 'open'").all(row.id);
    for (const l of openListings) {
      game.cancelMarketListing(userId, l.id);
    }
    db.prepare('DELETE FROM market_listings WHERE roster_id = ?').run(row.id);
    db.prepare('DELETE FROM roster WHERE id = ?').run(row.id);
  });
  live.pushEvent('moderation', { userId, message: `Removed roster #${row.id} from player ${userId}.` });
  return { removed: true };
}

function resetPity(userId, bannerId = null) {
  if (bannerId) {
    db.prepare('DELETE FROM banner_pity WHERE user_id = ? AND banner_id = ?').run(userId, Number(bannerId));
  } else {
    db.prepare('DELETE FROM banner_pity WHERE user_id = ?').run(userId);
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Announcements (with read stats)
// ---------------------------------------------------------------------------

function listAnnouncementsAdmin() {
  const totalUsers = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  const rows = db.prepare(`
    SELECT a.*, COUNT(r.user_id) AS read_count
    FROM announcements a
    LEFT JOIN announcement_reads r ON r.announcement_id = a.id
    GROUP BY a.id
    ORDER BY a.pinned DESC, a.created_at DESC, a.id DESC
    LIMIT 200
  `).all();
  return {
    announcements: rows.map((row) => ({
      ...announcements.get(row.id),
      readCount: row.read_count || 0
    })),
    totalUsers,
    kinds: announcements.KINDS
  };
}

// ---------------------------------------------------------------------------
// Global Chat Moderation
// ---------------------------------------------------------------------------

function listChatAdmin(limit = 100) {
  const size = Math.min(200, Math.max(1, Number(limit) || 100));
  const rows = db.prepare(`
    SELECT m.*, u.username, u.display_name, u.level
    FROM chat_messages m
    LEFT JOIN users u ON u.id = m.user_id
    ORDER BY m.id DESC LIMIT ?
  `).all(size);
  return {
    messages: rows.map((row) => ({
      id: row.id,
      userId: row.user_id,
      username: Number(row.is_system) === 2 ? 'command' : (row.username || 'unknown'),
      displayName: Number(row.is_system) === 2 ? 'COMMAND // MODERATION' : (row.display_name || row.username || 'Player'),
      body: row.body,
      deleted: Boolean(row.deleted_at),
      editedAt: row.edited_at || 0,
      isSystem: Number(row.is_system) || 0,
      createdAt: row.created_at
    }))
  };
}

function broadcastChat(rawBody) {
  const body = String(rawBody || '').replace(/\r\n/g, '\n').trim();
  if (!body) throw codedError('Broadcast body is required.');
  if (body.length > chat.BODY_MAX) throw codedError(`Broadcasts are limited to ${chat.BODY_MAX} characters.`);
  const msg = chat.postSystemMessage(null, body, 2);
  live.pushEvent('moderation', { message: `Broadcasted to Global Chat: ${body.slice(0, 80)}` });
  return { message: msg };
}

function deleteChatAdmin(messageId, hard = false) {
  const id = Number(messageId);
  const existing = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id);
  if (!existing) throw codedError('Message not found.', 'NOT_FOUND');
  if (hard) {
    db.prepare('DELETE FROM chat_messages WHERE id = ?').run(id);
    live.pushEvent('moderation', { message: `Purged chat message #${id}.` });
    return { purged: true, id };
  }
  db.prepare("UPDATE chat_messages SET body = '', deleted_at = ?, edited_at = 0 WHERE id = ?").run(now(), id);
  live.pushEvent('moderation', { message: `Soft-deleted chat message #${id}.` });
  return { deleted: true, id };
}

// ---------------------------------------------------------------------------
// Anime / Manga & Character Catalog
// ---------------------------------------------------------------------------

function listMedia({ q = '', type = 'ALL', source = 'ALL', page = 1, limit = 30, recent = false } = {}) {
  const pageNum = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(80, Math.max(1, Number(limit) || 30));
  const offset = (pageNum - 1) * pageSize;
  const where = [];
  const params = [];

  const search = String(q || '').trim();
  if (search) {
    const asId = Number(search);
    if (Number.isInteger(asId) && asId > 0) {
      where.push('(a.id = ? OR a.title_english LIKE ? OR a.title_romaji LIKE ? OR a.title_native LIKE ?)');
      params.push(asId, `%${search}%`, `%${search}%`, `%${search}%`);
    } else {
      where.push('(a.title_english LIKE ? OR a.title_romaji LIKE ? OR a.title_native LIKE ?)');
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
  }
  if (type === 'ANIME' || type === 'MANGA') {
    where.push('a.media_type = ?');
    params.push(type);
  }
  if (source === 'anilist' || source === 'dataset') {
    where.push('a.source = ?');
    params.push(source);
  }
  // "Recently added": anything that landed in the archive in the last 30 days.
  if (recent) {
    where.push('a.imported_at >= ?');
    params.push(now() - 30 * 24 * 60 * 60 * 1000);
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS count FROM anime a ${clause}`).get(...params).count;
  const rows = db.prepare(`
    SELECT a.*, (SELECT COUNT(*) FROM appearances ap WHERE ap.anime_id = a.id) AS char_count
    FROM anime a
    ${clause}
    ORDER BY a.imported_at DESC, a.popularity DESC, a.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, offset);

  return {
    items: rows.map((row) => ({
      id: row.id,
      title: row.title_english || row.title_romaji || row.title_native || `Media #${row.id}`,
      romaji: row.title_romaji || '',
      mediaType: row.media_type || 'ANIME',
      format: row.format || '',
      status: row.status || '',
      seasonYear: row.season_year || null,
      episodes: row.episodes || null,
      chapters: row.chapters || null,
      volumes: row.volumes || null,
      popularity: row.popularity || 0,
      averageScore: row.average_score || null,
      isAdult: Boolean(row.is_adult),
      cover: row.cover_medium || row.cover_large || null,
      source: row.source || 'dataset',
      importedAt: row.imported_at || 0,
      charCount: row.char_count || 0
    })),
    total,
    page: pageNum,
    pages: Math.max(1, Math.ceil(total / pageSize))
  };
}

// Media removal used to run synchronously inside one transaction plus a full
// 83k-row FTS rebuild: the event loop stalled, every API call stopped, the game
// went unresponsive and Wispbyte's healthcheck eventually SIGINT'd the server.
// It now starts immediately and processes a small chunk per event-loop turn so
// everything else stays live; the caller polls listMediaRemovals().
const mediaRemovals = new Map();

function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

function listMediaRemovals() {
  const cutoff = now() - 10 * 60 * 1000;
  for (const [key, task] of mediaRemovals) {
    if (task.status !== 'running' && (task.finishedAt || 0) < cutoff) mediaRemovals.delete(key);
  }
  return [...mediaRemovals.values()].sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
}

function removeMedia(animeId, { deleteOrphans = true } = {}) {
  const id = Number(animeId);
  const existing = db.prepare('SELECT * FROM anime WHERE id = ?').get(id);
  if (!existing) throw codedError('Title not found in database.', 'NOT_FOUND');
  const title = existing.title_english || existing.title_romaji || existing.title_native || `#${id}`;

  const current = mediaRemovals.get(id);
  if (current && current.status === 'running') {
    return { started: true, alreadyRunning: true, id, title, removal: current };
  }

  const task = {
    id,
    title,
    status: 'running',
    phase: 'queued',
    total: 0,
    processed: 0,
    removedChars: 0,
    repointed: 0,
    startedAt: now(),
    finishedAt: 0,
    error: null
  };
  mediaRemovals.set(id, task);

  live.pushEvent('moderation', { message: `Queued removal of "${title}" — running in the background.` });
  runMediaRemoval(task, deleteOrphans).catch((error) => {
    task.status = 'error';
    task.phase = 'failed';
    task.error = String((error && error.message) || error);
    task.finishedAt = now();
    live.pushEvent('moderation', { message: `Media removal failed for "${task.title}": ${task.error}` });
  });
  return { started: true, id, title, removal: task };
}

async function runMediaRemoval(task, deleteOrphans) {
  const id = task.id;
  task.phase = 'scanning';
  await tick();

  const affected = db.prepare('SELECT id FROM characters WHERE primary_anime_id = ?').all(id).map((r) => r.id);
  task.total = affected.length;
  await tick();

  // Unlink appearances FIRST, exactly like the old synchronous version did:
  // characters have an FK to appearances and an FK to anime, so those rows must
  // be gone before any character may be repointed or deleted.
  task.phase = 'unlinking appearances';
  await tick();
  tx(() => {
    db.prepare('DELETE FROM appearances WHERE anime_id = ?').run(id);
    db.prepare('DELETE FROM anilist_imports WHERE media_id = ?').run(id);
  });
  await tick();

  const getChar = db.prepare(`
    SELECT c.id, c.name_full, c.name_native,
           COALESCE(a.title_english, a.title_romaji, a.title_native, '') AS old_title
    FROM characters c LEFT JOIN anime a ON a.id = c.primary_anime_id
    WHERE c.id = ?
  `);
  const nextAppStmt = db.prepare(`
    SELECT ap.anime_id, ap.role,
           COALESCE(a.title_english, a.title_romaji, a.title_native, '') AS title
    FROM appearances ap
    JOIN anime a ON a.id = ap.anime_id
    WHERE ap.character_id = ? AND ap.anime_id <> ?
    ORDER BY CASE ap.role WHEN 'MAIN' THEN 0 WHEN 'SUPPORTING' THEN 1 ELSE 2 END, a.popularity DESC
    LIMIT 1
  `);
  const setPrimary = db.prepare('UPDATE characters SET primary_anime_id = ?, primary_role = ? WHERE id = ?');
  const clearPrimary = db.prepare('UPDATE characters SET primary_anime_id = NULL, primary_role = NULL WHERE id = ?');
  const delChar = db.prepare('DELETE FROM characters WHERE id = ?');
  // character_fts is contentless (content=''), so rows are removed by replaying
  // the original values and re-added with the new anime title.
  const ftsDelete = db.prepare(
    "INSERT INTO character_fts(character_fts, rowid, name_full, name_native, anime_title) VALUES('delete', ?, ?, ?, ?)"
  );
  const ftsInsert = db.prepare(
    'INSERT INTO character_fts (rowid, name_full, name_native, anime_title) VALUES (?, ?, ?, ?)'
  );
  let ftsDirty = false;

  const CHUNK = 30;
  for (let index = 0; index < affected.length; index += CHUNK) {
    const slice = affected.slice(index, index + CHUNK);
    task.phase = `characters ${Math.min(index + CHUNK, affected.length)}/${affected.length}`;
    tx(() => {
      for (const charId of slice) {
        const row = getChar.get(charId);
        if (!row) { task.processed += 1; continue; }
        const name = row.name_full || '';
        const native = row.name_native || '';
        // Exclude the title being removed: its own appearance rows still exist
        // here, and characters.primary_anime_id has an FK to anime(id).
        const next = nextAppStmt.get(charId, id);

        if (next) {
          setPrimary.run(next.anime_id, next.role, charId);
          try {
            ftsDelete.run(charId, name, native, row.old_title || '');
            ftsInsert.run(charId, name, native, next.title || '');
          } catch (_) { ftsDirty = true; }
          task.repointed += 1;
          task.processed += 1;
          continue;
        }

        try {
          ftsDelete.run(charId, name, native, row.old_title || '');
        } catch (_) { ftsDirty = true; }

        const inUse = characterActiveUse(charId);

        if (deleteOrphans && !inUse) {
          purgeCharacterReferences(charId);
          delChar.run(charId);
          task.removedChars += 1;
        } else {
          clearPrimary.run(charId);
          try {
            ftsInsert.run(charId, name, native, '');
          } catch (_) { ftsDirty = true; }
        }
        task.processed += 1;
      }
    });
    await tick();
  }

  task.phase = 'removing title';
  await tick();
  tx(() => {
    db.prepare('DELETE FROM anime WHERE id = ?').run(id);
  });
  await tick();

  // Only reindex/refresh when something actually changed, and only after the
  // title is already gone so the UI never waits on the heavy point.
  if (ftsDirty) {
    task.phase = 'reindexing search';
    await tick();
    anilist.rebuildFts();
  }
  if (task.removedChars > 0) {
    task.phase = 'rebuilding pools';
    await tick();
    game.refreshPools();
  }

  task.status = 'done';
  task.phase = 'done';
  task.processed = task.total;
  task.finishedAt = now();
  live.pushEvent('moderation', {
    message: `Removed media "${task.title}" (${task.removedChars} orphan chars deleted, ${task.repointed} re-pointed).`
  });
  live.broadcast('removal', { id: task.id, status: task.status, title: task.title });
}

function listCharacters({ q = '', rarity = '', page = 1, limit = 30 } = {}) {
  const pageNum = Math.max(1, Number(page) || 1);
  const pageSize = Math.min(80, Math.max(1, Number(limit) || 30));
  const offset = (pageNum - 1) * pageSize;
  const where = [];
  const params = [];
  const search = String(q || '').trim();
  if (search) {
    const asId = Number(search);
    if (Number.isInteger(asId) && asId > 0) {
      where.push('(c.id = ? OR c.name_full LIKE ? OR c.name_native LIKE ?)');
      params.push(asId, `%${search}%`, `%${search}%`);
    } else {
      where.push('(c.name_full LIKE ? OR c.name_native LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
  }
  if (game.RARITIES.includes(rarity)) {
    where.push('c.rarity = ?');
    params.push(rarity);
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = db.prepare(`SELECT COUNT(*) AS count FROM characters c ${clause}`).get(...params).count;
  const rows = db.prepare(`
    SELECT c.*, a.title_english, a.title_romaji, a.title_native, a.media_type,
           (SELECT COUNT(*) FROM roster r WHERE r.character_id = c.id) AS owned_count
    FROM characters c
    LEFT JOIN anime a ON a.id = c.primary_anime_id
    ${clause}
    ORDER BY c.imported_at DESC, c.favourites DESC, c.id DESC
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, offset);

  return {
    items: rows.map((row) => ({ ...game.characterPublic(row), ownedCount: row.owned_count || 0, importedAt: row.imported_at || 0 })),
    total,
    page: pageNum,
    pages: Math.max(1, Math.ceil(total / pageSize))
  };
}

function updateCharacter(characterId, patch = {}) {
  const id = Number(characterId);
  const existing = db.prepare('SELECT * FROM characters WHERE id = ?').get(id);
  if (!existing) throw codedError('Character not found.', 'NOT_FOUND');
  const updates = [];
  const params = [];
  if (patch.nameFull !== undefined) {
    const name = String(patch.nameFull || '').trim().slice(0, 120);
    if (!name) throw codedError('Name cannot be blank.');
    updates.push('name_full = ?');
    params.push(name);
  }
  if (patch.rarity !== undefined) {
    if (!game.RARITIES.includes(patch.rarity)) throw codedError('Invalid rarity.');
    updates.push('rarity = ?');
    params.push(patch.rarity);
  }
  if (patch.favourites !== undefined) {
    updates.push('favourites = ?');
    params.push(Math.max(0, Math.trunc(Number(patch.favourites) || 0)));
  }
  if (!updates.length) throw codedError('No changes supplied.');
  params.push(id);
  db.prepare(`UPDATE characters SET ${updates.join(', ')} WHERE id = ?`).run(...params);
  anilist.rebuildFts();
  game.refreshPools();
  live.pushEvent('moderation', { message: `Edited character #${id} (${existing.name_full}).` });
  return { character: game.characterPublic(game.getCharacter(id)) };
}

// Characters are referenced by roster/market/auction/raffle/drop/history
// tables. Deleting one without clearing those rows raised
// "FOREIGN KEY constraint failed". Live gameplay references still block the
// delete; finished history and JSON id lists are cleaned up with it.
function purgeRowsReferencing(targetTable, id) {
  const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all();
  for (const { name } of tables) {
    if (name === targetTable) continue;
    let fks = [];
    try { fks = db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all(); } catch (_) { continue; }
    for (const fk of fks) {
      if (fk.table !== targetTable || !fk.from) continue;
      try {
        db.prepare(`DELETE FROM ${quote(name)} WHERE ${quote(fk.from)} = ?`).run(id);
      } catch (_) { /* table may be gone mid-cleanup */ }
    }
  }
}

function jsonHasId(raw, id) {
  try {
    const ids = JSON.parse(raw || '[]');
    return Array.isArray(ids) && ids.some((value) => Number(value) === id);
  } catch (_) {
    return false;
  }
}

function stripJsonId(raw, id) {
  try {
    const ids = JSON.parse(raw || '[]');
    if (!Array.isArray(ids)) return null;
    const next = ids.filter((value) => Number(value) !== id);
    return next.length === ids.length ? null : JSON.stringify(next);
  } catch (_) {
    return null;
  }
}

function characterActiveUse(id) {
  if (db.prepare('SELECT 1 FROM roster WHERE character_id = ? LIMIT 1').get(id)) {
    return 'A player owns this character right now. Remove those copies first.';
  }
  if (db.prepare("SELECT 1 FROM market_listings WHERE character_id = ? AND status = 'open' LIMIT 1").get(id)) {
    return 'This character is listed on the market right now. Cancel the listing first.';
  }
  if (db.prepare("SELECT 1 FROM auctions WHERE character_id = ? AND status = 'active' LIMIT 1").get(id)) {
    return 'This character is in a live auction right now.';
  }
  if (db.prepare("SELECT 1 FROM raffles WHERE prize_character_id = ? AND status = 'active' LIMIT 1").get(id)) {
    return 'This character is the prize of a live raffle.';
  }
  if (db.prepare("SELECT 1 FROM character_drops WHERE character_id = ? AND status = 'active' LIMIT 1").get(id)) {
    return 'This character is a live drop right now. Wait for it to expire, then delete it.';
  }
  for (const row of db.prepare('SELECT id, featured_ids FROM banners WHERE active = 1').all()) {
    if (jsonHasId(row.featured_ids, id)) {
      return 'This character is featured in an active summon banner. Rotate the banner first.';
    }
  }
  return '';
}

function purgeCharacterReferences(id) {
  db.prepare('DELETE FROM appearances WHERE character_id = ?').run(id);
  db.prepare('DELETE FROM wishlist WHERE character_id = ?').run(id);
  db.prepare('DELETE FROM guess_sessions WHERE character_id = ?').run(id);
  db.prepare('DELETE FROM character_drops WHERE character_id = ?').run(id);
  db.prepare('DELETE FROM summon_log WHERE character_id = ?').run(id);
  db.prepare('DELETE FROM auctions WHERE character_id = ?').run(id); // bids cascade
  db.prepare('DELETE FROM raffles WHERE prize_character_id = ?').run(id); // entries cascade
  db.prepare('DELETE FROM market_listings WHERE character_id = ?').run(id); // offers cascade
  db.prepare('UPDATE guess_lobby_rounds SET character_id = NULL WHERE character_id = ?').run(id);

  // Catch-all: any other table with a foreign key into characters (including
  // legacy tables added in old versions of the schema) would otherwise abort
  // the delete with "FOREIGN KEY constraint failed". Blocked-live references
  // were already rejected by characterActiveUse() above.
  purgeRowsReferencing('characters', id);

  const updateCollection = db.prepare('UPDATE collections SET character_ids = ? WHERE id = ?');
  for (const row of db.prepare('SELECT id, character_ids FROM collections').all()) {
    const next = stripJsonId(row.character_ids, id);
    if (next !== null) updateCollection.run(next, row.id);
  }
  const updateQueued = db.prepare('UPDATE banner_queue SET featured_ids = ? WHERE id = ?');
  const dropQueued = db.prepare('DELETE FROM banner_queue WHERE id = ?');
  for (const row of db.prepare('SELECT id, featured_ids FROM banner_queue').all()) {
    const next = stripJsonId(row.featured_ids, id);
    if (next === null) continue;
    if (next === '[]') dropQueued.run(row.id);
    else updateQueued.run(next, row.id);
  }
}

function deleteCharacter(characterId) {
  const id = Number(characterId);
  const existing = db.prepare('SELECT * FROM characters WHERE id = ?').get(id);
  if (!existing) throw codedError('Character not found.', 'NOT_FOUND');
  const inUse = characterActiveUse(id);
  if (inUse) throw codedError(inUse, 'INVALID');
  tx(() => {
    purgeCharacterReferences(id);
    db.prepare('DELETE FROM characters WHERE id = ?').run(id);
  });
  anilist.rebuildFts();
  game.refreshPools();
  live.pushEvent('moderation', { message: `Deleted character #${id} (${existing.name_full}).` });
  return { removed: true, id };
}

// ---------------------------------------------------------------------------
// Economy (Banners, Auctions, Market, Lobbies)
// ---------------------------------------------------------------------------

function getEconomyOverview() {
  const stamp = now();
  const banners = db.prepare('SELECT * FROM banners ORDER BY active DESC, id DESC LIMIT 12').all().map((b) => {
    const featuredIds = JSON.parse(b.featured_ids || '[]');
    const featured = featuredIds.map((cid) => game.getCharacter(cid)).filter(Boolean).map(game.characterPublic);
    return { ...b, active: Boolean(b.active), featured };
  });
  const auctions = db.prepare(`
    SELECT a.*, c.name_full, u.username AS bidder_username
    FROM auctions a
    LEFT JOIN characters c ON c.id = a.character_id
    LEFT JOIN users u ON u.id = a.highest_bidder
    ORDER BY CASE WHEN a.status = 'active' THEN 0 ELSE 1 END, a.ends_at DESC
    LIMIT 30
  `).all();
  const listings = db.prepare(`
    SELECT l.*, c.name_full, u.username AS seller_username,
           (SELECT COUNT(*) FROM market_offers o WHERE o.listing_id = l.id AND o.status = 'pending') AS offer_count
    FROM market_listings l
    LEFT JOIN characters c ON c.id = l.character_id
    LEFT JOIN users u ON u.id = l.seller_id
    ORDER BY CASE WHEN l.status = 'open' THEN 0 ELSE 1 END, l.created_at DESC
    LIMIT 40
  `).all();
  const lobbies = db.prepare(`
    SELECT l.*, u.username AS host_username,
           (SELECT COUNT(*) FROM guess_lobby_players p WHERE p.lobby_code = l.code) AS player_count
    FROM guess_lobbies l
    LEFT JOIN users u ON u.id = l.host_id
    ORDER BY l.updated_at DESC LIMIT 25
  `).all();
  const transactions = db.prepare(`
    SELECT t.id, t.currency, t.amount, t.reason, t.created_at, u.username, u.display_name
    FROM transactions t
    LEFT JOIN users u ON u.id = t.user_id
    ORDER BY t.created_at DESC LIMIT 50
  `).all();
  const recentPulls = db.prepare(`
    SELECT s.*, u.username, c.name_full
    FROM summon_log s
    LEFT JOIN users u ON u.id = s.user_id
    LEFT JOIN characters c ON c.id = s.character_id
    ORDER BY s.created_at DESC LIMIT 30
  `).all();
  const pity = db.prepare(`
    SELECT bp.user_id, bp.banner_id, bp.pulls, bp.legendary_pity, bp.hard_pity,
           bp.guaranteed_featured, u.username, u.display_name, b.title
    FROM banner_pity bp
    JOIN users u ON u.id = bp.user_id
    JOIN banners b ON b.id = bp.banner_id
    WHERE b.active = 1 AND (bp.pulls > 0 OR bp.legendary_pity > 0 OR bp.guaranteed_featured = 1)
    ORDER BY bp.guaranteed_featured DESC, bp.legendary_pity DESC, bp.hard_pity DESC
    LIMIT 25
  `).all();
  return {
    serverTime: stamp,
    banners,
    queue: listBannerQueue(),
    slots: game.BANNER_SLOTS || [1, 2],
    cost: game.BANNER_COST.ken,
    pity,
    auctions,
    listings,
    lobbies,
    recentPulls,
    transactions
  };
}

function rotateBanners() {
  db.prepare('UPDATE banners SET active = 0 WHERE active = 1').run();
  game.ensureBanners();
  live.pushEvent('moderation', { message: 'Force-rotated both active summon banners.' });
  return { ok: true };
}

function createCustomBanner({ kind = 'ken', characterId, title, subtitle, days = 14, slot = 1 } = {}) {
  const char = game.getCharacter(Number(characterId));
  if (!char) throw codedError('Pick a valid character to feature.', 'NOT_FOUND');
  const safeSlot = [1, 2].includes(Number(slot)) ? Number(slot) : 1;
  const durationDays = Math.max(1, Math.min(90, Math.trunc(Number(days) || 14)));
  const stamp = now();
  const safeTitle = String(title || '').trim() || `${safeSlot === 2 ? 'Aether' : 'Radiant'} Summon // ${char.name_full}`;
  const safeSub = String(subtitle || '').trim() || 'KEN-SUMMON FEATURED PROTOCOL';
  const desc = `Featured resonance: ${char.name_full}. Custom featured banner authored by moderation.`;
  let newId;
  tx(() => {
    db.prepare('UPDATE banners SET active = 0 WHERE active = 1 AND slot = ?').run(safeSlot);
    const info = db.prepare(`
      INSERT INTO banners (kind, title, subtitle, description, featured_ids, starts_at, ends_at, active, slot)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `).run('ken', safeTitle, safeSub, desc, JSON.stringify([char.id]), stamp, stamp + durationDays * 86400000, safeSlot);
    newId = Number(info.lastInsertRowid);
  });
  live.pushEvent('moderation', { message: `Launched custom KEN banner (slot ${safeSlot}) featuring ${char.name_full}.` });
  return { id: newId, slot: safeSlot };
}

// ---------------------------------------------------------------------------
// Banner queue: scheduled banners that go live when their slot frees up
// ---------------------------------------------------------------------------

function listBannerQueue() {
  return db.prepare('SELECT * FROM banner_queue ORDER BY slot ASC, id ASC').all().map((row) => ({
    ...row,
    slot: Number(row.slot) || 1,
    days: Number(row.days) || 14,
    featured: JSON.parse(row.featured_ids || '[]')
      .map((id) => game.getCharacter(id))
      .filter(Boolean)
      .map(game.characterPublic)
  }));
}

function queueBanner({ characterId, title, subtitle, days = 14, slot = 1 } = {}) {
  const char = game.getCharacter(Number(characterId));
  if (!char) throw codedError('Pick a valid character to feature.', 'NOT_FOUND');
  const safeSlot = [1, 2].includes(Number(slot)) ? Number(slot) : 1;
  const durationDays = Math.max(1, Math.min(90, Math.trunc(Number(days) || 14)));
  const info = db.prepare(`
    INSERT INTO banner_queue (slot, kind, title, subtitle, description, featured_ids, days, created_at)
    VALUES (?, 'ken', ?, ?, ?, ?, ?, ?)
  `).run(
    safeSlot,
    String(title || '').trim() || `${safeSlot === 2 ? 'Aether' : 'Radiant'} Summon // ${char.name_full}`,
    String(subtitle || '').trim() || 'KEN-SUMMON FEATURED PROTOCOL',
    `Featured resonance: ${char.name_full}. Scheduled banner authored by moderation.`,
    JSON.stringify([char.id]),
    durationDays,
    now()
  );
  const id = Number(info.lastInsertRowid);
  live.pushEvent('moderation', {
    message: `Queued banner for slot ${safeSlot}: ${char.name_full} (${durationDays}d, goes live when the slot frees).`
  });
  return { id, slot: safeSlot, days: durationDays };
}

function cancelQueuedBanner(id) {
  const row = db.prepare('SELECT * FROM banner_queue WHERE id = ?').get(Number(id));
  if (!row) throw codedError('Queued banner not found.', 'NOT_FOUND');
  db.prepare('DELETE FROM banner_queue WHERE id = ?').run(row.id);
  live.pushEvent('moderation', { message: `Cancelled queued banner #${row.id} (slot ${row.slot}).` });
  return { removed: row.id };
}

function promoteQueuedBannerNow(id) {
  const row = db.prepare('SELECT * FROM banner_queue WHERE id = ?').get(Number(id));
  if (!row) throw codedError('Queued banner not found.', 'NOT_FOUND');
  let bannerId = null;
  tx(() => {
    db.prepare('UPDATE banners SET active = 0 WHERE active = 1 AND slot = ?').run(Number(row.slot) || 1);
    bannerId = game.promoteQueuedBanner(Number(row.slot) || 1, row.id);
  });
  if (!bannerId) throw codedError('That queued banner could not be promoted.', 'INVALID');
  const char = JSON.parse(row.featured_ids || '[]')[0];
  const name = char ? game.getCharacter(char)?.name_full : null;
  live.pushEvent('moderation', { message: `Queued banner went live in slot ${row.slot}${name ? ` (${name})` : ''}.` });
  return { bannerId, slot: Number(row.slot) || 1 };
}

// ---------------------------------------------------------------------------
// Watch & monitor: everything an operator wants to eyeball in one place
// ---------------------------------------------------------------------------

function getMonitorData() {
  const stamp = now();
  const day = 24 * 60 * 60 * 1000;

  const recentPulls = db.prepare(`
    SELECT s.id, s.source, s.cost, s.currency, s.rarity, s.featured, s.created_at,
           u.username, u.display_name, c.name_full
    FROM summon_log s
    LEFT JOIN users u ON u.id = s.user_id
    LEFT JOIN characters c ON c.id = s.character_id
    ORDER BY s.created_at DESC LIMIT 40
  `).all();

  const transactions = db.prepare(`
    SELECT t.id, t.currency, t.amount, t.reason, t.created_at, u.username, u.display_name
    FROM transactions t
    LEFT JOIN users u ON u.id = t.user_id
    ORDER BY t.created_at DESC LIMIT 50
  `).all();

  const newAccounts = db.prepare(`
    SELECT id, username, display_name, level, yen, ken, created_at, last_seen
    FROM users ORDER BY created_at DESC LIMIT 20
  `).all();

  const topPlayers = db.prepare(`
    SELECT id, username, display_name, level, yen, ken, last_seen,
           (SELECT COUNT(*) FROM roster r WHERE r.user_id = u.id AND r.status = 'active') AS roster_count
    FROM users u ORDER BY (u.yen + u.ken * 100000) DESC LIMIT 10
  `).all();

  const recentChat = db.prepare(`
    SELECT m.id, m.body, m.created_at, m.is_system, m.deleted_at, u.username, u.display_name
    FROM chat_messages m LEFT JOIN users u ON u.id = m.user_id
    ORDER BY m.id DESC LIMIT 30
  `).all();

  const activeSessions = db.prepare(`
    SELECT s.created_at, s.expires_at, u.username, u.display_name
    FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.expires_at > ? ORDER BY s.created_at DESC LIMIT 25
  `).all(stamp);

  const growth = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END) AS last7d,
           SUM(CASE WHEN last_seen >= ? THEN 1 ELSE 0 END) AS active24h
    FROM users
  `).get(stamp - 7 * day, stamp - day);

  const pulls24h = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN rarity = 'Legendary' THEN 1 ELSE 0 END) AS legendaries,
           SUM(CASE WHEN rarity = 'Epic' THEN 1 ELSE 0 END) AS epics
    FROM summon_log WHERE created_at >= ?
  `).get(stamp - day);

  const spend24h = db.prepare(`
    SELECT currency, SUM(amount) AS total FROM transactions
    WHERE created_at >= ? AND amount < 0 GROUP BY currency
  `).all(stamp - day);

  const errors = live.getLogs(80).filter((entry) => entry.level === 'error');

  return {
    serverTime: stamp,
    recentPulls,
    transactions,
    newAccounts,
    topPlayers,
    recentChat,
    activeSessions,
    growth,
    pulls24h,
    spend24h,
    errors,
    online: live.getOnline()
  };
}

function spawnAuction({ characterId, slot = 1, startingBid, hours = 24 } = {}) {
  const char = game.getCharacter(Number(characterId));
  if (!char) throw codedError('Character not found.', 'NOT_FOUND');
  const safeSlot = [1, 2, 3].includes(Number(slot)) ? Number(slot) : 1;
  const durHours = Math.max(1, Math.min(168, Math.trunc(Number(hours) || 24)));
  const bid = Math.max(500, Math.trunc(Number(startingBid) || 25000));
  const stamp = now();
  const info = db.prepare(`
    INSERT INTO auctions (character_id, rarity, slot, currency, starting_bid, current_bid, ends_at, status, created_at)
    VALUES (?, ?, ?, 'yen', ?, 0, ?, 'active', ?)
  `).run(char.id, char.rarity || 'Common', safeSlot, bid, stamp + durHours * 3600000, stamp);
  live.pushEvent('moderation', { message: `Spawned auction for ${char.name_full} (${bid.toLocaleString()} Yen).` });
  return { id: Number(info.lastInsertRowid) };
}

function settleAuctionNow(auctionId) {
  const id = Number(auctionId);
  const auction = db.prepare('SELECT * FROM auctions WHERE id = ?').get(id);
  if (!auction || auction.status !== 'active') throw codedError('Active auction not found.', 'NOT_FOUND');
  db.prepare('UPDATE auctions SET ends_at = ? WHERE id = ?').run(now() - 1000, id);
  game.settleExpiredAuctions();
  live.pushEvent('moderation', { message: `Force-settled auction #${id}.` });
  return { ok: true };
}

function cancelAuctionNow(auctionId) {
  const id = Number(auctionId);
  const auction = db.prepare('SELECT * FROM auctions WHERE id = ?').get(id);
  if (!auction || auction.status !== 'active') throw codedError('Active auction not found.', 'NOT_FOUND');
  tx(() => {
    if (auction.highest_bidder && auction.current_bid > 0) {
      game.addCurrency(auction.highest_bidder, auction.currency || 'yen', auction.current_bid, 'auction_refund_mod', { auctionId: id });
      notify(auction.highest_bidder, `Auction #${id} was cancelled by moderation. Your ${auction.current_bid.toLocaleString()} Yen bid was refunded.`, 'info');
    }
    db.prepare("UPDATE auctions SET status = 'cancelled', settled_at = ? WHERE id = ?").run(now(), id);
  });
  live.pushEvent('moderation', { message: `Cancelled auction #${id} and refunded bidder.` });
  return { ok: true };
}

function cancelMarketListingAdmin(listingId) {
  const listing = db.prepare('SELECT * FROM market_listings WHERE id = ?').get(Number(listingId));
  if (!listing) throw codedError('Listing not found.', 'NOT_FOUND');
  const out = game.cancelMarketListing(listing.seller_id, listing.id);
  notify(listing.seller_id, `Your market listing #${listing.id} was closed by moderation.`, 'info');
  live.pushEvent('moderation', { message: `Force-cancelled market listing #${listing.id}.` });
  return out;
}

function closeLobbyAdmin(code) {
  const lobbyCode = String(code || '').trim().toUpperCase();
  const lobby = db.prepare('SELECT * FROM guess_lobbies WHERE code = ?').get(lobbyCode);
  if (!lobby) throw codedError('Lobby not found.', 'NOT_FOUND');
  tx(() => {
    if (lobby.status === 'active' && (lobby.ante || 0) > 0) {
      const staked = db.prepare('SELECT user_id FROM guess_lobby_players WHERE lobby_code = ? AND staked = 1').all(lobbyCode);
      for (const p of staked) {
        game.addCurrency(p.user_id, 'yen', lobby.ante, 'guess_mp_refund_mod', { lobby: lobbyCode });
        notify(p.user_id, `Multiplayer lobby ${lobbyCode} was closed by moderation. Your ${lobby.ante.toLocaleString()} Yen stake was refunded.`, 'info');
      }
    }
    db.prepare('DELETE FROM guess_lobby_rounds WHERE lobby_code = ?').run(lobbyCode);
    db.prepare('DELETE FROM guess_lobby_players WHERE lobby_code = ?').run(lobbyCode);
    db.prepare('DELETE FROM guess_lobbies WHERE code = ?').run(lobbyCode);
  });
  live.pushEvent('moderation', { message: `Closed multiplayer lobby ${lobbyCode}.` });
  return { closed: true, code: lobbyCode };
}

// ---------------------------------------------------------------------------
// Database Management, Backups, Wipes & Restores
// ---------------------------------------------------------------------------

function getDbInfo() {
  const tables = db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'character_fts_%' AND name != 'sqlite_sequence'
    ORDER BY name
  `).all().map((row) => ({
    name: row.name,
    rows: db.prepare(`SELECT COUNT(*) AS c FROM "${row.name}"`).get().c
  }));
  const backupsDir = path.join(DATA_DIR, 'backups');
  let backups = [];
  if (fs.existsSync(backupsDir)) {
    backups = fs.readdirSync(backupsDir)
      .filter((name) => name.endsWith('.db'))
      .map((name) => ({ name, sizeBytes: safeStatSize(path.join(backupsDir, name)), mtime: fs.statSync(path.join(backupsDir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)
      .slice(0, 15);
  }
  return {
    path: DB_PATH,
    sizeBytes: safeStatSize(DB_PATH),
    walBytes: safeStatSize(`${DB_PATH}-wal`),
    shmBytes: safeStatSize(`${DB_PATH}-shm`),
    seedAvailable: fs.existsSync(SEED_PATH),
    seedBytes: safeStatSize(SEED_PATH),
    tables,
    backups
  };
}

function checkpointAndVacuum() {
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.exec('VACUUM;');
  live.pushEvent('moderation', { message: 'Checkpointed WAL and VACUUMed database.' });
  return getDbInfo();
}

function createBackupFile(saveToBackupsDir = false) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const fileName = `oshi-backup-${stamp}.db`;
  const dir = saveToBackupsDir ? path.join(DATA_DIR, 'backups') : fs.mkdtempSync(path.join(os.tmpdir(), 'oshi-bak-'));
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, fileName);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  return { target, fileName, dir, temporary: !saveToBackupsDir };
}

function swapFromSqliteFile(sourcePath) {
  const escaped = sourcePath.replace(/'/g, "''");
  const src = new DatabaseSync(sourcePath, { readOnly: true });
  let sourceTables;
  try {
    const check = src.prepare('PRAGMA integrity_check').get();
    if (!check || check.integrity_check !== 'ok') throw codedError('Database integrity check failed.');
    sourceTables = src.prepare(`
      SELECT name FROM sqlite_master
      WHERE type = 'table' AND name NOT LIKE 'character_fts%' AND name != 'sqlite_sequence'
    `).all().map((row) => row.name);
    for (const required of ['anime', 'characters', 'users']) {
      if (!sourceTables.includes(required)) throw codedError(`Uploaded database is missing required table "${required}".`);
    }
  } finally {
    src.close();
  }

  // Automatic safety backup before destructive swap.
  createBackupFile(true);

  const localTables = new Set(db.prepare(`
    SELECT name FROM sqlite_master
    WHERE type = 'table' AND name NOT LIKE 'character_fts%' AND name != 'sqlite_sequence'
  `).all().map((row) => row.name));

  db.exec('PRAGMA foreign_keys = OFF;');
  db.exec(`ATTACH DATABASE '${escaped}' AS src_db;`);
  try {
    tx(() => {
      for (const table of localTables) {
        db.exec(`DELETE FROM main."${table}"`);
      }
      for (const table of sourceTables) {
        if (!localTables.has(table)) continue;
        const srcCols = db.prepare(`PRAGMA src_db.table_info("${table}")`).all().map((c) => c.name);
        const dstCols = new Set(db.prepare(`PRAGMA main.table_info("${table}")`).all().map((c) => c.name));
        const common = srcCols.filter((c) => dstCols.has(c)).map((c) => `"${c}"`).join(', ');
        if (!common) continue;
        db.exec(`INSERT INTO main."${table}" (${common}) SELECT ${common} FROM src_db."${table}"`);
      }
    });
  } finally {
    db.exec('DETACH DATABASE src_db;');
    db.exec('PRAGMA foreign_keys = ON;');
  }

  initDB();
  anilist.rebuildFts();
  game.refreshPools();
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
}

function wipeDatabase(scope) {
  const valid = ['chat', 'logs', 'players', 'seed'];
  if (!valid.includes(scope)) throw codedError('Pick a valid wipe scope: chat, logs, players, or seed.');
  createBackupFile(true);

  if (scope === 'chat') {
    tx(() => {
      db.exec('DELETE FROM chat_reads; DELETE FROM chat_messages;');
    });
  } else if (scope === 'logs') {
    tx(() => {
      db.exec(`
        DELETE FROM activity;
        DELETE FROM transactions;
        DELETE FROM notifications;
        DELETE FROM summon_log;
        DELETE FROM guess_sessions;
        DELETE FROM trivia_sessions;
        DELETE FROM reflex_sessions;
      `);
    });
  } else if (scope === 'players') {
    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      tx(() => {
        for (const table of [
          'sessions', 'roster', 'collections', 'wishlist', 'market_offers', 'market_listings',
          'bids', 'banner_pity', 'daily_state', 'pull_cooldowns', 'quests', 'idle_work',
          'raffle_entries', 'guess_lobby_rounds', 'guess_lobby_players', 'guess_lobbies',
          'guess_marathon', 'guess_sessions', 'trivia_sessions', 'reflex_sessions',
          'chat_reads', 'chat_messages', 'announcement_reads', 'activity', 'transactions',
          'notifications', 'summon_log', 'inventory', 'users'
        ]) {
          db.exec(`DELETE FROM "${table}"`);
        }
        db.exec("UPDATE auctions SET highest_bidder = NULL, current_bid = 0 WHERE status = 'active'");
      });
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  } else if (scope === 'seed') {
    if (!fs.existsSync(SEED_PATH)) throw codedError('No seed.db.gz found on disk to restore from.', 'NOT_FOUND');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oshi-seed-'));
    const tmpSeed = path.join(dir, 'seed.db');
    try {
      fs.writeFileSync(tmpSeed, zlib.gunzipSync(fs.readFileSync(SEED_PATH)));
      swapFromSqliteFile(tmpSeed);
    } finally {
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
    }
  }

  live.pushEvent('moderation', { message: `Executed database wipe (${scope}). Safety backup saved.` });
  return getDbInfo();
}

function restoreDatabase(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100 || buffer.subarray(0, 15).toString('ascii') !== 'SQLite format 3') {
    throw codedError('File is not a valid SQLite 3 database.');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oshi-restore-'));
  const tmpFile = path.join(dir, 'upload.db');
  try {
    fs.writeFileSync(tmpFile, buffer);
    swapFromSqliteFile(tmpFile);
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
  live.pushEvent('moderation', { message: 'Restored database from uploaded snapshot.' });
  return getDbInfo();
}

// ---------------------------------------------------------------------------
// Server & App Settings
// ---------------------------------------------------------------------------

function getSettings() {
  return {
    maintenanceMode: getSetting('maintenance_mode', '0') === '1',
    maintenanceMessage: getSetting('maintenance_message', 'Server maintenance in progress. Check back shortly.'),
    registrationsOpen: getSetting('registrations_open', '1') !== '0',
    shellMinPc: getSetting('shell_min_pc', '1.0.0'),
    shellMinAndroid: getSetting('shell_min_android', '1.0.0'),
    shellCritical: getSetting('shell_critical', '0') === '1',
    shellNotes: getSetting('shell_notes', '')
  };
}

function updateSettings(patch = {}) {
  if (patch.maintenanceMode !== undefined) setSetting('maintenance_mode', patch.maintenanceMode ? '1' : '0');
  if (patch.maintenanceMessage !== undefined) {
    setSetting('maintenance_message', String(patch.maintenanceMessage || '').trim().slice(0, 300) || 'Server maintenance in progress.');
  }
  if (patch.registrationsOpen !== undefined) setSetting('registrations_open', patch.registrationsOpen ? '1' : '0');
  if (patch.shellMinPc !== undefined) setSetting('shell_min_pc', String(patch.shellMinPc || '1.0.0').trim().slice(0, 24));
  if (patch.shellMinAndroid !== undefined) setSetting('shell_min_android', String(patch.shellMinAndroid || '1.0.0').trim().slice(0, 24));
  if (patch.shellCritical !== undefined) setSetting('shell_critical', patch.shellCritical ? '1' : '0');
  if (patch.shellNotes !== undefined) setSetting('shell_notes', String(patch.shellNotes || '').trim().slice(0, 500));
  live.pushEvent('moderation', { message: `Updated server settings (${Object.keys(patch).join(', ')}).` });
  return getSettings();
}

module.exports = {
  isConfigured,
  verifyPassword,
  createModSession,
  verifyModToken,
  deleteModSession,
  getOverview,
  listPlayers,
  getPlayerDossier,
  updatePlayer,
  kickPlayer,
  deletePlayer,
  notifyPlayer,
  resetCooldowns,
  giveCharacter,
  editRosterRow,
  removeRosterRow,
  resetPity,
  listAnnouncementsAdmin,
  listChatAdmin,
  broadcastChat,
  deleteChatAdmin,
  listMedia,
  removeMedia,
  listMediaRemovals,
  listCharacters,
  updateCharacter,
  deleteCharacter,
  getEconomyOverview,
  getMonitorData,
  listBannerQueue,
  queueBanner,
  cancelQueuedBanner,
  promoteQueuedBannerNow,
  rotateBanners,
  createCustomBanner,
  spawnAuction,
  settleAuctionNow,
  cancelAuctionNow,
  cancelMarketListingAdmin,
  closeLobbyAdmin,
  getDbInfo,
  checkpointAndVacuum,
  createBackupFile,
  wipeDatabase,
  restoreDatabase,
  getSettings,
  updateSettings
};
