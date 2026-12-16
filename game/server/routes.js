'use strict';

const crypto = require('crypto');
const express = require('express');
const {
  db,
  tx,
  now,
  utcDay,
  ensureDaily,
  addActivity,
  notify,
  getUser,
  getUserByUsername,
  getSetting,
  ftsQuery
} = require('./db');
const auth = require('./auth');
const game = require('./game');
const summon = require('./summon');
const earn = require('./earn');
const guess = require('./guess');
const { importMedia, fetchPage, getImportState, searchMedia, rebuildFts } = require('./anilist');
const announcements = require('./announcements');
const chat = require('./chat');
const moderation = require('./moderation');
const live = require('./live');
const drops = require('./drops');
const config = require('./config');

const router = express.Router();
const authBuckets = new Map();
const importBuckets = new Map();
const guessBuckets = new Map();
const chatBuckets = new Map();
const commandBuckets = new Map();
const searchBuckets = new Map();

function rateLimit(bucket, key, max, windowMs) {
  const stamp = now();
  const current = bucket.get(key);
  if (!current || current.resetAt <= stamp) {
    bucket.set(key, { count: 1, resetAt: stamp + windowMs });
    return true;
  }
  current.count += 1;
  return current.count <= max;
}

function errorStatus(error) {
  if (!error.code && error.name === 'Error') return 400;
  const map = {
    INVALID: 400,
    NOT_FOUND: 404,
    INSUFFICIENT_FUNDS: 400,
    ROSTER_FULL: 409,
    COOLDOWN: 429,
    ALREADY_CLAIMED: 409,
    NOT_SUNDAY: 400,
    EXPIRED: 410,
    FULL: 409,
    FORBIDDEN: 403,
    MUTED: 403,
    APP_REQUIRED: 403
  };
  return map[error.code] || 500;
}

function fail(res, error) {
  if (res.headersSent) return;
  const status = errorStatus(error);
  if (status >= 500) console.error(error);
  res.status(status).json({
    error: error.message || 'Internal server error.',
    code: error.code || (status >= 500 ? 'ERROR' : 'INVALID'),
    remaining: error.remaining || undefined
  });
}

function route(fn) {
  return (req, res, next) => {
    try {
      const value = fn(req, res, next);
      if (value && typeof value.then === 'function') {
        value.catch((error) => fail(res, error));
      }
    } catch (error) {
      fail(res, error);
    }
  };
}

function currentUser(req) {
  return req.user;
}

function isMuted(user) {
  return user?.muted_until === -1 || Number(user?.muted_until || 0) > now();
}

function assertNotMuted(req) {
  if (!isMuted(req.user)) return;
  const until = req.user.muted_until === -1 ? 'permanently' : `until ${new Date(req.user.muted_until).toLocaleString()}`;
  const error = new Error(`You are muted from chat ${until}.`);
  error.code = 'MUTED';
  throw error;
}

// Soft-reload signal for both native shells and browsers: the client polls this
// and shows an "UPDATE READY" chip when the build stamp changes.
const BUILD_STAMP = process.env.OSHI_BUILD || 'oshi-oshi-shell-v101';
router.get('/version', (req, res) => {
  res.json({
    build: BUILD_STAMP,
    shellMinPc: getSetting('shell_min_pc', '1.0.0'),
    shellMinAndroid: getSetting('shell_min_android', '1.0.0'),
    shellCritical: getSetting('shell_critical', '0') === '1',
    shellNotes: getSetting('shell_notes', ''),
    serverTime: now()
  });
});

router.get('/health', (req, res) => {
  res.json({
    ok: true,
    serverTime: now(),
    database: db.prepare('SELECT COUNT(*) AS count FROM characters').get().count,
    uptime: Math.floor(process.uptime())
  });
});

router.get('/public/spotlight', (req, res) => {
  const characters = db.prepare(`
    SELECT c.id, c.name_full, c.image_large, c.rarity, c.favourites,
           COALESCE(a.title_english, a.title_romaji, a.title_native) AS anime_title
    FROM characters c LEFT JOIN anime a ON a.id = c.primary_anime_id
    WHERE c.image_large IS NOT NULL
    ORDER BY c.favourites DESC, c.id ASC LIMIT 6
  `).all();
  const stats = {
    anime: db.prepare('SELECT COUNT(*) AS count FROM anime').get().count,
    characters: db.prepare('SELECT COUNT(*) AS count FROM characters').get().count,
    users: db.prepare('SELECT COUNT(*) AS count FROM users').get().count
  };
  res.json({ characters, stats, serverTime: now() });
});

router.post('/auth/register', route((req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (getSetting('registrations_open', '1') === '0') {
    return res.status(503).json({ error: 'New registrations are currently closed.', code: 'REG_CLOSED' });
  }
  if (!rateLimit(authBuckets, `register:${ip}`, 8, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many registration attempts. Try again later.' });
  }
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const validation = auth.validateCredentials(username, password);
  if (validation) return res.status(400).json({ error: validation });
  if (getUserByUsername(username)) {
    return res.status(409).json({ error: 'That username is already registered.' });
  }
  const displayName = String(req.body?.displayName || username).trim().slice(0, 30) || username;
  const passwordInfo = auth.hashPassword(password);
  const id = crypto.randomUUID();
  const stamp = now();
  db.prepare(`
    INSERT INTO users (id, username, display_name, password_hash, password_salt, yen, en, ken, roster_slots, created_at, last_seen)
    VALUES (?, ?, ?, ?, ?, 2000, 0, 1, 30, ?, ?)
  `).run(id, username, displayName, passwordInfo.hash, passwordInfo.salt, stamp, stamp);
  ensureDaily(id);
  addActivity(id, 'account', 'Account initialized. Welcome to Oshi Oshi.');
  const session = auth.createSession(id);
  const user = getUser(id);
  res.status(201).json({ token: session.token, expiresAt: session.expiresAt, user: auth.publicUser(user) });
}));

router.post('/auth/login', route((req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (!rateLimit(authBuckets, `login:${ip}`, 20, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
  }
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const user = getUserByUsername(username);
  if (!user || !auth.verifyPassword(password, user.password_salt, user.password_hash)) {
    return res.status(401).json({ error: 'Invalid username or password.' });
  }
  ensureDaily(user.id);
  db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(now(), user.id);
  const session = auth.createSession(user.id);
  live.pushEvent('login', {
    userId: user.id,
    username: user.username,
    displayName: user.display_name || user.username,
    ip,
    message: `Signed in as @${user.username}`
  });
  res.json({ token: session.token, expiresAt: session.expiresAt, user: auth.publicUser(user) });
}));

// ===== Moderation console =====
// Lives before requireAuth on purpose: the console is its own page with its own
// credential (MODERATION_KEY -> short-lived token), never a player session.
function moderationGuard(req, res, next) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Moderation-Token, X-Moderation-Key');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);

  // Legacy direct-key clients (older tooling) still work.
  const legacy = String(req.get('x-moderation-key') || '');
  if (legacy) {
    if (moderation.verifyPassword(legacy)) return next();
    return res.status(403).json({ error: 'Invalid moderation key.' });
  }

  // Native shells and the console reach this over EventSource / download links,
  // which cannot set headers — accept the token from the query string too.
  const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const token = String(req.get('x-moderation-token') || '').trim() || queryToken;
  if (!token) {
    return res.status(401).json({ error: 'Moderation session required.', code: 'MOD_AUTH' });
  }
  if (!moderation.verifyModToken(token)) {
    return res.status(401).json({ error: 'Moderation session expired. Sign in again.', code: 'MOD_AUTH' });
  }
  next();
}

const moderationLoginBuckets = new Map();

router.post('/moderation/login', route((req, res) => {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  if (!rateLimit(moderationLoginBuckets, ip, 8, 10 * 60 * 1000)) {
    return res.status(429).json({ error: 'Too many attempts. Try again shortly.' });
  }
  const supplied = String(req.body?.password || '');
  if (!moderation.isConfigured()) {
    return res.status(503).json({ error: 'Moderation console is not configured. Set MODERATION_KEY in the server environment.', code: 'MOD_UNAVAILABLE' });
  }
  if (!moderation.verifyPassword(supplied)) {
    live.pushEvent('moderation', { message: `Rejected moderation login attempt from ${ip}.` });
    return res.status(403).json({ error: 'Incorrect moderation password.' });
  }
  const session = moderation.createModSession(ip);
  live.pushEvent('moderation', { message: `Moderation console opened from ${ip}.` });
  res.json({ token: session.token, expiresAt: session.expiresAt });
}));

router.post('/moderation/logout', route((req, res) => {
  moderation.deleteModSession(String(req.body?.token || ''));
  res.json({ ok: true });
}));

router.get('/moderation/session', (req, res) => {
  // Native shells and the console reach this over EventSource / download links,
  // which cannot set headers — accept the token from the query string too.
  const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const token = String(req.get('x-moderation-token') || '').trim() || queryToken;
  res.json({ valid: moderation.verifyModToken(token) });
});

router.use('/moderation', moderationGuard);

router.get('/moderation/overview', (req, res) => res.json(moderation.getOverview()));

router.get('/moderation/stream', route((req, res) => live.subscribe(res)));
router.get('/moderation/events', (req, res) => res.json({ events: live.getEvents(Number(req.query.limit) || 150) }));
router.get('/moderation/logs', (req, res) => res.json({ logs: live.getLogs(Number(req.query.limit) || 100) }));

// --- players ---
router.get('/moderation/players', (req, res) => {
  res.json(moderation.listPlayers({
    q: req.query.q,
    sort: req.query.sort,
    page: req.query.page,
    limit: req.query.limit
  }));
});

router.get('/moderation/players/:id', (req, res) => {
  res.json(moderation.getPlayerDossier(req.params.id));
});

router.patch('/moderation/players/:id', route((req, res) => {
  res.json(moderation.updatePlayer(req.params.id, req.body || {}));
}));

router.post('/moderation/players/:id/kick', route((req, res) => {
  res.json(moderation.kickPlayer(req.params.id));
}));

router.delete('/moderation/players/:id', route((req, res) => {
  res.json(moderation.deletePlayer(req.params.id));
}));

router.post('/moderation/players/:id/notify', route((req, res) => {
  res.json(moderation.notifyPlayer(req.params.id, req.body?.message, req.body?.kind));
}));

router.post('/moderation/players/:id/cooldowns', route((req, res) => {
  res.json(moderation.resetCooldowns(req.params.id, req.body?.scope));
}));

router.post('/moderation/players/:id/roster', route((req, res) => {
  res.json(moderation.giveCharacter(req.params.id, req.body || {}));
}));

router.patch('/moderation/players/:id/roster/:rosterId', route((req, res) => {
  res.json(moderation.editRosterRow(req.params.id, Number(req.params.rosterId), req.body || {}));
}));

router.delete('/moderation/players/:id/roster/:rosterId', route((req, res) => {
  res.json(moderation.removeRosterRow(req.params.id, Number(req.params.rosterId)));
}));

router.post('/moderation/players/:id/pity/reset', route((req, res) => {
  res.json(moderation.resetPity(req.params.id, req.body?.bannerId ? Number(req.body.bannerId) : null));
}));

// --- announcements ---
router.get('/moderation/announcements', (req, res) => {
  const rows = db.prepare('SELECT * FROM announcements ORDER BY pinned DESC, created_at DESC LIMIT 200').all();
  const readCounts = db.prepare(`
    SELECT announcement_id, COUNT(*) AS count FROM announcement_reads GROUP BY announcement_id
  `).all();
  const readMap = new Map(readCounts.map((row) => [row.announcement_id, row.count]));
  const totalPlayers = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  res.json({
    announcements: rows.map((row) => ({ ...announcements.get(row.id), reads: readMap.get(row.id) || 0 })),
    kinds: announcements.KINDS,
    totalPlayers
  });
});

router.post('/moderation/announcements', route((req, res) => {
  const created = announcements.create(req.body || {});
  live.pushEvent('announcement', { message: `Published announcement "${created.title}".` });
  res.status(201).json({ announcement: created });
}));

router.patch('/moderation/announcements/:id', route((req, res) => {
  const updated = announcements.update(req.params.id, req.body || {});
  live.pushEvent('announcement', { message: `Edited announcement "${updated.title}".` });
  res.json({ announcement: updated });
}));

router.delete('/moderation/announcements/:id', (req, res) => {
  const removed = announcements.remove(req.params.id);
  live.pushEvent('announcement', { message: `Deleted announcement #${req.params.id}.` });
  res.json(removed);
});

// --- chat moderation ---
router.get('/moderation/chat', (req, res) => {
  res.json(moderation.listChatAdmin(Number(req.query.limit) || 100));
});

router.post('/moderation/chat/broadcast', route((req, res) => {
  res.json(moderation.broadcastChat(req.body?.body));
}));

router.delete('/moderation/chat/:id', (req, res) => {
  res.json(moderation.deleteChatAdmin(Number(req.params.id), req.body?.hard === true || req.query.hard === '1'));
});

// --- database catalogue ---
router.get('/moderation/media', (req, res) => {
  res.json(moderation.listMedia({
    q: req.query.q, type: req.query.type, source: req.query.source,
    recent: req.query.recent === '1',
    page: req.query.page, limit: req.query.limit
  }));
});

// Removal runs in the background: answer straight away and let the console poll
// progress instead of holding the request (and the whole event loop) open.
router.get('/moderation/media/removals', (req, res) => {
  res.json({ removals: moderation.listMediaRemovals() });
});

router.delete('/moderation/media/:id', route((req, res) => {
  const result = moderation.removeMedia(Number(req.params.id), { deleteOrphans: req.query.orphans !== '0' });
  res.status(202).json(result);
}));

router.get('/moderation/characters', (req, res) => {
  res.json(moderation.listCharacters({
    q: req.query.q, rarity: req.query.rarity, page: req.query.page, limit: req.query.limit
  }));
});

router.patch('/moderation/characters/:id', route((req, res) => {
  res.json(moderation.updateCharacter(Number(req.params.id), req.body || {}));
}));

router.delete('/moderation/characters/:id', route((req, res) => {
  res.json(moderation.deleteCharacter(Number(req.params.id)));
}));

router.post('/moderation/catalog/rebuild', route((req, res) => {
  rebuildFts();
  game.refreshPools();
  live.pushEvent('moderation', { message: 'Rebuilt search index and summon pools.' });
  res.json({ ok: true });
}));

// --- import without the player rate limit ---
router.post('/moderation/import', route(async (req, res) => {
  const mediaId = Number(req.body?.mediaId);
  if (!Number.isInteger(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'A positive AniList Media ID is required.' });
  }
  try {
    const result = await importMedia(mediaId);
    live.pushEvent('import', { message: `Moderator imported ${result.title} (${result.characters} characters).` });
    res.json(result);
  } catch (error) {
    error.code = error.code || 'ANILIST_ERROR';
    throw error;
  }
}));

// --- economy, banners, auctions, market, lobbies ---
router.get('/moderation/economy', (req, res) => res.json(moderation.getEconomyOverview()));

router.get('/moderation/monitor', (req, res) => res.json(moderation.getMonitorData()));

router.get('/moderation/banners/queue', (req, res) => {
  res.json({ queue: moderation.listBannerQueue() });
});

router.post('/moderation/banners/queue', route((req, res) => {
  res.status(201).json(moderation.queueBanner(req.body || {}));
}));

router.delete('/moderation/banners/queue/:id', route((req, res) => {
  res.json(moderation.cancelQueuedBanner(Number(req.params.id)));
}));

router.post('/moderation/banners/queue/:id/promote', route((req, res) => {
  res.json(moderation.promoteQueuedBannerNow(Number(req.params.id)));
}));

router.post('/moderation/banners/rotate', route((req, res) => {
  res.json({ banners: moderation.rotateBanners() });
}));

router.post('/moderation/banners', route((req, res) => {
  const result = moderation.createCustomBanner(req.body || {});
  res.json({ bannerId: result.id, slot: result.slot });
}));

router.post('/moderation/auctions', route((req, res) => {
  res.json({ auctionId: moderation.spawnAuction(req.body || {}) });
}));

router.post('/moderation/auctions/:id/settle', route((req, res) => {
  res.json(moderation.settleAuctionNow(Number(req.params.id)));
}));

router.post('/moderation/auctions/:id/cancel', route((req, res) => {
  res.json(moderation.cancelAuctionNow(Number(req.params.id)));
}));

router.delete('/moderation/market/listings/:id', route((req, res) => {
  res.json(moderation.cancelMarketListingAdmin(Number(req.params.id)));
}));

router.delete('/moderation/lobbies/:code', route((req, res) => {
  res.json(moderation.closeLobbyAdmin(String(req.params.code).toUpperCase()));
}));

// --- database manager ---
router.get('/moderation/db', (req, res) => res.json(moderation.getDbInfo()));

router.post('/moderation/db/checkpoint', route((req, res) => {
  res.json(moderation.checkpointAndVacuum());
}));

router.post('/moderation/db/backup', route((req, res) => {
  const result = moderation.createBackupFile(true);
  res.json(result);
}));

router.get('/moderation/db/download', route((req, res) => {
  const result = moderation.createBackupFile(false);
  res.download(result.path, `oshi-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.db`);
}));

router.post('/moderation/db/restore', route((req, res) => {
  res.json(moderation.restoreDatabase(req.body));
}));

router.post('/moderation/db/wipe', route((req, res) => {
  res.json(moderation.wipeDatabase(String(req.body?.scope || '')));
}));

// --- live character drops (Karuta-style) ---
router.get('/moderation/drops', (req, res) => res.json(drops.adminState()));

router.patch('/moderation/drops/settings', route((req, res) => {
  res.json(drops.updateSettings(req.body || {}));
}));

router.post('/moderation/drops', route((req, res) => {
  res.json(drops.spawnDrop({ characterId: Number(req.body?.characterId) || 0 }));
}));

router.delete('/moderation/drops/history', route((req, res) => {
  res.json(drops.clearHistory());
}));

// --- global game settings (every tunable in the game) ---
router.get('/moderation/game-config', (req, res) => res.json(config.adminPayload()));

router.patch('/moderation/game-config', route((req, res) => {
  config.update(req.body?.settings || req.body || {});
  res.json(config.adminPayload());
}));

router.post('/moderation/game-config/reset', route((req, res) => {
  config.reset();
  res.json(config.adminPayload());
}));

// --- server settings ---
router.get('/moderation/settings', (req, res) => res.json(moderation.getSettings()));

router.patch('/moderation/settings', route((req, res) => {
  res.json(moderation.updateSettings(req.body || {}));
}));

router.use(auth.requireAuth);

// --- live character drops: state poll + first-claim ---
router.get('/drops/state', (req, res) => {
  res.json(drops.getState(req.user.id, {
    before: req.query.before,
    limit: req.query.limit
  }));
});

router.post('/drops/claim', route((req, res) => {
  if (!rateLimit(commandBuckets, `drop:${req.user.id}`, 40, 60 * 1000)) {
    return res.status(429).json({ error: 'Slow down - drop claims are limited to 40 per minute.', code: 'COOLDOWN' });
  }
  res.json(drops.claim(req.user.id, Number(req.body?.dropId)));
}));

router.post('/auth/logout', (req, res) => {
  auth.deleteSession(req.authToken);
  const leaving = currentUser(req);
  if (leaving) {
    live.pushEvent('login', {
      userId: leaving.id,
      username: leaving.username,
      displayName: leaving.display_name || leaving.username,
      message: `@${leaving.username} signed out`
    });
  }
  res.json({ ok: true });
});

router.get('/auth/me', (req, res) => {
  res.json({ user: auth.publicUser(currentUser(req)) });
});

// Presence heartbeat. Players who are idle (or looking at one page) make no
// other requests, so without this they silently dropped out of the online list.
// `?bye=1` is the last thing a shell does while closing, which clears the dot
// immediately instead of waiting out the TTL.
router.get('/ping', route((req, res) => {
  if (req.query.bye === '1') {
    const leaving = currentUser(req);
    if (leaving) live.dropPresence(leaving.id);
    res.json({ ok: true, bye: true, serverTime: now() });
    return;
  }
  live.recordPresence(req, currentUser(req));
  res.json({ ok: true, serverTime: now(), upkeepReceipt: game.peekUpkeepReceipt(req.user.id) });
}));

router.get('/bootstrap', (req, res) => {
  const data = game.getBootstrap(req.user.id);
  res.json({
    ...data,
    tiers: summon.tierState(req.user.id),
    calls: earn.CALLS,
    idleOptions: earn.IDLE,
    caps: config.caps(),
    rarity: game.RARITY,
    announcementsUnread: announcements.unreadCount(req.user.id),
    chatUnread: chat.unreadCount(req.user.id),
    upkeepReceipt: game.peekUpkeepReceipt(req.user.id)
  });
});

router.get('/upkeep/receipt', (req, res) => {
  res.json({ receipt: game.peekUpkeepReceipt(req.user.id), serverTime: now() });
});

router.post('/upkeep/receipt/ack', (req, res) => {
  res.json({ ...game.ackUpkeepReceipt(req.user.id), serverTime: now() });
});

router.get('/dashboard', (req, res) => {
  res.json(game.getDashboard(req.user.id));
});

router.get('/characters/search', (req, res) => {
  const q = String(req.query.q || '').trim();
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(48, Math.max(1, Number(req.query.limit) || 24));
  const offset = (page - 1) * limit;
  const rarity = String(req.query.rarity || '').trim();
  const rarityFilter = ['Common', 'Rare', 'Epic', 'Legendary'].includes(rarity) ? rarity : null;
  const match = ftsQuery(q);
  let rows = [];
  let total = 0;

  if (match) {
    // The unary `+` on c.rarity stops SQLite from driving this join from the
    // rarity index (which re-scans FTS per row and blocks the event loop for
    // seconds on single-letter prefix searches). FTS must drive the join.
    const whereExtra = rarityFilter ? ' AND +c.rarity = ?' : '';
    const params = [match];
    if (rarityFilter) params.push(rarityFilter);
    total = db.prepare(`
      SELECT COUNT(*) AS count FROM character_fts f JOIN characters c ON c.id = f.rowid
      WHERE character_fts MATCH ?${whereExtra}
    `).get(...params).count;
    if (total) {
      rows = db.prepare(`
        SELECT c.*, a.title_english, a.title_romaji, a.title_native, a.cover_large, a.cover_medium,
               a.popularity AS anime_popularity, a.average_score AS anime_score
        FROM character_fts f
        JOIN characters c ON c.id = f.rowid
        LEFT JOIN anime a ON a.id = c.primary_anime_id
        WHERE character_fts MATCH ?${whereExtra}
        ORDER BY rank LIMIT ? OFFSET ?
      `).all(...params, limit, offset);
    }
  }

  // The FTS index can lag behind edits/imports (or be partially rebuilt after a
  // crash). Never tell a player "no results" while the real tables have a
  // match: fall back to a direct, term-by-term LIKE scan across names + anime
  // titles whenever FTS comes up empty for a real query.
  const fallback = Boolean(q) && (!match || total === 0);
  if (fallback) {
    const terms = q.split(/\s+/).map((term) => term.trim()).filter(Boolean).slice(0, 6);
    const likeEscape = (value) => value.replace(/[\\%_]/g, '\\$&');
    const likeParams = [];
    const termSql = terms.map((term) => {
      const like = `%${likeEscape(term)}%`;
      likeParams.push(like, like, like, like, like);
      return `(c.name_full LIKE ? ESCAPE '\\' OR c.name_native LIKE ? ESCAPE '\\'
        OR EXISTS (
          SELECT 1 FROM appearances ap JOIN anime aa ON aa.id = ap.anime_id
          WHERE ap.character_id = c.id
            AND (aa.title_english LIKE ? ESCAPE '\\' OR aa.title_romaji LIKE ? ESCAPE '\\' OR aa.title_native LIKE ? ESCAPE '\\')
        ))`;
    });
    const likeWhere = termSql.length ? `WHERE ${termSql.join(' AND ')}` : '';
    const raritySql = rarityFilter ? `${likeWhere ? 'AND' : 'WHERE'} c.rarity = ?` : '';
    const params = [...likeParams, ...(rarityFilter ? [rarityFilter] : [])];
    total = db.prepare(`SELECT COUNT(*) AS count FROM characters c ${likeWhere} ${raritySql}`).get(...params).count;
    rows = db.prepare(`
      SELECT c.*, a.title_english, a.title_romaji, a.title_native, a.cover_large, a.cover_medium,
             a.popularity AS anime_popularity, a.average_score AS anime_score
      FROM characters c LEFT JOIN anime a ON a.id = c.primary_anime_id
      ${likeWhere} ${raritySql}
      ORDER BY c.favourites DESC, c.id ASC LIMIT ? OFFSET ?
    `).all(...params, limit, offset);
  }

  if (!match && !fallback) {
    const filter = rarityFilter ? 'WHERE c.rarity = ?' : '';
    const params = rarityFilter ? [rarityFilter] : [];
    total = db.prepare(`SELECT COUNT(*) AS count FROM characters c ${filter}`).get(...params).count;
    rows = db.prepare(`
      SELECT c.*, a.title_english, a.title_romaji, a.title_native, a.cover_large, a.cover_medium,
             a.popularity AS anime_popularity, a.average_score AS anime_score
      FROM characters c LEFT JOIN anime a ON a.id = c.primary_anime_id
      ${filter}
      ORDER BY c.favourites DESC, c.id ASC LIMIT ? OFFSET ?
    `).all(...params, limit, offset);
  }

  const owned = new Map(db.prepare(
    'SELECT character_id, COUNT(*) AS count FROM roster WHERE user_id = ? GROUP BY character_id'
  ).all(req.user.id).map((row) => [row.character_id, row.count]));

  const wished = new Set(db.prepare(
    'SELECT character_id FROM wishlist WHERE user_id = ?'
  ).all(req.user.id).map((row) => row.character_id));

  res.json({
    q,
    page,
    limit,
    total,
    pages: Math.ceil(total / limit),
    characters: rows.map((row) => ({
      ...game.characterPublic(row),
      owned: owned.get(row.id) || 0,
      wishlisted: wished.has(row.id)
    }))
  });
});

router.get('/characters/:id', (req, res) => {
  const id = Number(req.params.id);
  const row = game.getCharacter(id);
  if (!row) return res.status(404).json({ error: 'Character not found.' });
  const appearances = db.prepare(`
    SELECT ap.role, a.id AS anime_id,
           COALESCE(a.title_english, a.title_romaji, a.title_native) AS title,
           a.cover_large, a.popularity
    FROM appearances ap JOIN anime a ON a.id = ap.anime_id
    WHERE ap.character_id = ?
    ORDER BY CASE ap.role WHEN 'MAIN' THEN 0 WHEN 'SUPPORTING' THEN 1 ELSE 2 END,
             a.popularity DESC LIMIT 30
  `).all(id);
  const owned = db.prepare('SELECT * FROM roster WHERE user_id = ? AND character_id = ? AND status = ?').all(req.user.id, id, 'active');
  res.json({
    ...game.characterPublic(row),
    appearances,
    owned: owned.length,
    wishlisted: game.isWishlisted(req.user.id, id),
    roster: owned.map((instance) => game.rosterPublic(instance))
  });
});

router.post('/anilist/import', route(async (req, res) => {
  const mediaId = Number(req.body?.mediaId);
  if (!Number.isInteger(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'A positive AniList Media ID is required.' });
  }
  if (!rateLimit(importBuckets, req.user.id, 1, 60 * 1000)) {
    return res.status(429).json({ error: 'AniList import is limited to one request per minute.' });
  }
  try {
    const result = await importMedia(mediaId);
    addActivity(req.user.id, 'import', `Imported ${result.title} (${result.characters} characters).`, result);
    notify(req.user.id, `AniList import complete: ${result.title}.`, 'success');
    res.json(result);
  } catch (error) {
    error.code = error.code || 'ANILIST_ERROR';
    throw error;
  }
}));

router.get('/anilist/import/progress', (req, res) => {
  res.json(getImportState());
});

router.get('/anilist/search', route(async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (query.length < 2) {
    return res.status(400).json({ error: 'Type at least 2 characters to search AniList.' });
  }
  if (!rateLimit(importBuckets, `search:${req.user.id}`, 20, 60 * 1000)) {
    return res.status(429).json({ error: 'AniList search is limited to 20 requests per minute.' });
  }
  const results = await searchMedia(query, req.query.page, req.query.type);
  res.json({ query, type: req.query.type || 'ALL', results });
}));

router.get('/anilist/media/:id', route(async (req, res) => {
  const mediaId = Number(req.params.id);
  if (!Number.isInteger(mediaId) || mediaId <= 0) {
    return res.status(400).json({ error: 'A positive AniList Media ID is required.' });
  }
  const media = await fetchPage(mediaId, 1);
  if (!media) return res.status(404).json({ error: 'AniList media not found.' });
  const inArchive = Boolean(db.prepare('SELECT 1 FROM anime WHERE id = ?').get(mediaId));
  res.json({
    id: media.id,
    mediaType: String(media.type || '').toUpperCase() === 'MANGA' ? 'MANGA' : 'ANIME',
    title: media.title?.english || media.title?.romaji || media.title?.native || `Media ${media.id}`,
    titleRomaji: media.title?.romaji || '',
    cover: media.coverImage?.large || media.coverImage?.medium || null,
    format: media.format || '',
    status: media.status || '',
    episodes: media.episodes || null,
    chapters: media.chapters || null,
    volumes: media.volumes || null,
    seasonYear: media.seasonYear || media.startDate?.year || null,
    lastPage: Number(media.characters?.pageInfo?.lastPage) || 1,
    isAdult: Boolean(media.isAdult),
    inArchive
  });
}));

router.get('/anime', (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 80).replace(/[%_]/g, ' ');
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(60, Math.max(10, Number(req.query.limit) || 30));
  const params = [];
  let where = '';
  if (q) {
    where = 'WHERE a.title_english LIKE ? OR a.title_romaji LIKE ? OR a.title_native LIKE ? OR CAST(a.id AS TEXT) = ?';
    const like = `%${q}%`;
    params.push(like, like, like, q);
  }
  const total = db.prepare(`SELECT COUNT(*) AS count FROM anime a ${where}`).get(...params).count;
  const rows = db.prepare(`
    SELECT a.id, a.title_english, a.title_romaji, a.title_native, a.cover_large, a.cover_medium,
           a.status, a.format, a.episodes, a.season_year, a.average_score, a.popularity, a.imported_at,
           (SELECT COUNT(*) FROM appearances ap WHERE ap.anime_id = a.id) AS characters
    FROM anime a ${where}
    ORDER BY a.popularity DESC, a.id ASC
    LIMIT ? OFFSET ?
  `).all(...params, limit, (page - 1) * limit);
  res.json({ q, page, pages: Math.ceil(total / limit), total, anime: rows });
});

router.get('/roster', (req, res) => {
  const includeRunaway = String(req.query.includeRunaway || '') === '1';
  res.json({
    roster: game.getRosterRows(req.user.id, includeRunaway).map(game.rosterPublic),
    summary: game.getRosterStats(req.user.id)
  });
});

router.get('/roster/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM roster WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!row) return res.status(404).json({ error: 'Roster character not found.' });
  res.json(game.rosterPublic(game.applyDecay(row)));
});

router.post('/roster/:id/feed', (req, res) => {
  const result = earn.feedRoster(req.user.id, Number(req.params.id));
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/roster/:id/rest', (req, res) => {
  const result = earn.restRoster(req.user.id, Number(req.params.id));
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/roster/feed-all', (req, res) => {
  const result = earn.feedAll(req.user.id);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/roster/rest-all', (req, res) => {
  const result = earn.restAll(req.user.id);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/roster/:id/levelup', (req, res) => {
  const row = db.prepare('SELECT * FROM roster WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!row) return res.status(404).json({ error: 'Roster character not found.' });
  if (row.level >= 100) return res.status(400).json({ error: 'Character is already level 100.' });
  const cost = 1500 * row.level;
  tx(() => {
    game.spendCurrency(req.user.id, 'yen', cost, 'roster_levelup', { rosterId: row.id });
    db.prepare('UPDATE roster SET level = level + 1 WHERE id = ?').run(row.id);
    addActivity(req.user.id, 'level', `Leveled ${game.getCharacter(row.character_id)?.name_full || 'character'} to ${row.level + 1}.`, { rosterId: row.id });
  });
  res.json({ level: row.level + 1, cost, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/roster/:id/sell', (req, res) => {
  const row = db.prepare('SELECT * FROM roster WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!row || row.status !== 'active') return res.status(404).json({ error: 'Roster character not found.' });
  const activeQuest = db.prepare("SELECT id FROM quests WHERE roster_id = ? AND status = 'active'").get(row.id);
  const activeIdle = db.prepare("SELECT id FROM idle_work WHERE roster_id = ? AND status = 'active'").get(row.id);
  if (activeQuest || activeIdle) return res.status(409).json({ error: 'Recall this character from work first.' });
  const character = game.getCharacter(row.character_id);
  const value = game.sellValue(row);
  tx(() => {
    db.prepare('DELETE FROM roster WHERE id = ?').run(row.id);
    game.addCurrency(req.user.id, 'yen', value, 'roster_sell', { rosterId: row.id, characterId: row.character_id });
    addActivity(req.user.id, 'sell', `Retired ${character?.name_full || 'character'} for ${value.toLocaleString()} Yen.`, { rosterId: row.id });
    notify(req.user.id, `Retired ${character?.name_full || 'character'}: +${value.toLocaleString()} Yen.`, 'success');
  });
  res.json({ value, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/roster/sell-many', (req, res) => {
  const ids = Array.isArray(req.body?.ids)
    ? [...new Set(req.body.ids.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  if (!ids.length) return res.status(400).json({ error: 'Select at least one character to sell.' });
  if (ids.length > 200) return res.status(400).json({ error: 'Too many characters selected.' });

  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM roster WHERE user_id = ? AND status = 'active' AND id IN (${placeholders})`).all(req.user.id, ...ids);
  if (rows.length !== ids.length) return res.status(404).json({ error: 'Some selected characters no longer exist.' });

  const busyIds = new Set([
    ...db.prepare(`SELECT roster_id FROM quests WHERE status = 'active' AND roster_id IN (${placeholders})`).all(...ids).map((row) => row.roster_id),
    ...db.prepare(`SELECT roster_id FROM idle_work WHERE status = 'active' AND roster_id IN (${placeholders})`).all(...ids).map((row) => row.roster_id)
  ]);
  if (busyIds.size) {
    const names = rows
      .filter((row) => busyIds.has(row.id))
      .map((row) => game.getCharacter(row.character_id)?.name_full || 'Unknown')
      .slice(0, 3);
    return res.status(409).json({
      error: `${names.join(', ')}${busyIds.size > names.length ? ` +${busyIds.size - names.length} more` : ''} ${busyIds.size === 1 ? 'is' : 'are'} deployed. Recall them from work first.`
    });
  }

  const value = rows.reduce((sum, row) => sum + game.sellValue(row), 0);
  tx(() => {
    db.prepare(`DELETE FROM roster WHERE user_id = ? AND id IN (${placeholders})`).run(req.user.id, ...ids);
    game.addCurrency(req.user.id, 'yen', value, 'roster_sell_bulk', { rosterIds: ids });
    addActivity(req.user.id, 'sell', `Retired ${rows.length} characters for ${value.toLocaleString()} Yen.`, { rosterIds: ids });
    notify(req.user.id, `Retired ${rows.length} characters: +${value.toLocaleString()} Yen.`, 'success');
  });
  res.json({ count: rows.length, value, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/roster/slots/buy', (req, res) => {
  const user = getUser(req.user.id);
  const step = Math.max(0, Math.round((user.roster_slots - 30) / 5));
  const cost = 100000 + step * 50000;
  tx(() => {
    game.spendCurrency(user.id, 'yen', cost, 'roster_slots');
    db.prepare('UPDATE users SET roster_slots = roster_slots + 5 WHERE id = ?').run(user.id);
    addActivity(user.id, 'slots', `Expanded roster capacity by 5 slots.`, { cost });
  });
  res.json({ slots: user.roster_slots + 5, cost, user: auth.publicUser(getUser(user.id)) });
});

const COLLECTION_PALETTE = ['#4cd7f6', '#c084fc', '#ffb95f', '#ff6b8a', '#5ee6a8', '#f472b6', '#60a5fa', '#facc15'];

function sanitizeCollection(raw) {
  const name = String(raw?.name || '').trim().slice(0, 40);
  if (!name) return null;
  const color = COLLECTION_PALETTE.includes(String(raw?.color)) ? String(raw.color) : COLLECTION_PALETTE[0];
  const characterIds = [...new Set((Array.isArray(raw?.characterIds) ? raw.characterIds : [])
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0))].slice(0, 500);
  return { name, color, characterIds };
}

router.get('/collections', (req, res) => {
  const rows = db.prepare('SELECT * FROM collections WHERE user_id = ? ORDER BY created_at, id').all(req.user.id);
  res.json({
    collections: rows.map((row) => {
      let characterIds = [];
      try { characterIds = JSON.parse(row.character_ids || '[]'); } catch (_) { characterIds = []; }
      return { id: row.id, name: row.name, color: row.color, characterIds };
    })
  });
});

router.post('/collections', (req, res) => {
  const clean = sanitizeCollection(req.body);
  if (!clean) return res.status(400).json({ error: 'Collection name is required.' });
  const count = db.prepare('SELECT COUNT(*) AS n FROM collections WHERE user_id = ?').get(req.user.id).n;
  if (count >= 50) return res.status(400).json({ error: 'Collection limit reached (50).' });
  const info = db.prepare('INSERT INTO collections (user_id, name, color, character_ids, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(req.user.id, clean.name, clean.color, JSON.stringify(clean.characterIds), now());
  res.json({ collection: { id: Number(info.lastInsertRowid), ...clean } });
});

router.put('/collections/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM collections WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!row) return res.status(404).json({ error: 'Collection not found.' });
  const clean = sanitizeCollection({ name: req.body?.name ?? row.name, color: req.body?.color ?? row.color, characterIds: req.body?.characterIds ?? JSON.parse(row.character_ids || '[]') });
  if (!clean) return res.status(400).json({ error: 'Collection name is required.' });
  db.prepare('UPDATE collections SET name = ?, color = ?, character_ids = ? WHERE id = ?')
    .run(clean.name, clean.color, JSON.stringify(clean.characterIds), row.id);
  res.json({ collection: { id: row.id, ...clean } });
});

router.delete('/collections/:id', (req, res) => {
  const row = db.prepare('SELECT id FROM collections WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
  if (!row) return res.status(404).json({ error: 'Collection not found.' });
  db.prepare('DELETE FROM collections WHERE id = ?').run(row.id);
  res.json({ ok: true });
});

// ===== Wishlist (view-only watchlist) =====
router.get('/wishlist', (req, res) => {
  res.json(game.getWishlist(req.user.id));
});

router.post('/wishlist/:characterId', (req, res) => {
  const result = game.toggleWishlist(req.user.id, Number(req.params.characterId));
  if (!result.ok) return res.status(400).json({ error: result.error });
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.get('/summon', (req, res) => {
  res.json({
    tiers: summon.tierState(req.user.id),
    banners: game.getBanners(req.user.id),
    log: summon.getSummonLog(req.user.id),
    pity: game.getPity(req.user.id)
  });
});

router.post('/summon/tier/:id', (req, res) => {
  const result = summon.pullTier(req.user.id, req.params.id);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/summon/banner/:id', (req, res) => {
  const result = summon.pullBanner(req.user.id, Number(req.params.id), req.body?.count);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.get('/summon/log', (req, res) => {
  res.json({ log: summon.getSummonLog(req.user.id) });
});

router.get('/auctions', (req, res) => {
  const active = game.getAuctions(req.user.id);
  const recent = db.prepare("SELECT * FROM auctions WHERE status = 'settled' AND highest_bidder IS NOT NULL ORDER BY settled_at DESC LIMIT 6").all().map((row) => {
    const character = game.getCharacter(row.character_id);
    return {
      id: row.id,
      character: game.characterPublic(character),
      currency: row.currency,
      currentBid: row.current_bid,
      status: row.status,
      settledAt: row.settled_at
    };
  });
  res.json({ auctions: active, recent, serverTime: now() });
});

router.get('/auctions/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM auctions WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Auction not found.' });
  res.json({
    id: row.id,
    character: game.characterPublic(game.getCharacter(row.character_id)),
    currency: row.currency,
    startingBid: row.starting_bid,
    currentBid: row.current_bid,
    highestBidder: row.highest_bidder === req.user.id,
    endsAt: row.ends_at,
    status: row.status
  });
});

router.post('/auctions/:id/bid', (req, res) => {
  const auctionId = Number(req.params.id);
  const amount = Math.floor(Number(req.body?.amount));
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'A valid bid amount is required.' });
  const result = tx(() => {
    const auction = db.prepare('SELECT * FROM auctions WHERE id = ?').get(auctionId);
    if (!auction || auction.status !== 'active' || auction.ends_at <= now()) throw new Error('Auction has ended.');
    if (amount < Math.max(auction.starting_bid, auction.current_bid + 1)) {
      throw new Error(`Bid must be at least ${Math.max(auction.starting_bid, auction.current_bid + 1).toLocaleString()} ${auction.currency === 'yen' ? 'Yen' : 'En'}.`);
    }
    const user = getUser(req.user.id);
    if (game.rosterCount(req.user.id) + 1 > user.roster_slots) throw new Error('Roster is full; expand capacity before bidding.');
    if ((user[auction.currency] || 0) < amount) throw new Error('Insufficient funds for this bid.');
    if (auction.highest_bidder) {
      game.addCurrency(auction.highest_bidder, auction.currency, auction.current_bid, 'auction_outbid_refund', {
        auctionId: auction.id
      });
      if (auction.highest_bidder !== req.user.id) {
        notify(auction.highest_bidder, `You were outbid on auction #${auction.id}.`, 'danger');
      }
    }
    game.spendCurrency(req.user.id, auction.currency, amount, 'auction_bid', { auctionId });
    db.prepare('UPDATE auctions SET current_bid = ?, highest_bidder = ? WHERE id = ?')
      .run(amount, req.user.id, auction.id);
    db.prepare('INSERT INTO bids (auction_id, user_id, amount, currency, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(auction.id, req.user.id, amount, auction.currency, now());
    addActivity(req.user.id, 'bid', `Bid ${amount.toLocaleString()} ${auction.currency === 'yen' ? 'Yen' : 'En'} on auction #${auction.id}.`, { auctionId });
    return { auctionId: auction.id, amount, currency: auction.currency };
  });
  res.json({ ...result, auctions: game.getAuctions(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.get('/market', (req, res) => {
  res.json({ ...game.getMarket(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/market/list', (req, res) => {
  const result = game.listMarketCharacters(req.user.id, req.body);
  res.json({ ...result, market: game.getMarket(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/market/offer', (req, res) => {
  const result = game.makeMarketOffer(req.user.id, req.body);
  res.json({ ...result, market: game.getMarket(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/market/offers/:id/accept', (req, res) => {
  const result = game.acceptMarketOffer(req.user.id, Number(req.params.id));
  res.json({ ...result, market: game.getMarket(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/market/offers/:id/reject', (req, res) => {
  const result = game.rejectMarketOffer(req.user.id, Number(req.params.id));
  res.json({ ...result, market: game.getMarket(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.delete('/market/offers/:id', (req, res) => {
  const result = game.withdrawMarketOffer(req.user.id, Number(req.params.id));
  res.json({ ...result, market: game.getMarket(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.delete('/market/listings/:id', (req, res) => {
  const result = game.cancelMarketListing(req.user.id, Number(req.params.id));
  res.json({ ...result, market: game.getMarket(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.get('/raffle', (req, res) => {
  res.json({ raffle: game.getRaffle(req.user.id), serverTime: now() });
});

router.post('/raffle/enter', (req, res) => {
  const raffle = db.prepare("SELECT * FROM raffles WHERE status = 'active' AND ends_at > ? ORDER BY ends_at ASC LIMIT 1").get(now());
  if (!raffle) return res.status(404).json({ error: 'No active raffle.' });
  db.prepare('INSERT OR IGNORE INTO raffle_entries (raffle_id, user_id, created_at) VALUES (?, ?, ?)')
    .run(raffle.id, req.user.id, now());
  addActivity(req.user.id, 'raffle', `Entered weekly raffle #${raffle.id}.`, { raffleId: raffle.id });
  res.json({ ok: true, raffle: game.getRaffle(req.user.id) });
});

router.get('/earn', (req, res) => {
  res.json({
    daily: game.getDaily(req.user.id),
    calls: earn.CALLS,
    idle: earn.IDLE,
    quests: game.getActiveQuests(req.user.id),
    idleWork: game.getIdleWork(req.user.id),
    caps: config.caps(),
    idleRarityBonus: config.get().work.idleRarityBonus,
    serverTime: now()
  });
});

router.post('/earn/login', (req, res) => {
  const result = game.claimDailyLogin(req.user.id);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)), daily: game.getDaily(req.user.id) });
});

router.post('/earn/weekly', (req, res) => {
  const result = game.claimWeekly(req.user.id);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)), daily: game.getDaily(req.user.id) });
});

router.post('/earn/trivia/start', route(async (req, res) => {
  const result = await earn.startTrivia(req.user.id, req.body?.difficulty);
  res.json(result);
}));

router.post('/earn/trivia/answer', (req, res) => {
  const result = earn.answerTrivia(req.user.id, String(req.body?.token || ''), Number(req.body?.index));
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/earn/guess/start', (req, res) => {
  res.json(earn.startGuess(req.user.id));
});

router.post('/earn/guess/answer', (req, res) => {
  const result = earn.answerGuess(req.user.id, String(req.body?.token || ''), Number(req.body?.index));
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

/* ------------------------------------------------------------- guess: gauntlet */

router.get('/earn/guess/marathon', (req, res) => {
  res.json(guess.marathonInfo(req.user.id));
});

router.post('/earn/guess/marathon/start', (req, res) => {
  res.json({ ...guess.startMarathon(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/earn/guess/marathon/answer', (req, res) => {
  const result = guess.answerMarathon(req.user.id, String(req.body?.token || ''), Number(req.body?.index));
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

/* -------------------------------------------------------- guess: multiplayer */

router.get('/guess/lobbies', (req, res) => {
  res.json({ lobbies: guess.listLobbies(), serverTime: now() });
});

router.post('/guess/lobby', (req, res) => {
  if (!rateLimit(guessBuckets, req.user.id, 6, 60 * 1000)) {
    return res.status(429).json({ error: 'Slow down — lobby creation is limited to 6 per minute.' });
  }
  const state = guess.createLobby(req.user.id, {
    mode: req.body?.mode,
    rounds: req.body?.rounds,
    ante: req.body?.ante,
    animeIds: req.body?.animeIds
  });
  res.json(state);
});

router.get('/guess/lobby/:code', (req, res) => {
  res.json(guess.getLobbyState(req.params.code, req.user.id));
});

router.post('/guess/lobby/:code/join', (req, res) => {
  res.json(guess.joinLobby(req.user.id, req.params.code));
});

router.post('/guess/lobby/:code/leave', (req, res) => {
  res.json(guess.leaveLobby(req.user.id, req.params.code));
});

router.post('/guess/lobby/:code/settings', (req, res) => {
  const state = guess.updateLobby(req.user.id, req.params.code, {
    mode: req.body?.mode,
    rounds: req.body?.rounds,
    ante: req.body?.ante,
    animeIds: req.body?.animeIds
  });
  res.json(state);
});

router.post('/guess/lobby/:code/start', (req, res) => {
  res.json(guess.startLobby(req.user.id, req.params.code));
});

router.post('/guess/lobby/:code/reset', (req, res) => {
  res.json(guess.resetLobby(req.user.id, req.params.code));
});

router.post('/guess/lobby/:code/answer', (req, res) => {
  const state = guess.answerLobby(req.user.id, req.params.code, Number(req.body?.index));
  res.json({ ...state, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/earn/dice', (req, res) => {
  const result = earn.gamble(req.user.id, 'dice', req.body?.bet, req.body?.choice);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/earn/coin', (req, res) => {
  const result = earn.gamble(req.user.id, 'coin', req.body?.bet, req.body?.choice);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/earn/reflex/start', (req, res) => {
  res.json(earn.startReflex(req.user.id));
});

router.post('/earn/reflex/complete', (req, res) => {
  const result = earn.completeReflex(req.user.id, String(req.body?.token || ''), req.body?.hits);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.get('/earn/quests', (req, res) => {
  res.json({ quests: game.getActiveQuests(req.user.id), calls: earn.CALLS });
});

router.post('/earn/quests/start', (req, res) => {
  const result = earn.startQuest(req.user.id, Number(req.body?.rosterId), req.body?.difficulty);
  res.json({ ...result, quests: game.getActiveQuests(req.user.id) });
});

router.post('/earn/quests/:id/claim', (req, res) => {
  const result = earn.claimQuest(req.user.id, Number(req.params.id));
  res.json({ ...result, quests: game.getActiveQuests(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.get('/earn/idle', (req, res) => {
  res.json({ idle: game.getIdleWork(req.user.id), options: earn.IDLE });
});

router.post('/earn/idle/start', (req, res) => {
  const result = earn.startIdle(req.user.id, Number(req.body?.rosterId), Number(req.body?.hours));
  res.json({ ...result, idle: game.getIdleWork(req.user.id) });
});

router.post('/earn/idle/:id/claim', (req, res) => {
  const result = earn.claimIdle(req.user.id, Number(req.params.id));
  res.json({ ...result, idle: game.getIdleWork(req.user.id), user: auth.publicUser(getUser(req.user.id)) });
});

router.get('/players', (req, res) => {
  res.json({ players: game.getPlayers(req.user.id), serverTime: Date.now() });
});

router.get('/exchange/preview', (req, res) => {
  res.json(game.exchangePreview(req.query?.target, req.query?.amount));
});

router.post('/exchange/target', (req, res) => {
  const result = game.exchangeTarget(req.user.id, req.body);
  res.json({ ...result, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/exchange', (req, res) => {
  const amount = Math.floor(Number(req.body?.amount));
  if (!Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: 'A positive amount is required.' });
  const rate = 100000;
  const ken = Math.floor(amount / rate);
  if (ken < 1) return res.status(400).json({ error: `Minimum exchange is ${rate.toLocaleString()} Yen for 1 Ken.` });
  const cost = ken * rate;
  tx(() => {
    game.spendCurrency(req.user.id, 'yen', cost, 'exchange_ken');
    game.addCurrency(req.user.id, 'ken', ken, 'exchange_ken');
    addActivity(req.user.id, 'exchange', `Exchanged ${cost.toLocaleString()} Yen for ${ken} Ken.`, { cost, ken });
  });
  res.json({ cost, ken, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/exchange/sell', (req, res) => {
  const ken = Math.floor(Number(req.body?.amount));
  if (!Number.isFinite(ken) || ken <= 0) return res.status(400).json({ error: 'A positive Ken amount is required.' });
  const rate = 100000;
  const yen = ken * rate;
  tx(() => {
    game.spendCurrency(req.user.id, 'ken', ken, 'exchange_yen');
    game.addCurrency(req.user.id, 'yen', yen, 'exchange_yen');
    addActivity(req.user.id, 'exchange', `Exchanged ${ken} Ken for ${yen.toLocaleString()} Yen.`, { ken, yen });
  });
  res.json({ ken, yen, user: auth.publicUser(getUser(req.user.id)) });
});

router.post('/notifications/read', (req, res) => {
  db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

// ===== Announcements (player read side) =====
router.get('/announcements', (req, res) => {
  res.json({ ...announcements.listForUser(req.user.id), serverTime: now() });
});

router.get('/announcements/unread', (req, res) => {
  res.json({
    unread: announcements.unreadCount(req.user.id),
    latestId: db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM announcements').get().id,
    serverTime: now()
  });
});

router.post('/announcements/read-all', (req, res) => {
  res.json({ ...announcements.markAllRead(req.user.id), serverTime: now() });
});

router.post('/announcements/:id/read', (req, res) => {
  res.json({ ...announcements.markRead(req.user.id, req.params.id), serverTime: now() });
});

// ===== Global chat =====
router.get('/chat/messages', (req, res) => {
  res.json(chat.listMessages(req.user.id, {
    before: req.query.before,
    after: req.query.after,
    around: req.query.around,
    since: req.query.since,
    limit: req.query.limit
  }));
});

router.get('/chat/search', (req, res) => {
  if (!rateLimit(searchBuckets, req.user.id, 20, 60 * 1000)) {
    return res.status(429).json({ error: 'Search is cooling down. Try again in a moment.' });
  }
  res.json(chat.searchMessages(req.user.id, req.query.q));
});

router.get('/chat/people', (req, res) => {
  res.json({ people: chat.findPeople(req.user.id, req.query.q) });
});

router.get('/chat/unread', (req, res) => {
  res.json({ unread: chat.unreadCount(req.user.id), serverTime: now() });
});

router.post('/chat/read', (req, res) => {
  res.json({ ...chat.markRead(req.user.id, req.body?.id), serverTime: now() });
});

router.get('/chat/giftables', (req, res) => {
  res.json({ characters: chat.findGiftables(req.user.id, req.query.q) });
});

// Ephemeral typing signal; the poll response carries the names to show.
router.post('/chat/typing', (req, res) => {
  if (!isMuted(req.user) && rateLimit(chatBuckets, `typing:${req.user.id}`, 45, 60 * 1000)) {
    chat.markTyping(req.user, Boolean(req.body?.typing));
  }
  res.json({ ok: true });
});

router.post('/chat/messages', route((req, res) => {
  assertNotMuted(req);
  if (!rateLimit(chatBuckets, `post:${req.user.id}`, 15, 60 * 1000)) {
    return res.status(429).json({ error: 'Slow down — 15 messages a minute.' });
  }
  res.status(201).json(chat.createMessage(req.user, req.body?.body, req.body?.replyTo));
}));

router.patch('/chat/messages/:id', route((req, res) => {
  res.json(chat.editMessage(req.user, req.params.id, req.body?.body));
}));

router.delete('/chat/messages/:id', route((req, res) => {
  res.json(chat.deleteMessage(req.user, req.params.id));
}));

router.post('/chat/command', route((req, res) => {
  const text = String(req.body?.text || '').trim();
  if (text.length > 400) return res.status(400).json({ error: 'That command is too long.' });
  if (/^\/(send|give)/i.test(text)) assertNotMuted(req);
  if (!rateLimit(commandBuckets, req.user.id, 12, 60 * 1000)) {
    return res.status(429).json({ error: 'Too many commands. Wait a minute and try again.' });
  }
  res.json(chat.runCommand(req.user, text));
}));

router.get('/activity', (req, res) => {
  res.json({ activity: game.getActivity(req.user.id), notifications: game.getNotifications(req.user.id) });
});

router.get('/history', (req, res) => {
  res.json(game.getHistory(req.user.id));
});

router.errorStatus = errorStatus;
router.fail = fail;

module.exports = router;
