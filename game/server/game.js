'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const {
  db,
  tx,
  now,
  utcDay,
  utcWeekStart,
  getUser,
  ensureDaily,
  addActivity,
  notify,
  addTransaction,
  normalizeRow
} = require('./db');
const { publicUser } = require('./auth');
const config = require('./config');

const events = new EventEmitter();

// Game tunables live in ./config (editable from the moderation console).
const RARITIES = ['Common', 'Rare', 'Epic', 'Legendary'];

// Live proxy: every property read pulls the current config value, so rarity
// costs/power/need multipliers react immediately to moderation edits.
const RARITY = new Proxy({}, {
  get(_, key) { return config.get().rarity[key]; },
  ownKeys() { return RARITIES; },
  getOwnPropertyDescriptor() { return { enumerable: true, configurable: true }; }
});

// Trust drift per hour (negative = losing trust). Higher rarity drains faster.
function trustDriftPerHour(hunger, energy, mult) {
  const n = config.get().needs;
  if (hunger <= 0 || energy <= 0) return -n.trustZeroPerHour * mult;
  if (hunger < n.lowThreshold || energy < n.lowThreshold) return -n.trustLowPerHour * mult;
  if (hunger >= n.highThreshold && energy >= n.highThreshold) return n.trustHighPerHour;
  return -n.trustMidPerHour;
}

const ROLE_NAMES = { MAIN: 'Main', SUPPORTING: 'Supporting', BACKGROUND: 'Background' };
let pools = { Common: [], Rare: [], Epic: [], Legendary: [] };
let top100 = [];
let top10000 = [];
let scheduler = null;

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function randomItem(array) {
  return array.length ? array[Math.floor(Math.random() * array.length)] : null;
}

function shuffle(array) {
  const copy = array.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function displayTitle(row) {
  return row?.title_english || row?.title_romaji || row?.title_native || 'Unknown Anime';
}

function refreshPools() {
  const next = { Common: [], Rare: [], Epic: [], Legendary: [] };
  for (const row of db.prepare('SELECT id, rarity FROM characters').all()) {
    if (next[row.rarity]) next[row.rarity].push(row.id);
  }
  pools = next;
  top100 = db.prepare(
    'SELECT id FROM characters WHERE favourites > 0 ORDER BY favourites DESC, id ASC LIMIT 100'
  ).all().map((row) => row.id);
  top10000 = db.prepare(
    'SELECT id FROM characters WHERE favourites > 0 ORDER BY favourites DESC, id ASC LIMIT 10000'
  ).all().map((row) => row.id);
  return { pools, top100, top10000 };
}

function ensurePools() {
  if (!top100.length) refreshPools();
}

function randomRarity(weights) {
  const total = Object.values(weights).reduce((sum, value) => sum + value, 0);
  let roll = Math.random() * total;
  for (const rarity of RARITIES) {
    roll -= weights[rarity] || 0;
    if (roll <= 0) return rarity;
  }
  return 'Common';
}

function randomCharacterForRarity(rarity) {
  ensurePools();
  const pool = pools[rarity] || [];
  if (pool.length) return randomItem(pool);
  return randomItem(pools.Common) || null;
}

function randomTopCharacter() {
  ensurePools();
  return randomItem(top10000.length ? top10000 : top100);
}

function getCharacter(characterId) {
  return db.prepare(`
    SELECT c.*, a.title_english, a.title_romaji, a.title_native, a.media_type, a.cover_large,
           a.cover_medium, a.popularity AS anime_popularity, a.average_score AS anime_score
    FROM characters c
    LEFT JOIN anime a ON a.id = c.primary_anime_id
    WHERE c.id = ?
  `).get(characterId);
}

function getAnime(animeId) {
  return db.prepare('SELECT * FROM anime WHERE id = ?').get(animeId);
}

function characterPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name_full,
    nativeName: row.name_native || '',
    image: row.image_large || row.image_medium || '',
    imageMedium: row.image_medium || row.image_large || '',
    favourites: row.favourites || 0,
    rarity: row.rarity || 'Common',
    rarityColor: RARITY[row.rarity]?.color || RARITY.Common.color,
    role: row.primary_role || null,
    roleLabel: ROLE_NAMES[row.primary_role] || 'Character',
    animeId: row.primary_anime_id || null,
    animeTitle: displayTitle(row),
    animeType: row.media_type || 'ANIME',
    animeCover: row.cover_large || row.cover_medium || '',
    animeScore: row.anime_score || null,
    description: row.description || '',
    siteUrl: row.site_url || ''
  };
}

function levelProgress(level, exp) {
  const needed = 100 + Math.max(1, level - 1) * 40;
  return { exp, needed, percent: Math.min(100, Math.round((exp / needed) * 100)) };
}

function userLevelFromExp(totalExp) {
  const value = Math.max(0, Number(totalExp) || 0);
  return Math.min(100, Math.floor(Math.sqrt(value / 100)) + 1);
}

function rosterPower(roster, character) {
  const tier = RARITY[roster.rarity]?.tier || 1;
  const favourites = Number(character?.favourites) || 0;
  const base = RARITY[roster.rarity]?.basePower || 320;
  return Math.round(
    (favourites * 0.82 + roster.level * 450 + tier * 1400 + roster.stars * 720) *
      (1 + Math.max(0, roster.stars - 1) * 0.035) +
      base
  );
}

function rosterCombatStats(roster, character) {
  const power = rosterPower(roster, character);
  return {
    power,
    attack: Math.round(power * 0.072 + (Number(character?.favourites) || 0) * 0.1),
    defense: Math.round(power * 0.052 + (Number(character?.favourites) || 0) * 0.06)
  };
}

function sellValue(roster) {
  return Math.round((RARITY[roster.rarity]?.sell || 900) * (1 + (roster.level - 1) * 0.02) * (1 + (roster.stars - 1) * 0.15));
}

function rosterCount(userId) {
  return db.prepare("SELECT COUNT(*) AS count FROM roster WHERE user_id = ? AND status = 'active'").get(userId).count;
}

function addCurrency(userId, currency, amount, reason, meta = null) {
  const allowed = { yen: 'yen', en: 'en', ken: 'ken' };
  if (!allowed[currency] || !Number.isFinite(Number(amount))) {
    throw new Error('Invalid currency transaction.');
  }
  const delta = Math.trunc(Number(amount));
  db.prepare(`UPDATE users SET ${currency} = ${currency} + ? WHERE id = ?`).run(delta, userId);
  addTransaction(userId, currency, delta, reason, meta);
  return delta;
}

function spendCurrency(userId, currency, amount, reason, meta = null) {
  if (!['yen', 'en', 'ken'].includes(currency)) throw new Error('Invalid currency.');
  const value = Math.trunc(Number(amount));
  if (!Number.isFinite(value) || value <= 0) throw new Error('Invalid amount.');
  const user = getUser(userId);
  if (!user || user[currency] < value) {
    const error = new Error('Insufficient currency.');
    error.code = 'INSUFFICIENT_FUNDS';
    throw error;
  }
  addCurrency(userId, currency, -value, reason, meta);
}

function grantUserExp(userId, amount) {
  const current = getUser(userId);
  if (!current) return null;
  const total = Math.max(0, current.exp + Math.trunc(Number(amount) || 0));
  const level = userLevelFromExp(total);
  db.prepare('UPDATE users SET exp = ?, level = ? WHERE id = ?').run(total, level, userId);
  return db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
}

function addRosterExp(rosterId, amount) {
  const roster = db.prepare('SELECT * FROM roster WHERE id = ?').get(rosterId);
  if (!roster) return null;
  if (roster.level >= 100) {
    db.prepare('UPDATE roster SET exp = 0 WHERE id = ?').run(rosterId);
    return db.prepare('SELECT * FROM roster WHERE id = ?').get(rosterId);
  }
  let exp = roster.exp + Math.max(0, Math.trunc(Number(amount) || 0));
  let level = roster.level;
  let needed = levelProgress(level, 0).needed;
  while (exp >= needed && level < 100) {
    exp -= needed;
    level += 1;
    needed = levelProgress(level, 0).needed;
  }
  db.prepare('UPDATE roster SET level = ?, exp = ? WHERE id = ?').run(level, Math.floor(exp), rosterId);
  return db.prepare('SELECT * FROM roster WHERE id = ?').get(rosterId);
}

function addCharacterToRoster(userId, characterId, source = 'summon', rarityOverride = null) {
  const user = getUser(userId);
  const character = getCharacter(characterId);
  if (!user || !character) return { ok: false, error: 'Character not found.' };
  const count = rosterCount(userId);
  if (count >= user.roster_slots) {
    return { ok: false, error: 'Roster is full. Expand capacity or retire a character.' };
  }
  const rarity = rarityOverride || character.rarity || 'Common';
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO roster (
      user_id, character_id, rarity, level, exp, stars, hunger, energy,
      needs_updated_at, last_care_at, status, source, acquired_at
    ) VALUES (?, ?, ?, 1, 0, 1, 100, 100, ?, ?, 'active', ?, ?)
  `).run(userId, characterId, rarity, stamp, stamp, source, stamp);
  const rosterId = Number(result.lastInsertRowid);
  addActivity(userId, 'summon', `Acquired ${character.name_full} [${rarity}]`, { characterId, rosterId, source });
  return { ok: true, rosterId, character, rarity };
}

function applyDecay(roster) {
  if (!roster || roster.status !== 'active') return roster;
  const stamp = now();
  const elapsed = Math.max(0, stamp - roster.needs_updated_at) / 3600000;
  const restDone = roster.rest_ends_at > 0 && stamp >= roster.rest_ends_at;
  if (elapsed <= 0.01 && !restDone) return roster;

  const needs = config.get().needs;
  const mult = RARITY[roster.rarity]?.needMult || 1;
  let hunger = Math.max(0, Math.min(100, roster.hunger - elapsed * (100 / needs.hungerHours) * mult));
  let energy = Math.max(0, Math.min(100, roster.energy - elapsed * (100 / needs.energyHours) * mult));
  let trust = Math.max(0, Math.min(100, (roster.trust ?? 100) + trustDriftPerHour(hunger, energy, mult) * elapsed));
  let status = roster.status;
  let restEnds = roster.rest_ends_at || 0;
  let lastCare = roster.last_care_at;

  if (restDone) {
    // Rest completed: energy lands now, small trust bonus, character returns to duty.
    energy = Math.min(100, energy + needs.restEnergy);
    trust = Math.min(100, trust + needs.restTrust);
    restEnds = 0;
    lastCare = stamp;
  }

  if (trust <= 0 && status === 'active') {
    status = 'runaway';
    const character = getCharacter(roster.character_id);
    notify(roster.user_id, `${character?.name_full || 'A character'} lost all trust and ran away from the roster.`, 'danger');
    addActivity(roster.user_id, 'runaway', `${character?.name_full || 'A character'} ran away from the roster.`, {
      rosterId: roster.id
    });
  }

  db.prepare(`
    UPDATE roster
    SET hunger = ?, energy = ?, trust = ?, needs_updated_at = ?, last_care_at = ?, status = ?, rest_ends_at = ?
    WHERE id = ?
  `).run(hunger, energy, trust, stamp, lastCare, status, restEnds, roster.id);

  return { ...roster, hunger, energy, trust, needs_updated_at: stamp, last_care_at: lastCare, status, rest_ends_at: restEnds };
}

function rosterPublic(row) {
  const character = getCharacter(row.character_id);
  const stats = rosterCombatStats(row, character);
  const meta = RARITY[row.rarity] || RARITY.Common;
  const restEndsAt = row.rest_ends_at || 0;
  const wishlisted = isWishlisted(row.user_id, row.character_id);
  const characterView = characterPublic(character);
  if (characterView) characterView.wishlisted = wishlisted;
  const trustDrift = Math.round(trustDriftPerHour(row.hunger, row.energy, meta.needMult || 1) * 10) / 10;
  return {
    id: row.id,
    character: characterView,
    wishlisted,
    rarity: row.rarity,
    rarityColor: meta.color,
    level: row.level,
    exp: row.exp,
    expNeeded: levelProgress(row.level, row.exp).needed,
    expPercent: levelProgress(row.level, row.exp).percent,
    stars: row.stars,
    hunger: Math.round(row.hunger * 10) / 10,
    energy: Math.round(row.energy * 10) / 10,
    trust: Math.round((row.trust ?? 100) * 10) / 10,
    trustDrift,
    status: row.status,
    acquiredAt: row.acquired_at,
    lastCareAt: row.last_care_at,
    source: row.source,
    power: stats.power,
    attack: stats.attack,
    defense: stats.defense,
    feedCost: meta.feed,
    sellValue: sellValue(row),
    upkeepPerDay: meta.upkeep,
    resting: restEndsAt > now(),
    restEndsAt
  };
}

function getRosterRows(userId, includeRunaway = false) {
  const rows = db.prepare(
    includeRunaway
      ? 'SELECT * FROM roster WHERE user_id = ? ORDER BY acquired_at DESC'
      : "SELECT * FROM roster WHERE user_id = ? AND status = 'active' ORDER BY acquired_at DESC"
  ).all(userId);
  return rows.map((row) => applyDecay(row));
}

function getRoster(userId) {
  return getRosterRows(userId).map(rosterPublic);
}

function getRosterStats(userId) {
  const rows = getRosterRows(userId);
  const distribution = { Common: 0, Rare: 0, Epic: 0, Legendary: 0 };
  let power = 0;
  let upkeep = 0;
  let starving = 0;
  let fatigued = 0;
  for (const row of rows) {
    distribution[row.rarity] = (distribution[row.rarity] || 0) + 1;
    const character = getCharacter(row.character_id);
    power += rosterPower(row, character);
    upkeep += RARITY[row.rarity]?.upkeep || 0;
    if (row.hunger < 20) starving += 1;
    if (row.energy < 20) fatigued += 1;
  }
  const user = getUser(userId);
  return {
    count: rows.length,
    slots: user?.roster_slots || 50,
    distribution,
    power,
    upkeep,
    starving,
    fatigued
  };
}

const UPKEEP_MAX_CATCHUP_DAYS = 7;

// Charge the roster's daily upkeep once per UTC day.
// Unpaid shortfall drains trust from every active character; at zero trust they run away.
function processUpkeep(userId) {
  const state = ensureDaily(userId);
  const today = utcDay();
  if (state.last_upkeep_day === today) return null;

  const todayStart = Date.parse(`${today}T00:00:00.000Z`);
  const lastStart = state.last_upkeep_day ? Date.parse(`${state.last_upkeep_day}T00:00:00.000Z`) : todayStart;
  let dueDays = Math.floor((todayStart - lastStart) / 86400000);
  if (!Number.isFinite(dueDays) || dueDays < 1) dueDays = 1;
  dueDays = Math.min(dueDays, UPKEEP_MAX_CATCHUP_DAYS);

  const rows = db.prepare(
    "SELECT id, character_id, rarity, trust FROM roster WHERE user_id = ? AND status = 'active'"
  ).all(userId);
  const markPaid = () => db.prepare('UPDATE daily_state SET last_upkeep_day = ? WHERE user_id = ?').run(today, userId);
  if (!rows.length) {
    markPaid();
    return null;
  }

  const perDay = rows.reduce((sum, row) => sum + (RARITY[row.rarity]?.upkeep || 0), 0);
  const bill = perDay * dueDays;
  if (bill <= 0) {
    markPaid();
    return null;
  }

  const user = getUser(userId);
  const paid = Math.min(Math.max(0, Number(user?.yen) || 0), bill);
  if (paid > 0) spendCurrency(userId, 'yen', paid, 'upkeep', { days: dueDays, bill });
  const shortfall = bill - paid;
  const trustLoss = shortfall > 0 ? Math.max(1, Math.round(config.get().needs.upkeepTrustLoss * (shortfall / bill))) : 0;
  const ranAway = [];

  if (trustLoss > 0) {
    for (const row of rows) {
      const trust = Math.max(0, (Number(row.trust) || 0) - trustLoss);
      if (trust <= 0) {
        db.prepare("UPDATE roster SET trust = 0, status = 'runaway' WHERE id = ?").run(row.id);
        ranAway.push(row.character_id);
      } else {
        db.prepare('UPDATE roster SET trust = ? WHERE id = ?').run(trust, row.id);
      }
    }
  }

  markPaid();

  const yen = (value) => `¥${Number(value).toLocaleString('en-US')}`;
  if (shortfall > 0) {
    addActivity(userId, 'upkeep', `Upkeep shortfall ${yen(shortfall)} — roster lost ${trustLoss} trust.`, { days: dueDays, bill, paid, trustLoss });
    notify(userId, `Daily upkeep unpaid: ${yen(shortfall)} missing. The roster lost ${trustLoss} trust.`, 'danger');
  } else {
    addActivity(userId, 'upkeep', `Daily upkeep paid: ${yen(paid)} for ${rows.length} character${rows.length === 1 ? '' : 's'}.`, { days: dueDays, bill, paid });
  }
  const runawayNames = [];
  for (const characterId of ranAway) {
    const character = getCharacter(characterId);
    const name = character?.name_full || 'A character';
    runawayNames.push(name);
    notify(userId, `${name} lost all trust and ran away (unpaid upkeep).`, 'danger');
    addActivity(userId, 'runaway', `${name} ran away after unpaid upkeep.`, { characterId });
  }

  // One-shot receipt the client shows as a popup on the next login/ping.
  const receipt = {
    day: today,
    at: now(),
    days: dueDays,
    characters: rows.length,
    bill,
    paid,
    shortfall,
    trustLoss,
    runaways: runawayNames
  };
  db.prepare(
    'UPDATE daily_state SET last_upkeep_day = ?, upkeep_receipt = ?, upkeep_receipt_seen = 0 WHERE user_id = ?'
  ).run(today, JSON.stringify(receipt), userId);

  events.emit('change', { type: 'user', userId });
  return { days: dueDays, bill, paid, shortfall, trustLoss, runaways: ranAway.length };
}

// Latest upkeep receipt, only while the player has not dismissed it yet.
function peekUpkeepReceipt(userId) {
  const state = ensureDaily(userId);
  if (!state.upkeep_receipt || state.upkeep_receipt_seen) return null;
  try {
    const receipt = JSON.parse(state.upkeep_receipt);
    return { ...receipt, seen: false };
  } catch (_) {
    return null;
  }
}

function ackUpkeepReceipt(userId) {
  ensureDaily(userId);
  db.prepare('UPDATE daily_state SET upkeep_receipt_seen = 1 WHERE user_id = ?').run(userId);
  return { ok: true };
}

function getDaily(userId) {
  const state = ensureDaily(userId);
  const stamp = now();
  const today = utcDay(stamp);
  const yesterday = utcDay(stamp - 24 * 60 * 60 * 1000);
  const week = utcWeekStart(stamp);
  const loginStreak = state.login_streak || 0;
  const claimedToday = state.last_login_day === today;
  const continuesStreak = state.last_login_day === yesterday;
  const cfg = config.get();
  const dailyRewards = cfg.rewards.daily;
  const weeklyReward = cfg.rewards.weekly;
  const cycleSize = dailyRewards.length;
  const cycleDay = claimedToday
    ? (((loginStreak - 1) % cycleSize) + cycleSize) % cycleSize + 1
    : continuesStreak ? (loginStreak % cycleSize) + 1 : 1;
  const weeklyResetAt = Date.parse(`${week}T00:00:00.000Z`) + 7 * 24 * 60 * 60 * 1000;
  const guessCfg = cfg.arcade.guess;
  const triviaCfg = cfg.arcade.trivia;
  return {
    login: {
      available: !claimedToday,
      claimedToday,
      streak: loginStreak,
      cycleDay,
      days: dailyRewards,
      reward: dailyRewards[cycleDay - 1]
    },
    weekly: {
      available: state.last_weekly_week !== week,
      claimed: state.last_weekly_week === week,
      weekStart: week,
      resetAt: weeklyResetAt,
      reward: weeklyReward
    },
    guess: {
      available: stamp - Number(state.last_guess_at || 0) >= guessCfg.cooldownSec * 1000,
      cooldownRemaining: Math.max(0, Number(state.last_guess_at || 0) + guessCfg.cooldownSec * 1000 - stamp)
    },
    trivia: {
      easy: Math.max(0, (state.last_trivia_easy || 0) + triviaCfg.easy.cooldownSec * 1000 - stamp),
      medium: Math.max(0, (state.last_trivia_medium || 0) + triviaCfg.medium.cooldownSec * 1000 - stamp),
      hard: Math.max(0, (state.last_trivia_hard || 0) + triviaCfg.hard.cooldownSec * 1000 - stamp)
    },
    reflex: {
      cooldownRemaining: Math.max(0, Number(state.last_reflex_at || 0) + cfg.arcade.reflex.cooldownSec * 1000 - stamp)
    }
  };
}

function getBanners(userId) {
  const rows = db.prepare('SELECT * FROM banners WHERE active = 1 AND ends_at > ? ORDER BY ends_at ASC').all(now());
  return rows.map((row) => {
    const featured = JSON.parse(row.featured_ids || '[]')
      .map((id) => getCharacter(id))
      .filter(Boolean)
      .map(characterPublic);
    const pity = db.prepare('SELECT * FROM banner_pity WHERE user_id = ? AND banner_id = ?').get(userId, row.id);
    const kind = row.kind === 'ken' ? 'ken' : 'ken';
    return {
      id: row.id,
      kind,
      slot: Number(row.slot) || 1,
      title: row.title,
      subtitle: row.subtitle || '',
      description: row.description || '',
      featured,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      cost: config.bannerCost()[kind] || config.bannerCost().ken,
      pity: {
        pulls: pity?.pulls || 0,
        legendaryPity: pity?.legendary_pity || 0,
        hardPityProgress: pity?.hard_pity || 0,
        guaranteePending: Boolean(pity?.guaranteed_featured),
        guaranteedFeatured: Boolean(pity?.guaranteed_featured),
        hardPity: config.bannerPity().hardLimit,
        softPity: config.bannerPity().softLimit
      }
    };
  });
}

function getAuctions(userId) {
  return db.prepare("SELECT * FROM auctions WHERE status = 'active' AND ends_at > ? ORDER BY slot ASC, ends_at ASC").all(now()).map((row) => {
    const character = getCharacter(row.character_id);
    const topBidder = row.highest_bidder
      ? db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(row.highest_bidder)
      : null;
    return {
      id: row.id,
      slot: row.slot || 1,
      character: characterPublic(character),
      rarity: row.rarity,
      currency: row.currency,
      startingBid: row.starting_bid,
      currentBid: row.current_bid,
      highestBidder: topBidder ? topBidder.display_name || topBidder.username : null,
      isHighestBidder: row.highest_bidder === userId,
      endsAt: row.ends_at,
      status: row.status
    };
  });
}

function getRaffle(userId) {
  const row = db.prepare("SELECT * FROM raffles WHERE status = 'active' AND ends_at > ? ORDER BY ends_at ASC LIMIT 1").get(now());
  if (!row) return null;
  const entries = db.prepare('SELECT COUNT(*) AS count FROM raffle_entries WHERE raffle_id = ?').get(row.id).count;
  const entered = db.prepare('SELECT 1 AS yes FROM raffle_entries WHERE raffle_id = ? AND user_id = ?').get(row.id, userId);
  const recent = db.prepare("SELECT * FROM raffles WHERE status = 'settled' ORDER BY settled_at DESC LIMIT 1").get();
  let recentWinner = null;
  if (recent) {
    const winner = recent.winner_user_id ? getUser(recent.winner_user_id) : null;
    recentWinner = {
      username: winner ? winner.display_name || winner.username : null,
      prizeYen: recent.prize_yen,
      prizeEn: recent.prize_en,
      prizeKen: recent.prize_ken
    };
  }
  return {
    id: row.id,
    prizeYen: row.prize_yen,
    prizeEn: row.prize_en,
    prizeKen: row.prize_ken,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    entries,
    entered: Boolean(entered),
    recentWinner
  };
}

function getActiveQuests(userId) {
  return db.prepare(`
    SELECT q.*, r.character_id, c.name_full, c.image_large, c.rarity AS character_rarity
    FROM quests q JOIN roster r ON r.id = q.roster_id JOIN characters c ON c.id = r.character_id
    WHERE q.user_id = ? ORDER BY q.created_at DESC LIMIT 20
  `).all(userId).map((row) => ({
    id: row.id,
    characterId: row.character_id,
    characterName: row.name_full,
    image: row.image_large,
    name: row.name,
    difficulty: row.difficulty,
    duration: row.duration,
    startedAt: row.started_at,
    endsAt: row.ends_at,
    rewardYen: row.reward_yen,
    rewardExp: row.reward_exp,
    successChance: row.success_chance,
    status: row.status,
    result: row.result
  }));
}

function getIdleWork(userId) {
  return db.prepare(`
    SELECT i.*, r.character_id, c.name_full, c.image_large
    FROM idle_work i JOIN roster r ON r.id = i.roster_id JOIN characters c ON c.id = r.character_id
    WHERE i.user_id = ? ORDER BY i.created_at DESC LIMIT 20
  `).all(userId).map((row) => ({
    id: row.id,
    characterId: row.character_id,
    characterName: row.name_full,
    image: row.image_large,
    name: row.name,
    duration: row.duration,
    startedAt: row.started_at,
    endsAt: row.ends_at,
    rewardYen: row.reward_yen,
    rewardExp: row.reward_exp,
    status: row.status
  }));
}

function getNotifications(userId) {
  return db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').all(userId);
}

function getActivity(userId) {
  return db.prepare('SELECT * FROM activity WHERE user_id = ? ORDER BY created_at DESC LIMIT 12').all(userId);
}

function getPity(userId) {
  const rows = db.prepare(`
    SELECT bp.*, b.kind, b.title FROM banner_pity bp JOIN banners b ON b.id = bp.banner_id
    WHERE bp.user_id = ? AND b.active = 1 ORDER BY b.ends_at ASC
  `).all(userId);
  return rows;
}

function getBootstrap(userId) {
  const user = getUser(userId);
  if (!user) return null;
  processUpkeep(userId);
  const stats = getRosterStats(userId);
  const notifications = getNotifications(userId);
  const cooldowns = db.prepare('SELECT * FROM pull_cooldowns WHERE user_id = ?').all(userId);
  return {
    serverTime: now(),
    user: publicUser(user),
    rosterSummary: stats,
    daily: getDaily(userId),
    banners: getBanners(userId),
    auctions: getAuctions(userId),
    activeQuests: getActiveQuests(userId).filter((row) => row.status === 'active'),
    activeIdle: getIdleWork(userId).filter((row) => row.status === 'active'),
    cooldowns: Object.fromEntries(cooldowns.map((row) => [row.tier_id, row.last_pull_at])),
    notifications,
    unreadNotifications: notifications.filter((row) => !row.read).length,
    wishlistCount: getWishlist(userId).count,
    activity: getActivity(userId)
  };
}

function getDashboard(userId) {
  const stats = getRosterStats(userId);
  const user = getUser(userId);
  const since = now() - 24 * 60 * 60 * 1000;
  const transactions = db.prepare(
    'SELECT currency, SUM(amount) AS total FROM transactions WHERE user_id = ? AND created_at >= ? GROUP BY currency'
  ).all(userId, since);
  const kenRate = config.get().market.kenRate;
  const inflow = transactions.reduce((sum, row) => sum + Math.max(0, row.total) * ({ yen: 1, ken: kenRate, en: 0 }[row.currency] || 0), 0);
  const outflow = transactions.reduce((sum, row) => sum + Math.max(0, -row.total) * ({ yen: 1, ken: kenRate, en: 0 }[row.currency] || 0), 0);
  return {
    serverTime: now(),
    roster: stats,
    user: publicUser(user),
    economy: {
      inflow,
      outflow,
      net: inflow - outflow,
      upkeep: stats.upkeep
    },
    activity: getActivity(userId),
    daily: getDaily(userId)
  };
}

// Everyone on the network with wallet + dashboard-style total rating (summed roster power).
function getPlayers(viewerId) {
  const rows = db.prepare('SELECT id, username, display_name, yen, en, ken, roster_slots, level, created_at, last_seen FROM users').all();
  const players = rows.map((user) => {
    const stats = getRosterStats(user.id);
    return {
      id: user.id,
      username: user.username,
      displayName: user.display_name,
      yen: user.yen || 0,
      ken: user.ken || 0,
      totalWorth: (user.yen || 0) + (user.ken || 0) * config.get().market.kenRate,
      rating: stats.power,
      rosterCount: stats.count,
      rosterSlots: user.roster_slots,
      level: user.level || 1,
      joined: user.created_at,
      lastSeen: user.last_seen,
      isSelf: user.id === viewerId
    };
  });
  players.sort((a, b) => b.rating - a.rating || b.totalWorth - a.totalWorth);
  players.forEach((player, index) => { player.rank = index + 1; });
  return players;
}

// Target-amount exchange: Ken is the only convertible currency.
// ===== Wishlist: targeted recruitment, Yen only =====
// ===== Wishlist: a saved watchlist you can view. Free, no spending. =====
const WISHLIST_SELECT = `
  SELECT w.id AS wish_id, w.user_id, w.created_at,
         c.*, a.title_english, a.title_romaji, a.title_native, a.media_type, a.cover_large, a.cover_medium
  FROM wishlist w
  JOIN characters c ON c.id = w.character_id
  LEFT JOIN anime a ON a.id = c.primary_anime_id
`;

function getWishlist(userId) {
  const rows = db.prepare(`${WISHLIST_SELECT} WHERE w.user_id = ? ORDER BY w.created_at DESC`).all(userId);
  return { items: rows.map(characterPublic), count: rows.length };
}

function toggleWishlist(userId, characterId) {
  const character = getCharacter(characterId);
  if (!character) return { ok: false, error: 'Character not found.' };
  const existing = db.prepare('SELECT id FROM wishlist WHERE user_id = ? AND character_id = ?').get(userId, characterId);
  if (existing) {
    db.prepare('DELETE FROM wishlist WHERE id = ?').run(existing.id);
    return { ok: true, wishlisted: false };
  }
  db.prepare('INSERT INTO wishlist (user_id, character_id, created_at) VALUES (?, ?, ?)').run(userId, characterId, now());
  return { ok: true, wishlisted: true };
}

function isWishlisted(userId, characterId) {
  return Boolean(db.prepare('SELECT id FROM wishlist WHERE user_id = ? AND character_id = ?').get(userId, characterId));
}

function exchangePreview(target, amount) {
  const rate = String(target).toLowerCase() === 'ken' ? config.get().market.kenRate : 0;
  if (!rate) throw marketFail('The only exchange target is KEN.', 'INVALID');
  const qty = Math.trunc(Number(amount) || 0);
  if (qty <= 0) throw marketFail('Enter how much Ken you want.', 'INVALID');
  const cost = qty * rate;
  return { target: 'ken', qty, rate, cost };
}

function exchangeTarget(userId, input) {
  const preview = exchangePreview(input?.target, input?.amount);
  const user = getUser(userId);
  if (!user) throw marketFail('Player not found.', 'NOT_FOUND');
  if (user.yen < preview.cost) throw marketFail(`That costs ${preview.cost.toLocaleString()} Yen — you have ${user.yen.toLocaleString()}.`, 'INSUFFICIENT_FUNDS');
  tx(() => {
    spendCurrency(userId, 'yen', preview.cost, 'exchange_target', { target: preview.target, qty: preview.qty });
    addCurrency(userId, preview.target, preview.qty, 'exchange_target', { cost: preview.cost });
    addActivity(userId, 'exchange', `Exchanged ${preview.cost.toLocaleString()} Yen for ${preview.qty.toLocaleString()} ${preview.target.toUpperCase()}.`, preview);
  });
  return preview;
}

const BANNER_SLOTS = [1, 2];

function createBanner(kind = 'ken', slot = 1) {
  ensurePools();
  const legendaryPool = pools.Legendary || [];
  if (!legendaryPool.length) return null;
  const featured = shuffle(legendaryPool).slice(0, 1);
  if (!featured.length) return null;
  const names = featured.map((id) => getCharacter(id)?.name_full).filter(Boolean);
  // Two Ken banners, told apart by slot: Radiant (1) and Aether (2).
  const base = Number(slot) === 2 ? 'Aether Summon' : 'Radiant Summon';
  const title = `${base} // ${names[0] || 'Standard'}`;
  const subtitle = 'KEN-SUMMON FEATURED PROTOCOL';
  const pityCfg = config.bannerPity();
  const bannerCfg = config.get().summon.banner;
  const description = `Featured resonance: ${names.join(' / ')}. No legendary before soft pity: the pull that fills ${pityCfg.softLimit} rolls ${bannerCfg.featuredChance}/${100 - bannerCfg.featuredChance} for the featured versus a random Epic. Lose it and hard pity charges for another ${pityCfg.hardLimit} pulls to a guaranteed featured. Both counters reset the moment the featured lands. Banner rotates every two weeks.`;
  const stamp = now();
  const info = db.prepare(`
    INSERT INTO banners (kind, title, subtitle, description, featured_ids, starts_at, ends_at, active, slot)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run('ken', title, subtitle, description, JSON.stringify(featured), stamp, stamp + 14 * 24 * 60 * 60 * 1000, Number(slot) || 1);
  return Number(info.lastInsertRowid);
}

// Pop a scheduled banner for a slot into the live table. Pass queueId to
// promote a specific entry ("go live now"); otherwise the oldest one wins.
function promoteQueuedBanner(slot, queueId = null) {
  const queued = queueId
    ? db.prepare('SELECT * FROM banner_queue WHERE id = ?').get(Number(queueId))
    : db.prepare('SELECT * FROM banner_queue WHERE slot = ? ORDER BY id ASC LIMIT 1').get(Number(slot));
  if (!queued) return null;
  const names = JSON.parse(queued.featured_ids || '[]')
    .map((id) => getCharacter(id))
    .filter(Boolean)
    .map((char) => char.name_full);
  const stamp = now();
  const days = Math.max(1, Math.min(90, Number(queued.days) || 14));
  const title = String(queued.title || '').trim()
    || `${Number(slot) === 2 ? 'Aether' : 'Radiant'} Summon // ${names[0] || 'Featured'}`;
  const info = db.prepare(`
    INSERT INTO banners (kind, title, subtitle, description, featured_ids, starts_at, ends_at, active, slot)
    VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
  `).run(
    'ken',
    title,
    String(queued.subtitle || '').trim() || 'KEN-SUMMON FEATURED PROTOCOL',
    String(queued.description || '').trim() || `Featured resonance: ${names.join(' / ')}.`,
    queued.featured_ids || '[]',
    stamp,
    stamp + days * 24 * 60 * 60 * 1000,
    Number(slot) || 1
  );
  db.prepare('DELETE FROM banner_queue WHERE id = ?').run(queued.id);
  return Number(info.lastInsertRowid);
}

function ensureBanners() {
  db.prepare('UPDATE banners SET active = 0 WHERE active = 1 AND ends_at <= ?').run(now());
  for (const slot of BANNER_SLOTS) {
    const active = db.prepare(
      'SELECT id FROM banners WHERE active = 1 AND slot = ? AND ends_at > ? ORDER BY id DESC LIMIT 1'
    ).get(slot, now());
    if (active) continue;
    // Slot freed up: promote a queued banner if one is waiting, else roll a new one.
    const id = promoteQueuedBanner(slot) || createBanner('ken', slot);
    if (id) events.emit('change', { type: 'banner', id, slot });
  }
}

function startingBidFor(rarity) {
  const table = config.get().market.auctionStart;
  return table[rarity] === undefined ? 5000 : table[rarity];
}

const AUCTION_SLOTS = [
  { slot: 1, rarity: 'Rare', duration: 24 * 60 * 60 * 1000 },
  { slot: 2, rarity: 'Epic', duration: 48 * 60 * 60 * 1000 },
  { slot: 3, rarity: 'Epic', duration: 72 * 60 * 60 * 1000 }
];

function createAuction(slot) {
  ensurePools();
  const def = AUCTION_SLOTS.find((row) => row.slot === slot) || AUCTION_SLOTS[0];
  const characterId = randomCharacterForRarity(def.rarity);
  if (!characterId) return null;
  const character = getCharacter(characterId);
  if (!character) return null;
  const currency = 'yen';
  const starting = startingBidFor(character.rarity);
  const stamp = now();
  const info = db.prepare(`
    INSERT INTO auctions (character_id, rarity, slot, currency, starting_bid, current_bid, ends_at, status, created_at)
    VALUES (?, ?, ?, ?, ?, 0, ?, 'active', ?)
  `).run(characterId, character.rarity, def.slot, currency, starting, stamp + def.duration, stamp);
  events.emit('change', { type: 'auction', id: Number(info.lastInsertRowid) });
  return Number(info.lastInsertRowid);
}

function ensureAuctions() {
  settleExpiredAuctions();
  for (const def of AUCTION_SLOTS) {
    const count = db.prepare("SELECT COUNT(*) AS count FROM auctions WHERE status = 'active' AND ends_at > ? AND slot = ?").get(now(), def.slot).count;
    if (!count) createAuction(def.slot);
  }
}

function settleExpiredAuctions() {
  const rows = db.prepare("SELECT * FROM auctions WHERE status = 'active' AND ends_at <= ?").all(now());
  for (const auction of rows) {
    tx(() => {
      const fresh = db.prepare('SELECT * FROM auctions WHERE id = ?').get(auction.id);
      if (!fresh || fresh.status !== 'active') return;
      if (!fresh.highest_bidder) {
        db.prepare("UPDATE auctions SET status = 'expired', settled_at = ? WHERE id = ?").run(now(), fresh.id);
        return;
      }
      if (fresh.highest_bidder) {
        const user = getUser(fresh.highest_bidder);
        if (!user) {
          db.prepare("UPDATE auctions SET status = 'expired', settled_at = ? WHERE id = ?").run(now(), fresh.id);
          return;
        }
        const result = addCharacterToRoster(user.id, fresh.character_id, 'auction', fresh.rarity);
        if (result.ok) {
          notify(user.id, `You won ${result.character.name_full} at auction.`, 'success');
          addActivity(user.id, 'auction', `Won auction: ${result.character.name_full}`, {
            auctionId: fresh.id,
            characterId: fresh.character_id
          });
        } else {
          addCurrency(user.id, fresh.currency, fresh.current_bid, 'auction_refund_full');
          notify(user.id, `Auction won, but your roster was full. Your bid was refunded.`, 'danger');
        }
      }
      db.prepare("UPDATE auctions SET status = 'settled', settled_at = ? WHERE id = ?").run(now(), fresh.id);
    });
  }
}

// Market limits/fees are read live from ./config on every call.
function marketConfig() {
  const m = config.get().market;
  const minHours = m.hourOptions[0];
  const maxHours = m.hourOptions[m.hourOptions.length - 1];
  return { ...m, minHours, maxHours, rates: { yen: 1, en: 0, ken: m.kenRate } };
}

function marketValue(yen, en, ken) {
  const rates = marketConfig().rates;
  return (Number(yen) || 0) * rates.yen + (Number(en) || 0) * rates.en + (Number(ken) || 0) * rates.ken;
}

function marketFee(rarity, value, hours) {
  const m = marketConfig();
  const base = m.feeBases[rarity] === undefined ? m.feeBases.Common : m.feeBases[rarity];
  const percent = Math.round((Number(value) || 0) * (m.feePercent / 100));
  const steps = Math.max(0, Math.round((Number(hours) - m.minHours) / Math.max(1, m.hourStepHours)));
  return Math.max(m.minFee, base + percent + steps * m.hourStepFee);
}

function marketFail(message, code = 'INVALID') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function cleanMarketAmounts(raw) {
  const m = marketConfig();
  const value = (input, max) => Math.max(0, Math.min(max, Math.trunc(Number(input) || 0)));
  return {
    yen: value(raw?.yen, m.maxPrice.yen),
    en: value(raw?.en, m.maxPrice.en),
    ken: value(raw?.ken, m.maxPrice.ken)
  };
}

function cleanMarketHours(raw) {
  const hours = Math.trunc(Number(raw));
  return marketConfig().hourOptions.includes(hours) ? hours : null;
}

function marketOfferPublic(row, viewerId = null) {
  const buyer = getUser(row.buyer_id);
  return {
    id: row.id,
    listingId: row.listing_id,
    yen: row.yen,
    en: row.en,
    ken: row.ken,
    value: marketValue(row.yen, row.en, row.ken),
    message: row.message || '',
    status: row.status,
    createdAt: row.created_at,
    buyer: { id: buyer?.id || null, name: buyer?.display_name || buyer?.username || 'Unknown player' },
    isMine: viewerId === row.buyer_id
  };
}

function marketOffersFor(listingId, viewerId = null) {
  return db.prepare(`
    SELECT * FROM market_offers WHERE listing_id = ?
    ORDER BY CASE status WHEN 'pending' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END,
             (yen + en * 100 + ken * 1000) DESC, created_at DESC
  `).all(listingId).map((row) => marketOfferPublic(row, viewerId));
}

function marketListingPublic(row, viewerId) {
  const character = getCharacter(row.character_id);
  const seller = getUser(row.seller_id);
  const pending = db.prepare("SELECT COUNT(*) AS count FROM market_offers WHERE listing_id = ? AND status = 'pending'").get(row.id).count;
  const best = db.prepare("SELECT * FROM market_offers WHERE listing_id = ? AND status = 'pending' ORDER BY (yen + en * 100 + ken * 1000) DESC, created_at ASC LIMIT 1").get(row.id);
  const mine = viewerId
    ? db.prepare("SELECT * FROM market_offers WHERE listing_id = ? AND buyer_id = ? AND status = 'pending'").get(row.id, viewerId)
    : null;
  return {
    id: row.id,
    rosterId: row.roster_id,
    character: characterPublic(character),
    rarity: row.rarity,
    level: row.level,
    stars: row.stars,
    ask: { yen: row.ask_yen, en: row.ask_en, ken: row.ask_ken },
    value: marketValue(row.ask_yen, row.ask_en, row.ask_ken),
    fee: row.fee,
    hours: row.hours,
    status: row.status,
    endsAt: row.ends_at,
    createdAt: row.created_at,
    settledAt: row.settled_at,
    seller: { id: seller?.id || null, name: seller?.display_name || seller?.username || 'Unknown player' },
    isMine: viewerId === row.seller_id,
    offerCount: pending,
    topOffer: best ? marketOfferPublic(best, viewerId) : null,
    myOffer: mine ? marketOfferPublic(mine, viewerId) : null
  };
}

function refundMarketOffer(offer, reason, status = 'cancelled') {
  for (const currency of ['yen', 'en', 'ken']) {
    if (offer[currency] > 0) {
      addCurrency(offer.buyer_id, currency, offer[currency], reason, { listingId: offer.listing_id, offerId: offer.id });
    }
  }
  db.prepare('UPDATE market_offers SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), offer.id);
}

function closePendingOffers(listingId, reason, status = 'cancelled') {
  const pending = db.prepare("SELECT * FROM market_offers WHERE listing_id = ? AND status = 'pending'").all(listingId);
  for (const offer of pending) {
    refundMarketOffer(offer, reason, status);
    notify(offer.buyer_id, 'Your market offer was closed and your escrow was refunded.', 'info');
  }
  return pending.length;
}

function settleMarket() {
  const stamp = now();
  const expired = db.prepare("SELECT * FROM market_listings WHERE status = 'open' AND ends_at <= ?").all(stamp);
  for (const row of expired) {
    tx(() => {
      const fresh = db.prepare('SELECT * FROM market_listings WHERE id = ?').get(row.id);
      if (!fresh || fresh.status !== 'open') return;
      db.prepare("UPDATE market_listings SET status = 'expired', settled_at = ? WHERE id = ?").run(stamp, fresh.id);
      closePendingOffers(fresh.id, 'market_offer_expired');
      const character = getCharacter(fresh.character_id);
      notify(fresh.seller_id, `Your market listing for ${character?.name_full || 'a character'} expired with no accepted offer.`, 'warn');
      addActivity(fresh.seller_id, 'market_expire', `Market listing expired: ${character?.name_full || 'character'}.`, { listingId: fresh.id });
    });
  }
  const stuck = db.prepare(`
    SELECT ml.* FROM market_listings ml
    LEFT JOIN roster r ON r.id = ml.roster_id
    WHERE ml.status = 'open' AND (r.id IS NULL OR r.status != 'active' OR r.user_id != ml.seller_id)
  `).all();
  for (const row of stuck) {
    tx(() => {
      const fresh = db.prepare('SELECT * FROM market_listings WHERE id = ?').get(row.id);
      if (!fresh || fresh.status !== 'open') return;
      db.prepare("UPDATE market_listings SET status = 'cancelled', settled_at = ? WHERE id = ?").run(stamp, fresh.id);
      closePendingOffers(fresh.id, 'market_offer_cancelled');
    });
  }
}

function getMarket(userId) {
  settleMarket();
  const stamp = now();
  const rows = db.prepare("SELECT * FROM market_listings WHERE status = 'open' AND ends_at > ? ORDER BY created_at DESC").all(stamp);
  const listings = rows.map((row) => marketListingPublic(row, userId));

  const myRows = db.prepare('SELECT * FROM market_listings WHERE seller_id = ? ORDER BY created_at DESC LIMIT 60').all(userId);
  const myListings = myRows
    .filter((row) => row.status === 'open' || (row.settled_at || 0) > stamp - 7 * 86400000)
    .map((row) => ({
      ...marketListingPublic(row, userId),
      characterName: getCharacter(row.character_id)?.name_full || 'Character',
      offers: marketOffersFor(row.id, userId)
    }));

  const myOfferRows = db.prepare(`
    SELECT o.*, l.character_id, l.rarity, l.ask_yen, l.ask_en, l.ask_ken, l.status AS listing_status,
           l.ends_at, l.seller_id, l.roster_id
    FROM market_offers o JOIN market_listings l ON l.id = o.listing_id
    WHERE o.buyer_id = ? ORDER BY o.created_at DESC LIMIT 40
  `).all(userId);
  const myOffers = myOfferRows.map((row) => ({
    ...marketOfferPublic(row, userId),
    listing: {
      id: row.listing_id,
      character: characterPublic(getCharacter(row.character_id)),
      ask: { yen: row.ask_yen, en: row.ask_en, ken: row.ask_ken },
      status: row.listing_status,
      endsAt: row.ends_at,
      seller: (() => {
        const seller = getUser(row.seller_id);
        return { id: seller?.id || null, name: seller?.display_name || seller?.username || 'Unknown player' };
      })()
    }
  }));

  const recentRows = db.prepare(`
    SELECT l.*, o.yen AS paid_yen, o.en AS paid_en, o.ken AS paid_ken
    FROM market_listings l JOIN market_offers o ON o.id = l.offer_id
    WHERE l.status = 'sold' ORDER BY l.settled_at DESC LIMIT 8
  `).all();
  const recent = recentRows.map((row) => {
    const buyer = getUser(row.buyer_id);
    const seller = getUser(row.seller_id);
    return {
      id: row.id,
      character: characterPublic(getCharacter(row.character_id)),
      paid: { yen: row.paid_yen || 0, en: row.paid_en || 0, ken: row.paid_ken || 0 },
      value: marketValue(row.paid_yen, row.paid_en, row.paid_ken),
      soldAt: row.settled_at,
      buyer: buyer?.display_name || buyer?.username || 'Unknown player',
      seller: seller?.display_name || seller?.username || 'Unknown player'
    };
  });

  const sold24h = db.prepare("SELECT COUNT(*) AS count FROM market_listings WHERE status = 'sold' AND settled_at > ?").get(stamp - 86400000).count;
  const incoming = db.prepare(`
    SELECT COUNT(*) AS count FROM market_offers o JOIN market_listings l ON l.id = o.listing_id
    WHERE o.status = 'pending' AND l.status = 'open' AND l.seller_id = ?
  `).get(userId).count;
  const myPending = db.prepare("SELECT COUNT(*) AS count FROM market_offers WHERE status = 'pending' AND buyer_id = ?").get(userId).count;

  return {
    serverTime: stamp,
    fee: {
      bases: marketConfig().feeBases,
      percent: marketConfig().feePercent / 100,
      percentShown: marketConfig().feePercent,
      hourStepFee: marketConfig().hourStepFee,
      hourOptions: marketConfig().hourOptions,
      minHours: marketConfig().minHours,
      maxHours: marketConfig().maxHours,
      maxBatch: marketConfig().maxBatch,
      rates: marketConfig().rates,
      maxPrice: marketConfig().maxPrice
    },
    listings,
    myListings,
    myOffers,
    recent,
    stats: {
      open: listings.length,
      sold24h,
      myOpen: myListings.filter((row) => row.status === 'open').length,
      incoming,
      myPending,
      myLockedRosterIds: myListings.filter((row) => row.status === 'open').map((row) => row.rosterId)
    }
  };
}

function listMarketCharacters(userId, input) {
  settleMarket();
  const ids = [...new Set((Array.isArray(input?.ids) ? input.ids : []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) throw marketFail('Select at least one character to list.');
  const mkt = marketConfig();
  if (ids.length > mkt.maxBatch) throw marketFail(`You can list up to ${mkt.maxBatch} characters at once.`);
  const hours = cleanMarketHours(input?.hours);
  if (!hours) throw marketFail(`Listing duration must be one of ${mkt.hourOptions.map((h) => `${h}h`).join(', ')}.`);
  const ask = cleanMarketAmounts(input);
  const value = marketValue(ask.yen, ask.en, ask.ken);
  if (value <= 0) throw marketFail('Set at least one currency amount to ask for.');

  const placeholders = ids.map(() => '?').join(',');
  const rows = db.prepare(`SELECT * FROM roster WHERE user_id = ? AND status = 'active' AND id IN (${placeholders})`).all(userId, ...ids);
  if (rows.length !== ids.length) throw marketFail('Some selected characters are no longer available.', 'NOT_FOUND');

  const busy = db.prepare(`
    SELECT roster_id FROM quests WHERE status = 'active' AND roster_id IN (${placeholders})
    UNION SELECT roster_id FROM idle_work WHERE status = 'active' AND roster_id IN (${placeholders})
  `).all(...ids, ...ids).map((row) => row.roster_id);
  if (busy.length) throw marketFail('Recall deployed characters before listing them.');

  const already = db.prepare(`SELECT roster_id FROM market_listings WHERE status = 'open' AND roster_id IN (${placeholders})`).all(...ids);
  if (already.length) throw marketFail('Some selected characters are already listed.');

  const fee = rows.reduce((sum, row) => sum + marketFee(row.rarity, value, hours), 0);
  const user = getUser(userId);
  if (!user) throw marketFail('Player not found.', 'NOT_FOUND');
  if (user.yen < fee) throw marketFail(`Listing fee is ${fee.toLocaleString()} Yen. You have ${(user.yen || 0).toLocaleString()}.`, 'INSUFFICIENT_FUNDS');

  const stamp = now();
  const created = tx(() => {
    spendCurrency(userId, 'yen', fee, 'market_fee', { count: rows.length, hours });
    const out = [];
    for (const row of rows) {
      const info = db.prepare(`
        INSERT INTO market_listings
          (seller_id, roster_id, character_id, rarity, level, stars, ask_yen, ask_en, ask_ken, fee, hours, status, created_at, ends_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
      `).run(userId, row.id, row.character_id, row.rarity, row.level, row.stars, ask.yen, ask.en, ask.ken,
        marketFee(row.rarity, value, hours), hours, stamp, stamp + hours * 3600000);
      out.push(Number(info.lastInsertRowid));
    }
    const names = rows.map((row) => getCharacter(row.character_id)?.name_full || 'character');
    addActivity(userId, 'market_list', `Listed ${rows.length === 1 ? names[0] : `${rows.length} characters`} on the market (${hours}h, fee ${fee.toLocaleString()} Yen).`, { listingIds: out });
    return out;
  });
  events.emit('change', { type: 'market', listingIds: created });
  return { listingIds: created, count: created.length, fee, hours };
}

function makeMarketOffer(userId, input) {
  settleMarket();
  const listingId = Number(input?.listingId);
  const offer = cleanMarketAmounts(input);
  const value = marketValue(offer.yen, offer.en, offer.ken);
  if (value <= 0) throw marketFail('Enter at least one currency amount.');
  const message = String(input?.message || '').trim().slice(0, 140);
  const listing = db.prepare('SELECT * FROM market_listings WHERE id = ?').get(listingId);
  if (!listing) throw marketFail('Listing not found.', 'NOT_FOUND');
  if (listing.status !== 'open' || listing.ends_at <= now()) throw marketFail('This listing has ended.', 'EXPIRED');
  if (listing.seller_id === userId) throw marketFail('You cannot make an offer on your own listing.');
  const user = getUser(userId);
  if (!user) throw marketFail('Player not found.', 'NOT_FOUND');
  if (user.yen < offer.yen || user.en < offer.en || user.ken < offer.ken) {
    throw marketFail('You do not have enough funds to place this offer.', 'INSUFFICIENT_FUNDS');
  }
  const characterName = getCharacter(listing.character_id)?.name_full || 'a character';

  const out = tx(() => {
    const previous = db.prepare("SELECT * FROM market_offers WHERE listing_id = ? AND buyer_id = ? AND status = 'pending'").get(listingId, userId);
    if (previous) refundMarketOffer(previous, 'market_offer_replace');
    for (const currency of ['yen', 'en', 'ken']) {
      if (offer[currency] > 0) spendCurrency(userId, currency, offer[currency], 'market_offer_escrow', { listingId });
    }
    const stamp = now();
    const info = db.prepare(`
      INSERT INTO market_offers (listing_id, buyer_id, yen, en, ken, message, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(listingId, userId, offer.yen, offer.en, offer.ken, message || null, stamp, stamp);
    addActivity(userId, 'market_offer', `Offered on ${characterName}.`, { listingId, offerId: Number(info.lastInsertRowid) });
    const buyer = getUser(userId);
    notify(listing.seller_id, `${buyer?.display_name || buyer?.username || 'A player'} made an offer on ${characterName}.`, 'info');
    return { offerId: Number(info.lastInsertRowid), replaced: Boolean(previous) };
  });
  events.emit('change', { type: 'market_offer', listingId });
  return out;
}

function acceptMarketOffer(userId, offerId) {
  settleMarket();
  const out = tx(() => {
    const offer = db.prepare('SELECT * FROM market_offers WHERE id = ?').get(offerId);
    if (!offer) throw marketFail('Offer not found.', 'NOT_FOUND');
    const listing = db.prepare('SELECT * FROM market_listings WHERE id = ?').get(offer.listing_id);
    if (!listing || listing.seller_id !== userId) throw marketFail('Offer not found.', 'NOT_FOUND');
    if (listing.status !== 'open' || listing.ends_at <= now()) throw marketFail('This listing has ended.', 'EXPIRED');
    if (offer.status !== 'pending') throw marketFail('This offer is no longer active.');
    const roster = db.prepare('SELECT * FROM roster WHERE id = ? AND user_id = ?').get(listing.roster_id, userId);
    if (!roster || roster.status !== 'active') throw marketFail('The listed character is no longer available.');
    const busy = db.prepare("SELECT 1 AS found FROM quests WHERE roster_id = ? AND status = 'active' UNION SELECT 1 FROM idle_work WHERE roster_id = ? AND status = 'active'").get(roster.id, roster.id);
    if (busy) throw marketFail('Recall this character from work before selling.');
    const buyer = getUser(offer.buyer_id);
    if (!buyer) throw marketFail('The buyer account no longer exists.');
    if (rosterCount(buyer.id) + 1 > buyer.roster_slots) throw marketFail('The buyer\'s roster is full.', 'ROSTER_FULL');

    for (const currency of ['yen', 'en', 'ken']) {
      if (offer[currency] > 0) addCurrency(userId, currency, offer[currency], 'market_sale', { listingId: listing.id, offerId: offer.id });
    }
    db.prepare('UPDATE roster SET user_id = ? WHERE id = ?').run(buyer.id, roster.id);
    db.prepare("UPDATE market_offers SET status = 'accepted', updated_at = ? WHERE id = ?").run(now(), offer.id);
    db.prepare("UPDATE market_listings SET status = 'sold', buyer_id = ?, offer_id = ?, settled_at = ? WHERE id = ?").run(buyer.id, offer.id, now(), listing.id);
    const characterName = getCharacter(listing.character_id)?.name_full || 'Character';
    const others = db.prepare("SELECT * FROM market_offers WHERE listing_id = ? AND status = 'pending'").all(listing.id);
    for (const row of others) {
      refundMarketOffer(row, 'market_offer_lost');
      notify(row.buyer_id, `Another offer was accepted for ${characterName}. Your escrow was refunded.`, 'info');
    }
    addActivity(userId, 'market_sale', `Sold ${characterName} on the market.`, { listingId: listing.id, offerId: offer.id });
    addActivity(buyer.id, 'market_buy', `Bought ${characterName} on the market.`, { listingId: listing.id, offerId: offer.id });
    notify(buyer.id, `Your offer for ${characterName} was accepted!`, 'success');
    return { listingId: listing.id, characterName, buyerId: buyer.id };
  });
  events.emit('change', { type: 'market_sale', listingId: out.listingId });
  return out;
}

function rejectMarketOffer(userId, offerId) {
  settleMarket();
  const out = tx(() => {
    const offer = db.prepare('SELECT * FROM market_offers WHERE id = ?').get(offerId);
    if (!offer) throw marketFail('Offer not found.', 'NOT_FOUND');
    const listing = db.prepare('SELECT * FROM market_listings WHERE id = ?').get(offer.listing_id);
    if (!listing || listing.seller_id !== userId) throw marketFail('Offer not found.', 'NOT_FOUND');
    if (offer.status !== 'pending') throw marketFail('This offer is no longer active.');
    refundMarketOffer(offer, 'market_offer_rejected', 'rejected');
    const characterName = getCharacter(listing.character_id)?.name_full || 'a character';
    notify(offer.buyer_id, `Your offer for ${characterName} was declined. Your escrow was refunded.`, 'info');
    addActivity(userId, 'market_reject', `Declined an offer for ${characterName}.`, { listingId: listing.id, offerId: offer.id });
    return { offerId: offer.id, listingId: listing.id };
  });
  events.emit('change', { type: 'market_offer', listingId: out.listingId });
  return out;
}

function withdrawMarketOffer(userId, offerId) {
  const out = tx(() => {
    const offer = db.prepare('SELECT * FROM market_offers WHERE id = ? AND buyer_id = ?').get(offerId, userId);
    if (!offer) throw marketFail('Offer not found.', 'NOT_FOUND');
    if (offer.status !== 'pending') throw marketFail('This offer is no longer active.');
    refundMarketOffer(offer, 'market_offer_withdrawn');
    const listing = db.prepare('SELECT * FROM market_listings WHERE id = ?').get(offer.listing_id);
    if (listing) {
      addActivity(userId, 'market_withdraw', `Withdrew an offer on ${getCharacter(listing.character_id)?.name_full || 'a character'}.`, { listingId: listing.id, offerId: offer.id });
      notify(listing.seller_id, `An offer on your listing was withdrawn.`, 'info');
    }
    return { offerId: offer.id, listingId: offer.listing_id };
  });
  events.emit('change', { type: 'market_offer', listingId: out.listingId });
  return out;
}

function cancelMarketListing(userId, listingId) {
  settleMarket();
  const out = tx(() => {
    const listing = db.prepare('SELECT * FROM market_listings WHERE id = ? AND seller_id = ?').get(listingId, userId);
    if (!listing) throw marketFail('Listing not found.', 'NOT_FOUND');
    if (listing.status !== 'open') throw marketFail('This listing is already closed.');
    db.prepare("UPDATE market_listings SET status = 'cancelled', settled_at = ? WHERE id = ?").run(now(), listing.id);
    closePendingOffers(listing.id, 'market_offer_cancelled');
    const characterName = getCharacter(listing.character_id)?.name_full || 'character';
    addActivity(userId, 'market_cancel', `Cancelled market listing: ${characterName}.`, { listingId: listing.id });
    return { listingId: listing.id };
  });
  events.emit('change', { type: 'market', listingId: out.listingId });
  return out;
}

function retireLegacyRaffles() {
  const result = db.prepare("UPDATE raffles SET status = 'expired', settled_at = ? WHERE status = 'active'").run(now());
  if (result.changes) events.emit('change', { type: 'raffle', retired: result.changes });
  return result.changes;
}

function claimDailyLogin(userId) {
  const state = ensureDaily(userId);
  const today = utcDay();
  if (state.last_login_day === today) {
    const error = new Error('Daily login already claimed today.');
    error.code = 'ALREADY_CLAIMED';
    throw error;
  }
  const yesterday = utcDay(now() - 24 * 60 * 60 * 1000);
  const streak = state.last_login_day === yesterday ? (state.login_streak || 0) + 1 : 1;
  const dailyRewards = config.get().rewards.daily;
  const cycle = ((streak - 1) % dailyRewards.length) + 1;
  const reward = dailyRewards[cycle - 1];
  db.prepare('UPDATE daily_state SET last_login_day = ?, login_streak = ? WHERE user_id = ?').run(today, streak, userId);
  if (reward.yen) addCurrency(userId, 'yen', reward.yen, 'daily_login');
  if (reward.en) addCurrency(userId, 'en', reward.en, 'daily_login');
  if (reward.ken) addCurrency(userId, 'ken', reward.ken, 'daily_login');
  addActivity(userId, 'daily', `Daily protocol secured: day ${streak} streak.`, { cycle, reward });
  events.emit('change', { type: 'user', userId });
  return { streak, cycle, reward };
}

function claimWeekly(userId) {
  const state = ensureDaily(userId);
  const week = utcWeekStart();
  if (state.last_weekly_week === week) {
    const error = new Error('Weekly supply already claimed this week.');
    error.code = 'ALREADY_CLAIMED';
    throw error;
  }
  const weeklyReward = config.get().rewards.weekly;
  tx(() => {
    db.prepare('UPDATE daily_state SET last_weekly_week = ? WHERE user_id = ?').run(week, userId);
    if (weeklyReward.yen) addCurrency(userId, 'yen', weeklyReward.yen, 'weekly_supply');
    if (weeklyReward.en) addCurrency(userId, 'en', weeklyReward.en, 'weekly_supply');
    if (weeklyReward.ken) addCurrency(userId, 'ken', weeklyReward.ken, 'weekly_supply');
    addActivity(userId, 'weekly', 'Weekly supply secured.', { week, reward: weeklyReward });
  });
  events.emit('change', { type: 'user', userId });
  return { week, reward: weeklyReward };
}

function startScheduler() {
  if (scheduler) return;
  ensureBanners();
  ensureAuctions();
  retireLegacyRaffles();
  scheduler = setInterval(() => {
    try {
      ensureBanners();
      ensureAuctions();
      settleMarket();
      for (const row of db.prepare('SELECT id FROM users').all()) {
        try {
          processUpkeep(row.id);
        } catch (error) {
          console.error('Upkeep error:', error);
        }
      }
      events.emit('change', { type: 'tick', at: now() });
    } catch (error) {
      console.error('Scheduler error:', error);
    }
  }, 30 * 1000);
  scheduler.unref?.();
}

function stopScheduler() {
  if (scheduler) clearInterval(scheduler);
  scheduler = null;
}

// Daily time series for the dashboard graphs (last N days, UTC day buckets).
function getHistory(userId, days = 30) {
  const DAY = 86400000;
  const count = Math.max(7, Math.min(90, Number(days) || 30));
  const today = Math.floor(now() / DAY) * DAY;
  const dayStarts = [];
  for (let i = count - 1; i >= 0; i--) dayStarts.push(today - i * DAY);
  const dayEnds = dayStarts.map((start) => start + DAY);

  const user = getUser(userId);
  const series = {
    yen: [], en: [], ken: [],
    legendary: [], epic: [], rare: [], common: [],
    total: [], summons: [], quests: []
  };

  // Currency balances reconstructed from transactions (balance at each day end).
  for (const currency of ['yen', 'en', 'ken']) {
    const rows = db.prepare(
      'SELECT amount, created_at FROM transactions WHERE user_id = ? AND currency = ? ORDER BY created_at'
    ).all(userId, currency);
    let total = 0;
    for (const row of rows) total += row.amount;
    let balance = Number(user ? user[currency] : 0) - total;
    let index = 0;
    for (const endMs of dayEnds) {
      while (index < rows.length && rows[index].created_at < endMs) {
        balance += rows[index].amount;
        index += 1;
      }
      series[currency].push(Math.round(balance));
    }
  }

  // Collection growth per rarity (cumulative acquisitions per day end).
  const rosterRows = db.prepare('SELECT rarity, acquired_at FROM roster WHERE user_id = ?').all(userId);
  const raritySeries = {};
  for (const rarity of ['Legendary', 'Epic', 'Rare', 'Common']) {
    const stamps = rosterRows.filter((row) => row.rarity === rarity).map((row) => row.acquired_at).sort((a, b) => a - b);
    const out = [];
    let index = 0;
    for (const endMs of dayEnds) {
      while (index < stamps.length && stamps[index] < endMs) index += 1;
      out.push(index);
    }
    raritySeries[rarity] = out;
    series[rarity.toLowerCase()] = out;
  }
  series.total = dayStarts.map((_, i) =>
    raritySeries.Legendary[i] + raritySeries.Epic[i] + raritySeries.Rare[i] + raritySeries.Common[i]
  );

  // Cumulative counters: summons pulled and quests cleared.
  const cumulative = (sql, ...params) => {
    const stamps = db.prepare(sql).all(...params).map((row) => row.created_at).sort((a, b) => a - b);
    const out = [];
    let index = 0;
    for (const endMs of dayEnds) {
      while (index < stamps.length && stamps[index] < endMs) index += 1;
      out.push(index);
    }
    return out;
  };
  series.summons = cumulative('SELECT created_at FROM summon_log WHERE user_id = ?', userId);
  series.quests = cumulative("SELECT created_at FROM transactions WHERE user_id = ? AND reason = 'quest_reward'", userId);

  return { serverTime: now(), days: dayStarts, series };
}

module.exports = {
  events,
  RARITIES,
  get RARITY() { return config.get().rarity; },
  get TIERS() { return config.tiers(); },
  get BANNER_COST() { return config.bannerCost(); },
  BANNER_SLOTS,
  get BANNER_PITY() { return config.bannerPity(); },
  refreshPools,
  ensurePools,
  randomRarity,
  randomCharacterForRarity,
  randomTopCharacter,
  getCharacter,
  getAnime,
  characterPublic,
  rosterPublic,
  getRoster,
  getRosterRows,
  getRosterStats,
  getDaily,
  getBanners,
  getAuctions,
  getMarket,
  listMarketCharacters,
  makeMarketOffer,
  acceptMarketOffer,
  rejectMarketOffer,
  withdrawMarketOffer,
  cancelMarketListing,
  settleMarket,
  getRaffle,
  getActiveQuests,
  getIdleWork,
  getNotifications,
  getActivity,
  getPity,
  getBootstrap,
  processUpkeep,
  peekUpkeepReceipt,
  ackUpkeepReceipt,
  getWishlist,
  toggleWishlist,
  isWishlisted,
  getDashboard,
  getHistory,
  getPlayers,
  exchangePreview,
  exchangeTarget,
  rosterCount,
  addCurrency,
  spendCurrency,
  grantUserExp,
  addRosterExp,
  addCharacterToRoster,
  applyDecay,
  levelProgress,
  rosterPower,
  rosterCombatStats,
  sellValue,
  ensureBanners,
  createBanner,
  promoteQueuedBanner,
  ensureAuctions,
  retireLegacyRaffles,
  settleExpiredAuctions,
  claimDailyLogin,
  claimWeekly,
  startScheduler,
  stopScheduler,
  crypto
};
