'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');
// Telemetry bus only (no requires of its own), so importing it here is cycle-free.
const live = require('./live');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'game.db');
const SEED_PATH = path.join(DATA_DIR, 'seed.db.gz');

fs.mkdirSync(DATA_DIR, { recursive: true });

// First-boot hydration for fresh deployments (e.g. Wispbyte pulling from GitHub):
// game.db is gitignored so live progress is never clobbered; if it isn't on disk
// yet, unpack the compressed seed snapshot atomically before opening SQLite.
if (!process.env.DB_PATH && !fs.existsSync(DB_PATH) && fs.existsSync(SEED_PATH)) {
  const tmpPath = `${DB_PATH}.seed.tmp`;
  fs.writeFileSync(tmpPath, zlib.gunzipSync(fs.readFileSync(SEED_PATH)));
  fs.renameSync(tmpPath, DB_PATH);
}

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA busy_timeout = 5000;');

function now() {
  return Date.now();
}

function utcDay(ts = now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

function utcWeekStart(ts = now()) {
  const d = new Date(ts);
  const day = d.getUTCDay();
  const diff = day === 0 ? 0 : day;
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - diff);
  return new Date(start).toISOString().slice(0, 10);
}

function utcSundayEnd(ts = now()) {
  const d = new Date(ts);
  const day = d.getUTCDay();
  const days = day === 0 ? 0 : 7 - day;
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + days, 23, 59, 59, 999));
  return end.getTime();
}

function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
    throw error;
  }
}

function initDB() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS anime (
      id INTEGER PRIMARY KEY,
      id_mal INTEGER,
      title_romaji TEXT,
      title_english TEXT,
      title_native TEXT,
      format TEXT,
      media_type TEXT NOT NULL DEFAULT 'ANIME',
      status TEXT,
      season TEXT,
      season_year INTEGER,
      episodes INTEGER,
      duration INTEGER,
      chapters INTEGER,
      volumes INTEGER,
      popularity INTEGER NOT NULL DEFAULT 0,
      favourites INTEGER NOT NULL DEFAULT 0,
      average_score INTEGER,
      genres TEXT,
      is_adult INTEGER NOT NULL DEFAULT 0,
      site_url TEXT,
      cover_large TEXT,
      cover_medium TEXT,
      banner_image TEXT,
      description TEXT,
      imported_at INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'dataset'
    );

    CREATE TABLE IF NOT EXISTS characters (
      id INTEGER PRIMARY KEY,
      name_full TEXT NOT NULL,
      name_native TEXT,
      image_large TEXT,
      image_medium TEXT,
      favourites INTEGER NOT NULL DEFAULT 0,
      description TEXT,
      site_url TEXT,
      primary_anime_id INTEGER,
      primary_role TEXT,
      rarity TEXT NOT NULL DEFAULT 'Common',
      imported_at INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (primary_anime_id) REFERENCES anime(id)
    );

    CREATE TABLE IF NOT EXISTS appearances (
      anime_id INTEGER NOT NULL,
      character_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'BACKGROUND',
      PRIMARY KEY (anime_id, character_id),
      FOREIGN KEY (anime_id) REFERENCES anime(id),
      FOREIGN KEY (character_id) REFERENCES characters(id)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS character_fts USING fts5(
      name_full,
      name_native,
      anime_title,
      content='',
      tokenize='unicode61 remove_diacritics 2'
    );

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      yen INTEGER NOT NULL DEFAULT 2000,
      en INTEGER NOT NULL DEFAULT 0,
      ken INTEGER NOT NULL DEFAULT 1,
      roster_slots INTEGER NOT NULL DEFAULT 30,
      level INTEGER NOT NULL DEFAULT 1,
      exp INTEGER NOT NULL DEFAULT 0,
      is_banned INTEGER NOT NULL DEFAULT 0,
      ban_reason TEXT NOT NULL DEFAULT '',
      muted_until INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_seen INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS roster (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      character_id INTEGER NOT NULL,
      rarity TEXT NOT NULL,
      level INTEGER NOT NULL DEFAULT 1,
      exp INTEGER NOT NULL DEFAULT 0,
      stars INTEGER NOT NULL DEFAULT 1,
      hunger REAL NOT NULL DEFAULT 100,
      energy REAL NOT NULL DEFAULT 100,
      needs_updated_at INTEGER NOT NULL,
      last_care_at INTEGER NOT NULL,
      last_rest_at INTEGER NOT NULL DEFAULT 0,
      runaway_checked_at INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      source TEXT,
      acquired_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (character_id) REFERENCES characters(id)
    );

    CREATE TABLE IF NOT EXISTS wishlist (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      character_id INTEGER NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      last_attempt_at INTEGER,
      UNIQUE (user_id, character_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (character_id) REFERENCES characters(id)
    );

    CREATE TABLE IF NOT EXISTS pull_cooldowns (
      user_id TEXT NOT NULL,
      tier_id TEXT NOT NULL,
      last_pull_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, tier_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS banners (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      subtitle TEXT,
      description TEXT,
      featured_ids TEXT NOT NULL,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      active INTEGER NOT NULL DEFAULT 1
    );

    CREATE TABLE IF NOT EXISTS banner_pity (
      user_id TEXT NOT NULL,
      banner_id INTEGER NOT NULL,
      pulls INTEGER NOT NULL DEFAULT 0,
      legendary_pity INTEGER NOT NULL DEFAULT 0,
      guaranteed_featured INTEGER NOT NULL DEFAULT 0,
      hard_pity INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, banner_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (banner_id) REFERENCES banners(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS summon_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      banner_id INTEGER,
      source TEXT NOT NULL,
      cost INTEGER NOT NULL,
      currency TEXT NOT NULL,
      character_id INTEGER NOT NULL,
      rarity TEXT NOT NULL,
      featured INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS auctions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      character_id INTEGER NOT NULL,
      rarity TEXT NOT NULL,
      slot INTEGER,
      currency TEXT NOT NULL,
      starting_bid INTEGER NOT NULL,
      current_bid INTEGER NOT NULL DEFAULT 0,
      highest_bidder TEXT,
      ends_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      settled_at INTEGER,
      FOREIGN KEY (character_id) REFERENCES characters(id)
    );

    CREATE TABLE IF NOT EXISTS bids (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      auction_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      amount INTEGER NOT NULL,
      currency TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (auction_id) REFERENCES auctions(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS raffles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      prize_character_id INTEGER NOT NULL,
      prize_yen INTEGER NOT NULL DEFAULT 0,
      prize_en INTEGER NOT NULL DEFAULT 0,
      prize_ken INTEGER NOT NULL DEFAULT 0,
      starts_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      winner_user_id TEXT,
      created_at INTEGER NOT NULL,
      settled_at INTEGER,
      FOREIGN KEY (prize_character_id) REFERENCES characters(id)
    );

    CREATE TABLE IF NOT EXISTS raffle_entries (
      raffle_id INTEGER NOT NULL,
      user_id TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (raffle_id, user_id),
      FOREIGN KEY (raffle_id) REFERENCES raffles(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS daily_state (
      user_id TEXT PRIMARY KEY,
      last_login_day TEXT,
      login_streak INTEGER NOT NULL DEFAULT 0,
      last_guess_day TEXT,
      last_guess_at INTEGER NOT NULL DEFAULT 0,
      last_trivia_easy INTEGER NOT NULL DEFAULT 0,
      last_trivia_medium INTEGER NOT NULL DEFAULT 0,
      last_trivia_hard INTEGER NOT NULL DEFAULT 0,
      last_sunday_week TEXT,
      last_weekly_week TEXT,
      last_upkeep_day TEXT,
      last_free_pull_at INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS quests (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      roster_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      difficulty TEXT NOT NULL,
      duration INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      reward_yen INTEGER NOT NULL,
      reward_exp INTEGER NOT NULL,
      success_chance INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      result TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (roster_id) REFERENCES roster(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS idle_work (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      roster_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      duration INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      reward_yen INTEGER NOT NULL,
      reward_exp INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (roster_id) REFERENCES roster(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS trivia_sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      question TEXT NOT NULL,
      options TEXT NOT NULL,
      answer_index INTEGER NOT NULL,
      difficulty TEXT NOT NULL,
      reward_yen INTEGER NOT NULL,
      reward_exp INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS guess_sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      character_id INTEGER NOT NULL,
      options TEXT,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (character_id) REFERENCES characters(id)
    );

    CREATE TABLE IF NOT EXISTS guess_marathon (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      questions TEXT NOT NULL,
      q_index INTEGER NOT NULL DEFAULT 0,
      correct INTEGER NOT NULL DEFAULT 0,
      wrong INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS guess_lobbies (
      code TEXT PRIMARY KEY,
      host_id TEXT NOT NULL,
      mode TEXT NOT NULL DEFAULT 'lms',
      rounds INTEGER NOT NULL DEFAULT 5,
      anime_ids TEXT,
      status TEXT NOT NULL DEFAULT 'lobby',
      round INTEGER NOT NULL DEFAULT 0,
      question TEXT,
      question_at INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (host_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS guess_lobby_players (
      lobby_code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      lives INTEGER NOT NULL DEFAULT 3,
      score INTEGER NOT NULL DEFAULT 0,
      answered INTEGER NOT NULL DEFAULT 0,
      answer_index INTEGER,
      correct INTEGER NOT NULL DEFAULT 0,
      answered_at INTEGER NOT NULL DEFAULT 0,
      eliminated INTEGER NOT NULL DEFAULT 0,
      last_seen INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (lobby_code, user_id),
      FOREIGN KEY (lobby_code) REFERENCES guess_lobbies(code) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS guess_lobby_rounds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      lobby_code TEXT NOT NULL,
      round INTEGER NOT NULL,
      character_id INTEGER,
      winner_id TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (lobby_code) REFERENCES guess_lobbies(code) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS reflex_sessions (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      started_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      target_count INTEGER NOT NULL DEFAULT 8,
      used INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS inventory (
      user_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      quantity INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (user_id, item_key),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS transactions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      currency TEXT NOT NULL,
      amount INTEGER NOT NULL,
      reason TEXT NOT NULL,
      meta TEXT,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      kind TEXT NOT NULL,
      message TEXT NOT NULL,
      meta TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      message TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'info',
      read INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS anilist_imports (
      media_id INTEGER PRIMARY KEY,
      title TEXT,
      imported_at INTEGER NOT NULL
    );

    -- Broadcasts authored from the moderation console. Players only read.
    CREATE TABLE IF NOT EXISTS announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'update',
      pinned INTEGER NOT NULL DEFAULT 0,
      edited INTEGER NOT NULL DEFAULT 0,
      author TEXT NOT NULL DEFAULT 'MODERATION',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_announcements_created ON announcements(created_at DESC);

    CREATE TABLE IF NOT EXISTS announcement_reads (
      user_id TEXT NOT NULL,
      announcement_id INTEGER NOT NULL,
      read_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, announcement_id),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (announcement_id) REFERENCES announcements(id) ON DELETE CASCADE
    );

    -- Global chat. Edits stamp edited_at; deletes are soft (body wiped) so the
    -- UI can keep the slot and print "This message was deleted".
    -- user_id is nullable so official moderation broadcasts (is_system=2) can
    -- sit directly in the channel without creating a fake player in users.
    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT,
      body TEXT NOT NULL,
      reply_to INTEGER,
      edited_at INTEGER NOT NULL DEFAULT 0,
      deleted_at INTEGER NOT NULL DEFAULT 0,
      is_system INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_chat_messages_user ON chat_messages(user_id, id DESC);

    -- Where each player stopped reading the global channel (drives the sidebar dot).
    CREATE TABLE IF NOT EXISTS chat_reads (
      user_id TEXT PRIMARY KEY,
      last_read_id INTEGER NOT NULL DEFAULT 0,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS character_drops (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      character_id INTEGER NOT NULL,
      rarity TEXT NOT NULL DEFAULT 'Common',
      status TEXT NOT NULL DEFAULT 'active',
      picked_by INTEGER,
      picked_at INTEGER,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      FOREIGN KEY (character_id) REFERENCES characters(id),
      FOREIGN KEY (picked_by) REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS idx_character_drops_status ON character_drops(status, expires_at);

    CREATE TABLE IF NOT EXISTS collections (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#4cd7f6',
      character_ids TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_collections_user ON collections(user_id, created_at);

    CREATE TABLE IF NOT EXISTS market_listings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      seller_id TEXT NOT NULL,
      roster_id INTEGER NOT NULL,
      character_id INTEGER NOT NULL,
      rarity TEXT NOT NULL,
      level INTEGER NOT NULL DEFAULT 1,
      stars INTEGER NOT NULL DEFAULT 1,
      ask_yen INTEGER NOT NULL DEFAULT 0,
      ask_en INTEGER NOT NULL DEFAULT 0,
      ask_ken INTEGER NOT NULL DEFAULT 0,
      fee INTEGER NOT NULL DEFAULT 0,
      hours INTEGER NOT NULL DEFAULT 24,
      status TEXT NOT NULL DEFAULT 'open',
      buyer_id TEXT,
      offer_id INTEGER,
      created_at INTEGER NOT NULL,
      ends_at INTEGER NOT NULL,
      settled_at INTEGER,
      FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (character_id) REFERENCES characters(id)
    );
    CREATE INDEX IF NOT EXISTS idx_market_listings_status ON market_listings(status, ends_at);
    CREATE INDEX IF NOT EXISTS idx_market_listings_seller ON market_listings(seller_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_market_listings_open_roster ON market_listings(roster_id) WHERE status = 'open';

    CREATE TABLE IF NOT EXISTS market_offers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      listing_id INTEGER NOT NULL,
      buyer_id TEXT NOT NULL,
      yen INTEGER NOT NULL DEFAULT 0,
      en INTEGER NOT NULL DEFAULT 0,
      ken INTEGER NOT NULL DEFAULT 0,
      message TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (listing_id) REFERENCES market_listings(id) ON DELETE CASCADE,
      FOREIGN KEY (buyer_id) REFERENCES users(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_market_offers_listing ON market_offers(listing_id, status);
    CREATE INDEX IF NOT EXISTS idx_market_offers_buyer ON market_offers(buyer_id, status);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_market_offers_pending ON market_offers(listing_id, buyer_id) WHERE status = 'pending';

    CREATE INDEX IF NOT EXISTS idx_characters_rarity ON characters(rarity);
    CREATE INDEX IF NOT EXISTS idx_characters_favourites ON characters(favourites DESC);
    CREATE INDEX IF NOT EXISTS idx_characters_primary_anime ON characters(primary_anime_id);
    CREATE INDEX IF NOT EXISTS idx_anime_popularity ON anime(popularity DESC);
    CREATE INDEX IF NOT EXISTS idx_appearances_character ON appearances(character_id);
    CREATE INDEX IF NOT EXISTS idx_appearances_anime ON appearances(anime_id);
    CREATE INDEX IF NOT EXISTS idx_roster_user_status ON roster(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_wishlist_user ON wishlist(user_id);
    CREATE INDEX IF NOT EXISTS idx_banners_active ON banners(active, ends_at);
    CREATE INDEX IF NOT EXISTS idx_auctions_status ON auctions(status, ends_at);
    CREATE INDEX IF NOT EXISTS idx_raffles_status ON raffles(status, ends_at);
    CREATE INDEX IF NOT EXISTS idx_quests_user_status ON quests(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_idle_user_status ON idle_work(user_id, status);
    CREATE INDEX IF NOT EXISTS idx_transactions_user ON transactions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activity_created ON activity(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_expiry ON sessions(expires_at);
  `);

  const rosterColumns = db.prepare('PRAGMA table_info(roster)').all().map((row) => row.name);
  if (!rosterColumns.includes('last_rest_at')) {
    db.exec('ALTER TABLE roster ADD COLUMN last_rest_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!rosterColumns.includes('runaway_checked_at')) {
    db.exec('ALTER TABLE roster ADD COLUMN runaway_checked_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!rosterColumns.includes('trust')) {
    db.exec('ALTER TABLE roster ADD COLUMN trust REAL NOT NULL DEFAULT 100');
  }
  if (!rosterColumns.includes('rest_ends_at')) {
    db.exec('ALTER TABLE roster ADD COLUMN rest_ends_at INTEGER NOT NULL DEFAULT 0');
  }

  const dailyColumns = db.prepare('PRAGMA table_info(daily_state)').all().map((row) => row.name);
  if (!dailyColumns.includes('last_weekly_week')) {
    db.exec('ALTER TABLE daily_state ADD COLUMN last_weekly_week TEXT');
  }
  if (!dailyColumns.includes('last_guess_at')) {
    db.exec('ALTER TABLE daily_state ADD COLUMN last_guess_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!dailyColumns.includes('last_upkeep_day')) {
    db.exec('ALTER TABLE daily_state ADD COLUMN last_upkeep_day TEXT');
  }
  if (!dailyColumns.includes('last_reflex_at')) {
    db.exec('ALTER TABLE daily_state ADD COLUMN last_reflex_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!dailyColumns.includes('last_marathon_at')) {
    db.exec('ALTER TABLE daily_state ADD COLUMN last_marathon_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!dailyColumns.includes('last_mp_reward_at')) {
    db.exec('ALTER TABLE daily_state ADD COLUMN last_mp_reward_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!dailyColumns.includes('upkeep_receipt')) {
    db.exec('ALTER TABLE daily_state ADD COLUMN upkeep_receipt TEXT');
  }
  if (!dailyColumns.includes('upkeep_receipt_seen')) {
    db.exec('ALTER TABLE daily_state ADD COLUMN upkeep_receipt_seen INTEGER NOT NULL DEFAULT 0');
  }

  const lobbyColumns = db.prepare('PRAGMA table_info(guess_lobbies)').all().map((row) => row.name);
  if (!lobbyColumns.includes('ante')) {
    db.exec('ALTER TABLE guess_lobbies ADD COLUMN ante INTEGER NOT NULL DEFAULT 0');
  }
  if (!lobbyColumns.includes('pot')) {
    db.exec('ALTER TABLE guess_lobbies ADD COLUMN pot INTEGER NOT NULL DEFAULT 0');
  }
  if (!lobbyColumns.includes('reveal_at')) {
    db.exec('ALTER TABLE guess_lobbies ADD COLUMN reveal_at INTEGER NOT NULL DEFAULT 0');
  }
  if (!lobbyColumns.includes('final_round')) {
    db.exec('ALTER TABLE guess_lobbies ADD COLUMN final_round INTEGER NOT NULL DEFAULT 0');
  }
  const lobbyPlayerColumns = db.prepare('PRAGMA table_info(guess_lobby_players)').all().map((row) => row.name);
  if (!lobbyPlayerColumns.includes('staked')) {
    db.exec('ALTER TABLE guess_lobby_players ADD COLUMN staked INTEGER NOT NULL DEFAULT 0');
  }

  const auctionColumns = db.prepare('PRAGMA table_info(auctions)').all().map((row) => row.name);
  if (!auctionColumns.includes('slot')) {
    db.exec('ALTER TABLE auctions ADD COLUMN slot INTEGER');
    db.exec("UPDATE auctions SET status = 'expired', settled_at = " + Date.now() + " WHERE status = 'active'");
  }

  const bannerPityColumns = db.prepare('PRAGMA table_info(banner_pity)').all().map((row) => row.name);
  if (!bannerPityColumns.includes('hard_pity')) {
    db.exec('ALTER TABLE banner_pity ADD COLUMN hard_pity INTEGER NOT NULL DEFAULT 0');
    db.exec('UPDATE banner_pity SET hard_pity = 90 WHERE guaranteed_featured = 1');
  }

  // Two summon banners, both charging Ken. `slot` says which of the two
  // positions a banner occupies so ensureBanners() can keep both filled, and
  // banner_queue holds scheduled banners that go live when a slot frees up.
  const bannerColumns = db.prepare('PRAGMA table_info(banners)').all().map((row) => row.name);
  if (!bannerColumns.includes('slot')) {
    db.exec('ALTER TABLE banners ADD COLUMN slot INTEGER NOT NULL DEFAULT 1');
  }
  // Both banners are Ken-only now (was: slot 1 Ken / slot 2 Yen).
  db.prepare("UPDATE banners SET kind = 'ken' WHERE kind <> 'ken'").run();
  // Place the live banners into slots, earliest ending first.
  const liveBannerRows = db.prepare(
    "SELECT id FROM banners WHERE active = 1 AND ends_at > ? ORDER BY ends_at ASC, id ASC"
  ).all(now());
  liveBannerRows.forEach((row, index) => {
    db.prepare('UPDATE banners SET slot = ? WHERE id = ?').run(index + 1, row.id);
  });

  db.exec(`
    CREATE TABLE IF NOT EXISTS banner_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slot INTEGER NOT NULL DEFAULT 1,
      kind TEXT NOT NULL DEFAULT 'ken',
      title TEXT,
      subtitle TEXT,
      description TEXT,
      featured_ids TEXT NOT NULL,
      days INTEGER NOT NULL DEFAULT 14,
      created_at INTEGER NOT NULL
    );
  `);

  // Manga support: the archive table keeps its name, but now records which side
  // of the AniList catalogue a row came from (plus chapter/volume counts).
  const animeColumns = db.prepare('PRAGMA table_info(anime)').all().map((row) => row.name);
  if (!animeColumns.includes('media_type')) {
    db.exec("ALTER TABLE anime ADD COLUMN media_type TEXT NOT NULL DEFAULT 'ANIME'");
  }
  if (!animeColumns.includes('chapters')) {
    db.exec('ALTER TABLE anime ADD COLUMN chapters INTEGER');
  }
  if (!animeColumns.includes('volumes')) {
    db.exec('ALTER TABLE anime ADD COLUMN volumes INTEGER');
  }
  // Anything imported before the column existed: infer the media type from the
  // AniList format enum so old manga imports are labelled properly.
  db.prepare("UPDATE anime SET media_type = 'MANGA' WHERE media_type = 'ANIME' AND format IN ('MANGA', 'ONE_SHOT', 'NOVEL')").run();

  // Global chat: transfer/gift receipts post as messages everyone can see, so
  // the message table needs a system flag (added after first deploy), and
  // user_id needs to be nullable for official moderation broadcasts.
  const chatTableInfo = db.prepare('PRAGMA table_info(chat_messages)').all();
  const chatColumns = chatTableInfo.map((row) => row.name);
  if (chatColumns.length && !chatColumns.includes('is_system')) {
    db.exec('ALTER TABLE chat_messages ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0');
  }
  const chatUserCol = chatTableInfo.find((row) => row.name === 'user_id');
  if (chatUserCol && chatUserCol.notnull === 1) {
    db.exec(`
      PRAGMA foreign_keys = OFF;
      CREATE TABLE chat_messages_v2 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT,
        body TEXT NOT NULL,
        reply_to INTEGER,
        edited_at INTEGER NOT NULL DEFAULT 0,
        deleted_at INTEGER NOT NULL DEFAULT 0,
        is_system INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );
      INSERT INTO chat_messages_v2 (id, user_id, body, reply_to, edited_at, deleted_at, is_system, created_at)
      SELECT id, user_id, body, reply_to, edited_at, deleted_at, is_system, created_at FROM chat_messages;
      DROP TABLE chat_messages;
      ALTER TABLE chat_messages_v2 RENAME TO chat_messages;
      CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_chat_messages_user ON chat_messages(user_id, id DESC);
      PRAGMA foreign_keys = ON;
    `);
  }

  // Account moderation columns (ban/suspend + chat mute).
  const userColumns = db.prepare('PRAGMA table_info(users)').all().map((row) => row.name);
  if (!userColumns.includes('is_banned')) {
    db.exec('ALTER TABLE users ADD COLUMN is_banned INTEGER NOT NULL DEFAULT 0');
  }
  if (!userColumns.includes('ban_reason')) {
    db.exec("ALTER TABLE users ADD COLUMN ban_reason TEXT NOT NULL DEFAULT ''");
  }
  if (!userColumns.includes('muted_until')) {
    db.exec('ALTER TABLE users ADD COLUMN muted_until INTEGER NOT NULL DEFAULT 0');
  }

  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('schema_version', '1')`).run();
  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('maintenance_mode', '0')`).run();
  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('maintenance_message', 'Server maintenance in progress. Check back shortly.')`).run();
  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('registrations_open', '1')`).run();
  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('shell_min_pc', '1.0.0')`).run();
  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('shell_min_android', '1.0.0')`).run();
  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('shell_critical', '0')`).run();
  db.prepare(`INSERT OR IGNORE INTO settings (key, value) VALUES ('shell_notes', '')`).run();

  // En retired from the economy: any lingering balance becomes Yen at the legacy 100 Yen rate.
  db.prepare('UPDATE users SET yen = yen + en * 100, en = 0 WHERE en > 0').run();
  // Banner 2 now mirrors Banner 1 but is paid in Yen (same odds, Yen-equivalent pricing).
  db.exec(`
    UPDATE banners
    SET kind = 'yen',
        title = REPLACE(title, 'Eclipse Summon', 'Aether Summon'),
        subtitle = 'YEN-SUMMON FEATURED PROTOCOL',
        description = 'Featured resonance: rate-up Legendary. No legendary before pull 90 — that pull rolls 50/50 for the featured versus a random Epic; lose it and hard pity charges 90 more pulls to a guaranteed featured. Both counters reset the moment the featured lands.'
    WHERE kind = 'en'
  `);

  return db;
}

function getUser(userId) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
}

function getUserByUsername(username) {
  return db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(username);
}

function ensureDaily(userId) {
  db.prepare('INSERT OR IGNORE INTO daily_state (user_id) VALUES (?)').run(userId);
  return db.prepare('SELECT * FROM daily_state WHERE user_id = ?').get(userId);
}

let activityListener = null;

function setActivityListener(fn) {
  activityListener = typeof fn === 'function' ? fn : null;
}

function addActivity(userId, kind, message, meta = null) {
  const stamp = now();
  db.prepare(
    'INSERT INTO activity (user_id, kind, message, meta, created_at) VALUES (?, ?, ?, ?, ?)'
  ).run(userId, kind, message, meta ? JSON.stringify(meta) : null, stamp);
  if (activityListener) {
    try {
      activityListener({ userId, kind, message, meta, createdAt: stamp });
    } catch (_) { /* never fail a transaction for live telemetry */ }
  }
}

function notify(userId, message, kind = 'info') {
  db.prepare(
    'INSERT INTO notifications (user_id, message, kind, created_at) VALUES (?, ?, ?, ?)'
  ).run(userId, message, kind, now());
  // Player notifications are part of the live moderation feed too.
  try {
    const user = getUser(userId);
    live.pushEvent('notification', {
      userId,
      username: user?.username || null,
      displayName: user?.display_name || user?.username || null,
      message
    });
  } catch (_) { /* telemetry must never break a notification */ }
}

function addTransaction(userId, currency, amount, reason, meta = null) {
  db.prepare(
    'INSERT INTO transactions (user_id, currency, amount, reason, meta, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(userId, currency, amount, reason, meta ? JSON.stringify(meta) : null, now());
}

function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, String(value));
}

function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

function ftsQuery(value) {
  return String(value || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8)
    .map((term) => term.replace(/["']/g, '').replace(/[^\p{L}\p{N}_-]/gu, '') + '*')
    .filter((term) => term.length > 1)
    .join(' ');
}

function normalizeRow(row) {
  if (!row) return row;
  return { ...row };
}

module.exports = {
  db,
  DATA_DIR,
  DB_PATH,
  SEED_PATH,
  initDB,
  tx,
  now,
  utcDay,
  utcWeekStart,
  utcSundayEnd,
  getUser,
  getUserByUsername,
  ensureDaily,
  addActivity,
  setActivityListener,
  notify,
  addTransaction,
  setSetting,
  getSetting,
  ftsQuery,
  normalizeRow
};
