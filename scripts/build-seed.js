'use strict';
// Builds game/data/seed.db.gz: a clean, catalogue-only snapshot used to hydrate
// a fresh deployment on first boot (Wispbyte pulls this from GitHub).
//
// Keeps: anime, characters, appearances, FTS index, banners, settings, schema.
// Drops: every player account, roster, wallet, chat row and progression.
const fs = require('fs');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..', 'game');
const SRC = path.join(ROOT, 'data', 'game.db');
const OUT = path.join(ROOT, 'data', 'seed.db.gz');

if (!fs.existsSync(SRC)) {
  console.error('No game.db found at', SRC);
  process.exit(1);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oshi-seed-'));
const tmp = path.join(dir, 'seed.db');

// 1. Clean single-file snapshot (no stale WAL replay).
const src = new DatabaseSync(SRC, { readOnly: true });
src.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
src.close();

// 2. Strip everything player-owned.
const seed = new DatabaseSync(tmp);
seed.exec('PRAGMA foreign_keys = OFF;');
const PLAYER_TABLES = [
  'users', 'sessions', 'roster', 'wishlist', 'collections', 'daily_state',
  'pull_cooldowns', 'banner_pity', 'summon_log', 'bids', 'quests', 'idle_work',
  'raffle_entries', 'raffles', 'guess_lobbies', 'guess_lobby_players',
  'guess_lobby_rounds', 'guess_marathon', 'guess_sessions', 'trivia_sessions',
  'reflex_sessions', 'market_listings', 'market_offers', 'inventory',
  'auctions', 'bids', 'chat_messages', 'chat_reads', 'announcements', 'announcement_reads',
  'activity', 'transactions', 'notifications', 'anilist_imports'
];
seed.exec('BEGIN');
for (const table of PLAYER_TABLES) {
  try { seed.exec(`DELETE FROM "${table}"`); } catch (_) { /* table may not exist */ }
}
// Reset the counters that only existed for test rows.
try { seed.exec("UPDATE settings SET value = '0' WHERE key LIKE '%maintenance%'"); } catch (_) {}
seed.exec('COMMIT');
seed.exec('PRAGMA foreign_keys = ON;');
seed.exec('VACUUM');
seed.close();

// 3. Compress.
const gz = zlib.gzipSync(fs.readFileSync(tmp), { level: 9 });
fs.writeFileSync(OUT, gz);
fs.rmSync(dir, { recursive: true, force: true });

const dbSize = fs.statSync(SRC).size;
console.log(`seed.db.gz written: ${(gz.length / 1048576).toFixed(1)} MB (from ${(dbSize / 1048576).toFixed(1)} MB) -> ${OUT}`);
