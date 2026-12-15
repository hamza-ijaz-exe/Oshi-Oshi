'use strict';

// Karuta-style live character drops.
//
// The server spawns a character on a random interval (default 5-15s) all the
// time (even with nobody online) unless moderation pauses it. Every signed-in
// player sees the same drop and has a short claim window (default 10s). The
// first claim wins the character for keeps; unclaimed drops expire and stay in
// the history with no picker. History is kept for one week.
//
// Rarity odds are rolled fresh for every drop from the configured chances
// (default Common 90% / Rare 8% / Epic 1.99% / Legendary 0.01%).
const { db, now, getSetting, setSetting } = require('./db');
const game = require('./game');
const live = require('./live');

const DEFAULTS = {
  enabled: true,
  minGapSec: 5,
  maxGapSec: 15,
  claimSec: 10,
  playerCooldownSec: 0,
  chances: { Common: 90, Rare: 8, Epic: 1.99, Legendary: 0.01 }
};

const HISTORY_LIMIT = 60;
const ADMIN_HISTORY_LIMIT = 100;
const HISTORY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // keep / show one week
const PURGE_INTERVAL_MS = 60 * 60 * 1000;

const lastClaimAt = new Map(); // userId -> timestamp of last successful claim
let ticker = null;
let nextSpawnAt = 0;
let lastPurgeAt = 0;

function clampNum(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function coded(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function getSettings() {
  let stored = {};
  try {
    stored = JSON.parse(getSetting('drops_settings', '') || '{}') || {};
  } catch (_) {
    stored = {};
  }
  const chances = { ...DEFAULTS.chances, ...(stored.chances || {}) };
  return {
    enabled: stored.enabled === undefined ? DEFAULTS.enabled : Boolean(stored.enabled),
    minGapSec: clampNum(stored.minGapSec, DEFAULTS.minGapSec, 1, 3600),
    maxGapSec: clampNum(stored.maxGapSec, DEFAULTS.maxGapSec, 1, 3600),
    claimSec: clampNum(stored.claimSec, DEFAULTS.claimSec, 3, 120),
    playerCooldownSec: clampNum(stored.playerCooldownSec, DEFAULTS.playerCooldownSec, 0, 3600),
    chances: {
      Common: clampNum(chances.Common, DEFAULTS.chances.Common, 0, 100),
      Rare: clampNum(chances.Rare, DEFAULTS.chances.Rare, 0, 100),
      Epic: clampNum(chances.Epic, DEFAULTS.chances.Epic, 0, 100),
      Legendary: clampNum(chances.Legendary, DEFAULTS.chances.Legendary, 0, 100)
    }
  };
}

function updateSettings(patch = {}) {
  const current = getSettings();
  const next = { ...current, chances: { ...current.chances } };

  if (patch.enabled !== undefined) next.enabled = patch.enabled === true || patch.enabled === 1 || patch.enabled === '1';
  if (patch.minGapSec !== undefined) next.minGapSec = clampNum(patch.minGapSec, current.minGapSec, 1, 3600);
  if (patch.maxGapSec !== undefined) next.maxGapSec = clampNum(patch.maxGapSec, current.maxGapSec, 1, 3600);
  if (patch.claimSec !== undefined) next.claimSec = clampNum(patch.claimSec, current.claimSec, 3, 120);
  if (patch.playerCooldownSec !== undefined) {
    next.playerCooldownSec = clampNum(patch.playerCooldownSec, current.playerCooldownSec, 0, 3600);
  }
  if (patch.chances) {
    const incoming = patch.chances;
    const chances = {
      Common: clampNum(incoming.Common, current.chances.Common, 0, 100),
      Rare: clampNum(incoming.Rare, current.chances.Rare, 0, 100),
      Epic: clampNum(incoming.Epic, current.chances.Epic, 0, 100),
      Legendary: clampNum(incoming.Legendary, current.chances.Legendary, 0, 100)
    };
    const total = Object.values(chances).reduce((sum, value) => sum + value, 0);
    if (Math.abs(total - 100) > 0.05) {
      throw coded(`Drop chances must total 100% (got ${total.toFixed(2)}%).`, 'INVALID');
    }
    next.chances = chances;
  }
  if (next.maxGapSec < next.minGapSec) next.maxGapSec = next.minGapSec;

  setSetting('drops_settings', JSON.stringify(next));
  live.pushEvent('moderation', { message: 'Updated Character Drops settings.' });
  kickScheduler();
  return getSettings();
}

function randomGapMs(settings) {
  const low = Math.min(settings.minGapSec, settings.maxGapSec) * 1000;
  const high = Math.max(settings.minGapSec, settings.maxGapSec) * 1000;
  return Math.floor(Math.random() * (high - low + 1)) + low;
}

function rollRarity(chances) {
  const entries = [
    ['Common', chances.Common],
    ['Rare', chances.Rare],
    ['Epic', chances.Epic],
    ['Legendary', chances.Legendary]
  ];
  const total = entries.reduce((sum, [, weight]) => sum + (Number(weight) || 0), 0) || 100;
  let roll = Math.random() * total;
  for (const [name, weight] of entries) {
    roll -= Number(weight) || 0;
    if (roll <= 0) return name;
  }
  return 'Common';
}

// Full-body art is the whole point of the page, so only characters with an
// image qualify. If the rolled rarity has no pictured character we fall back to
// any pictured one and display that character's real rarity.
function pickCharacter(rarity) {
  const pictured = db.prepare(
    "SELECT id FROM characters WHERE rarity = ? AND COALESCE(image_large, '') <> '' ORDER BY RANDOM() LIMIT 1"
  ).get(rarity);
  if (pictured) return Number(pictured.id);
  const any = db.prepare(
    "SELECT id FROM characters WHERE COALESCE(image_large, '') <> '' ORDER BY RANDOM() LIMIT 1"
  ).get();
  return any ? Number(any.id) : null;
}

const DROP_SELECT = `
  SELECT d.id, d.character_id, d.rarity, d.status, d.picked_by, d.picked_at,
         d.created_at, d.expires_at,
         c.name_full, c.image_large,
         COALESCE(a.title_english, a.title_romaji, a.title_native) AS anime_title,
         u.username, u.display_name
  FROM character_drops d
  JOIN characters c ON c.id = d.character_id
  LEFT JOIN anime a ON a.id = c.primary_anime_id
  LEFT JOIN users u ON u.id = d.picked_by`;

function shape(row, viewerId) {
  return {
    id: Number(row.id),
    characterId: Number(row.character_id),
    name: row.name_full,
    image: row.image_large || '',
    anime: row.anime_title || '',
    rarity: row.rarity,
    status: row.status,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    pickedAt: row.picked_at ? Number(row.picked_at) : null,
    pickedBy: row.picked_by
      ? { id: Number(row.picked_by) || row.picked_by, username: row.username, displayName: row.display_name || row.username }
      : null,
    // ids are TEXT in some tables: compare as strings, never with Number().
    mine: Boolean(viewerId !== undefined && viewerId !== null && row.picked_by != null && String(row.picked_by) === String(viewerId))
  };
}

function getDrop(dropId, viewerId) {
  const row = db.prepare(`${DROP_SELECT} WHERE d.id = ?`).get(Number(dropId));
  return row ? shape(row, viewerId) : null;
}

// One-week retention: old claimed/expired drops are pruned so the table (and
// the moderation history) never grow without bound while drops run 24/7.
function purgeOld() {
  const stamp = now();
  if (stamp - lastPurgeAt < PURGE_INTERVAL_MS) return 0;
  lastPurgeAt = stamp;
  const info = db.prepare(
    "DELETE FROM character_drops WHERE status <> 'active' AND created_at < ?"
  ).run(stamp - HISTORY_WINDOW_MS);
  return info.changes || 0;
}

function sweepExpired() {
  const info = db.prepare(
    "UPDATE character_drops SET status = 'expired' WHERE status = 'active' AND expires_at <= ?"
  ).run(now());
  purgeOld();
  return info.changes || 0;
}

function spawnDrop(options = {}) {
  const settings = getSettings();
  const stamp = now();

  let characterId = Number(options.characterId) || 0;
  let character = null;

  if (characterId) {
    character = game.getCharacter(characterId);
    if (!character) throw coded('Character not found.', 'NOT_FOUND');
  } else {
    characterId = pickCharacter(rollRarity(settings.chances));
    if (!characterId) throw coded('No pictured characters available in the catalogue.', 'NOT_FOUND');
    character = game.getCharacter(characterId);
    if (!character) throw coded('Character not found.', 'NOT_FOUND');
  }

  const rarity = character.rarity || 'Common';
  const windowMs = Math.max(3, settings.claimSec) * 1000;
  const info = db.prepare(`
    INSERT INTO character_drops (character_id, rarity, status, created_at, expires_at)
    VALUES (?, ?, 'active', ?, ?)
  `).run(characterId, rarity, stamp, stamp + windowMs);

  nextSpawnAt = stamp + randomGapMs(settings);
  const drop = getDrop(Number(info.lastInsertRowid));
  live.broadcast('drops', { type: 'new', drop });
  return drop;
}

function claim(userId, dropId) {
  const settings = getSettings();
  const stamp = now();
  const id = Number(dropId);

  const last = lastClaimAt.get(String(userId)) || 0;
  if (settings.playerCooldownSec > 0 && stamp - last < settings.playerCooldownSec * 1000) {
    const remaining = settings.playerCooldownSec * 1000 - (stamp - last);
    const error = coded(`Claim cooldown: wait ${Math.ceil(remaining / 1000)}s before the next claim.`, 'COOLDOWN');
    error.remaining = remaining;
    throw error;
  }

  const row = db.prepare(`${DROP_SELECT} WHERE d.id = ?`).get(id);
  if (!row) throw coded('That drop does not exist.', 'NOT_FOUND');
  if (row.status === 'claimed') {
    throw coded(`Already claimed by @${row.username || 'another player'}.`, 'ALREADY_CLAIMED');
  }
  if (row.status === 'expired' || Number(row.expires_at) <= stamp) {
    sweepExpired();
    throw coded('Too slow - that drop already expired.', 'EXPIRED');
  }

  // Atomic first-claim: only one UPDATE can flip active -> claimed.
  const won = db.prepare(`
    UPDATE character_drops SET status = 'claimed', picked_by = ?, picked_at = ?
    WHERE id = ? AND status = 'active' AND expires_at > ?
  `).run(userId, stamp, id, stamp);
  if (!won.changes) {
    const fresh = db.prepare(`${DROP_SELECT} WHERE d.id = ?`).get(id);
    if (fresh && fresh.status === 'claimed') throw coded('Already claimed by another player.', 'ALREADY_CLAIMED');
    throw coded('Too slow - that drop already expired.', 'EXPIRED');
  }

  const granted = game.addCharacterToRoster(userId, row.character_id, 'drop');
  if (!granted.ok) {
    // Nobody should lose a drop because one roster is full: hand it back.
    db.prepare(`
      UPDATE character_drops SET status = 'active', picked_by = NULL, picked_at = NULL WHERE id = ?
    `).run(id);
    if (/full/i.test(granted.error || '')) throw coded(granted.error, 'ROSTER_FULL');
    throw coded(granted.error || 'Could not store that character.', 'INVALID');
  }

  lastClaimAt.set(String(userId), stamp);
  const drop = getDrop(id, userId);
  live.broadcast('drops', { type: 'claim', drop });
  live.pushEvent('moderation', {
    userId,
    message: `Claimed character drop #${id}: ${drop.name} [${drop.rarity}].`
  });
  return { drop, rosterId: granted.rosterId, rarity: granted.rarity };
}

function getState(viewerId, options = {}) {
  sweepExpired();
  const settings = getSettings();
  const cutoff = now() - HISTORY_WINDOW_MS;
  const before = Number(options.before) || 0;
  const limit = Math.max(1, Math.min(120, Number(options.limit) || HISTORY_LIMIT));
  const params = [cutoff];
  let where = "(d.created_at >= ? OR d.status = 'active')";
  if (before > 0) {
    where += ' AND d.id < ?';
    params.push(before);
  }
  const rows = db.prepare(`
    ${DROP_SELECT}
    WHERE ${where}
    ORDER BY d.id DESC LIMIT ?
  `).all(...params, limit + 1);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    serverTime: now(),
    nextSpawnAt,
    hasMore,
    settings: {
      enabled: settings.enabled,
      claimSec: settings.claimSec,
      minGapSec: settings.minGapSec,
      maxGapSec: settings.maxGapSec,
      chances: settings.chances
    },
    drops: page.reverse().map((row) => shape(row, viewerId))
  };
}

function adminState() {
  sweepExpired();
  const stats = db.prepare(`
    SELECT COUNT(*) AS total,
           SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active,
           SUM(CASE WHEN status = 'claimed' THEN 1 ELSE 0 END) AS claimed,
           SUM(CASE WHEN status = 'expired' THEN 1 ELSE 0 END) AS expired
    FROM character_drops
  `).get();
  const topClaimers = db.prepare(`
    SELECT u.username, u.display_name, COUNT(*) AS picks
    FROM character_drops d JOIN users u ON u.id = d.picked_by
    WHERE d.picked_by IS NOT NULL
    GROUP BY d.picked_by ORDER BY picks DESC LIMIT 5
  `).all();
  const rows = db.prepare(`
    ${DROP_SELECT}
    WHERE d.created_at >= ? OR d.status = 'active'
    ORDER BY d.id DESC LIMIT ?
  `).all(now() - HISTORY_WINDOW_MS, ADMIN_HISTORY_LIMIT);
  const settings = getSettings();

  return {
    serverTime: now(),
    nextSpawnAt,
    running: Boolean(ticker) && settings.enabled,
    paused: !settings.enabled,
    settings,
    stats: {
      total: Number(stats.total || 0),
      active: Number(stats.active || 0),
      claimed: Number(stats.claimed || 0),
      expired: Number(stats.expired || 0)
    },
    topClaimers: topClaimers.map((row) => ({
      username: row.username,
      displayName: row.display_name || row.username,
      picks: Number(row.picks)
    })),
    history: rows.map((row) => shape(row))
  };
}

// --- scheduler -------------------------------------------------------------

function kickScheduler() {
  nextSpawnAt = now() + randomGapMs(getSettings());
}

function tick() {
  try {
    sweepExpired();
    const settings = getSettings();
    const stamp = now();
    if (!settings.enabled) {
      // Paused by moderation: keep the clock moving so resume starts fresh.
      nextSpawnAt = stamp + randomGapMs(settings);
      return;
    }
    if (stamp < nextSpawnAt) return;
    // Drops keep falling even when nobody is online; they simply expire.
    spawnDrop({});
  } catch (error) {
    console.error('drops tick failed:', error.message || error);
    nextSpawnAt = now() + 5000;
  }
}

function start() {
  if (ticker) return;
  kickScheduler();
  ticker = setInterval(tick, 1000);
  ticker.unref?.();
}

function stop() {
  if (!ticker) return;
  clearInterval(ticker);
  ticker = null;
}

// Wipe the whole drop log (live, claimed and expired). Every connected client
// picks this up on its next /drops/state poll, so the feed empties immediately.
function clearHistory() {
  const info = db.prepare('DELETE FROM character_drops').run();
  lastClaimAt.clear();
  return { ...adminState(), cleared: info.changes || 0 };
}

module.exports = {
  start,
  stop,
  getSettings,
  updateSettings,
  getState,
  adminState,
  spawnDrop,
  claim,
  sweepExpired,
  kickScheduler,
  clearHistory
};
