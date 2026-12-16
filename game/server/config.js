'use strict';

// Central, server-authoritative game configuration.
//
// Every tunable number in the game (daily / weekly rewards, summon prices and
// odds, need drain rates, work rewards, arcade payouts, market fees, ...) lives
// here, backed by a single JSON row in the `settings` table and editable from
// the moderation console's "Game Settings" page.
//
// `get()` returns a cached, fully-normalised object so hot paths (decay, market
// fee lookups, ...) stay cheap. `update()` / `reset()` invalidate the cache.

const { db, getSetting, setSetting } = require('./db');

const KEY = 'game_config';
const RARITIES = ['Common', 'Rare', 'Epic', 'Legendary'];
const TIER_IDS = ['cadet', 'specops', 'shadow', 'sovereign'];
const QUEST_KEYS = ['easy', 'normal', 'hard', 'extreme'];
const TRIVIA_KEYS = ['easy', 'medium', 'hard'];
const IDLE_KEYS = ['1', '4', '8'];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function defaults() {
  return {
    rewards: {
      daily: [
        { day: 1, yen: 1000, en: 0, ken: 0 },
        { day: 2, yen: 5000, en: 0, ken: 0 },
        { day: 3, yen: 8000, en: 0, ken: 0 },
        { day: 4, yen: 10000, en: 0, ken: 0 },
        { day: 5, yen: 20000, en: 0, ken: 0 },
        { day: 6, yen: 30000, en: 0, ken: 0 },
        { day: 7, yen: 25000, en: 0, ken: 1 }
      ],
      weekly: { yen: 50000, en: 0, ken: 1 }
    },
    summon: {
      tiers: [
        {
          id: 'cadet', name: 'Spark Pull', code: 'T1', currency: 'yen', cost: 10000, cooldownMin: 10,
          weights: { Common: 90, Rare: 10, Epic: 0, Legendary: 0 }
        },
        {
          id: 'specops', name: 'Surge Pull', code: 'T2', currency: 'yen', cost: 50000, cooldownMin: 120,
          weights: { Common: 55, Rare: 41, Epic: 4, Legendary: 0 }
        },
        {
          id: 'shadow', name: 'Phantom Pull', code: 'T3', currency: 'yen', cost: 200000, cooldownMin: 360,
          weights: { Common: 0, Rare: 80, Epic: 16, Legendary: 4 }
        },
        {
          id: 'sovereign', name: 'Omni Pull', code: 'T4', currency: 'yen', cost: 1000000, cooldownMin: 1440,
          weights: { Common: 0, Rare: 0, Epic: 80, Legendary: 20 }
        }
      ],
      banner: {
        singleCost: 1,
        tenCost: 10,
        softLimit: 90,
        hardLimit: 90,
        featuredChance: 50,
        rates: { Common: 50, Rare: 35, Epic: 15, Legendary: 0 },
        tenPullGuarantee: true
      }
    },
    needs: {
      hungerHours: 120,
      energyHours: 42,
      lowThreshold: 35,
      highThreshold: 70,
      trustZeroPerHour: 5,
      trustLowPerHour: 1.5,
      trustHighPerHour: 2,
      trustMidPerHour: 0.3,
      restMinutes: 120,
      restEnergy: 35,
      restTrust: 8,
      feedRestore: 50,
      feedTrust: 10,
      upkeepTrustLoss: 22
    },
    rarity: {
      Common: { label: 'Common', color: '#9ca3af', tier: 1, feed: 100, upkeep: 100, sell: 900, basePower: 320, needMult: 1 },
      Rare: { label: 'Rare', color: '#4cd7f6', tier: 2, feed: 300, upkeep: 300, sell: 3200, basePower: 900, needMult: 1.1 },
      Epic: { label: 'Epic', color: '#c084fc', tier: 3, feed: 900, upkeep: 900, sell: 11000, basePower: 2400, needMult: 1.25 },
      Legendary: { label: 'Legendary', color: '#ffb95f', tier: 4, feed: 2400, upkeep: 2400, sell: 42000, basePower: 7200, needMult: 1.45 }
    },
    work: {
      quests: {
        easy: { durationMin: 15, energy: 10, reward: 300, exp: 35, chance: 82 },
        normal: { durationMin: 60, energy: 20, reward: 1400, exp: 110, chance: 72 },
        hard: { durationMin: 240, energy: 35, reward: 6000, exp: 340, chance: 60 },
        extreme: { durationMin: 480, energy: 50, reward: 15000, exp: 800, chance: 48 }
      },
      idle: {
        1: { label: '1 hour shift', durationMin: 60, energy: 8, yen: 500, exp: 20 },
        4: { label: '4 hour shift', durationMin: 240, energy: 24, yen: 2100, exp: 90 },
        8: { label: '8 hour shift', durationMin: 480, energy: 40, yen: 4500, exp: 210 }
      },
      caps: { quests: 5, idle: 5 },
      consolationPct: 12,
      rarityChanceBonus: 3,
      idleRarityBonus: { Common: 0, Rare: 25, Epic: 60, Legendary: 120 },
      minChance: 20,
      maxChance: 96
    },
    arcade: {
      trivia: {
        easy: { yen: 1200, exp: 25, cooldownSec: 180 },
        medium: { yen: 3500, exp: 60, cooldownSec: 480 },
        hard: { yen: 7000, exp: 150, cooldownSec: 900 }
      },
      guess: { cooldownSec: 360, yen: 3000, exp: 45, sessionMin: 10, minFavourites: 20 },
      reflex: { cooldownSec: 240, durationSec: 45, targets: 8, maxYen: 2500, baseYen: 500, perHitYen: 250, exp: 40 },
      gamble: { minBet: 100, maxBet: 1000000, diceMultiplier: 5, coinMultiplier: 1.9 },
      marathon: {
        rounds: 10, cooldownMin: 30, sessionMin: 45,
        correctYen: 600, wrongYen: 250, perfectYen: 1500,
        expPerCorrect: 12, expFinisher: 30
      },
      multiplayer: {
        roundMs: 20000, revealMs: 6000, maxPlayers: 8, minRounds: 3, maxRounds: 15, lives: 3,
        maxAnte: 1000000, lobbyTtlMin: 90, stalePlayerMin: 5, rewardCooldownMin: 20,
        winnerYen: 4000, winnerExp: 120, participantYen: 1000, participantExp: 40
      }
    },
    market: {
      feeBases: { Common: 500, Rare: 1200, Epic: 3000, Legendary: 8000 },
      feePercent: 2,
      hourStepFee: 150,
      minFee: 500,
      hourOptions: [24, 30, 36, 42, 48],
      hourStepHours: 6,
      maxBatch: 10,
      maxPrice: { yen: 5000000, en: 0, ken: 50 },
      kenRate: 100000,
      auctionStart: { Common: 2500, Rare: 12000, Epic: 45000, Legendary: 160000 }
    }
  };
}

function num(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function int(value, fallback, min, max) {
  return Math.round(num(value, fallback, min, max));
}

function bool(value, fallback) {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 1 || value === '1' || value === 'true';
}

function text(value, fallback, maxLength) {
  const out = String(value === undefined || value === null ? fallback : value).trim();
  return (out || String(fallback)).slice(0, maxLength);
}

function weights(raw, fallback) {
  const out = {};
  for (const rarity of RARITIES) {
    out[rarity] = num(raw?.[rarity], fallback[rarity], 0, 100);
  }
  return out;
}

function normalize(raw) {
  const d = defaults();
  const src = raw && typeof raw === 'object' ? raw : {};

  // --- rewards ---
  const srcDaily = Array.isArray(src.rewards?.daily) ? src.rewards.daily : [];
  const daily = d.rewards.daily.map((def, index) => {
    const row = srcDaily[index] || {};
    return {
      day: index + 1,
      yen: int(row.yen, def.yen, 0, 1e9),
      en: int(row.en, def.en, 0, 1e7),
      ken: int(row.ken, def.ken, 0, 1e6)
    };
  });
  const srcWeekly = src.rewards?.weekly || {};
  const weekly = {
    yen: int(srcWeekly.yen, d.rewards.weekly.yen, 0, 1e9),
    en: int(srcWeekly.en, d.rewards.weekly.en, 0, 1e7),
    ken: int(srcWeekly.ken, d.rewards.weekly.ken, 0, 1e6)
  };

  // --- summon ---
  const srcTiers = Array.isArray(src.summon?.tiers) ? src.summon.tiers : [];
  const tiers = d.summon.tiers.map((def, index) => {
    const row = srcTiers.find((item) => item && item.id === def.id) || srcTiers[index] || {};
    return {
      id: def.id,
      code: def.code,
      currency: 'yen',
      name: text(row.name, def.name, 40),
      cost: int(row.cost, def.cost, 0, 1e12),
      cooldownMin: num(row.cooldownMin, def.cooldownMin, 0, 525600),
      weights: weights(row.weights, def.weights)
    };
  });
  const b = src.summon?.banner || {};
  const bd = d.summon.banner;
  const banner = {
    singleCost: int(b.singleCost, bd.singleCost, 0, 1e6),
    tenCost: int(b.tenCost, bd.tenCost, 0, 1e6),
    softLimit: int(b.softLimit, bd.softLimit, 1, 100000),
    hardLimit: int(b.hardLimit, bd.hardLimit, 1, 100000),
    featuredChance: num(b.featuredChance, bd.featuredChance, 0, 100),
    rates: weights(b.rates, bd.rates),
    tenPullGuarantee: bool(b.tenPullGuarantee, bd.tenPullGuarantee)
  };

  // --- needs ---
  const sn = src.needs || {};
  const nd = d.needs;
  const needs = {
    hungerHours: num(sn.hungerHours, nd.hungerHours, 0.5, 100000),
    energyHours: num(sn.energyHours, nd.energyHours, 0.5, 100000),
    lowThreshold: num(sn.lowThreshold, nd.lowThreshold, 0, 100),
    highThreshold: num(sn.highThreshold, nd.highThreshold, 0, 100),
    trustZeroPerHour: num(sn.trustZeroPerHour, nd.trustZeroPerHour, 0, 100),
    trustLowPerHour: num(sn.trustLowPerHour, nd.trustLowPerHour, 0, 100),
    trustHighPerHour: num(sn.trustHighPerHour, nd.trustHighPerHour, 0, 100),
    trustMidPerHour: num(sn.trustMidPerHour, nd.trustMidPerHour, 0, 100),
    restMinutes: num(sn.restMinutes, nd.restMinutes, 1, 100000),
    restEnergy: num(sn.restEnergy, nd.restEnergy, 0, 100),
    restTrust: num(sn.restTrust, nd.restTrust, 0, 100),
    feedRestore: num(sn.feedRestore, nd.feedRestore, 1, 100),
    feedTrust: num(sn.feedTrust, nd.feedTrust, 0, 100),
    upkeepTrustLoss: num(sn.upkeepTrustLoss, nd.upkeepTrustLoss, 0, 100)
  };

  // --- rarity ---
  const rarity = {};
  for (const name of RARITIES) {
    const def = d.rarity[name];
    const row = src.rarity?.[name] || {};
    rarity[name] = {
      label: def.label,
      color: def.color,
      tier: def.tier,
      feed: int(row.feed, def.feed, 0, 1e9),
      upkeep: int(row.upkeep, def.upkeep, 0, 1e9),
      sell: int(row.sell, def.sell, 0, 1e9),
      basePower: int(row.basePower, def.basePower, 0, 1e9),
      needMult: num(row.needMult, def.needMult, 0, 100)
    };
  }

  // --- work ---
  const sw = src.work || {};
  const quests = {};
  for (const key of QUEST_KEYS) {
    const def = d.work.quests[key];
    const row = sw.quests?.[key] || {};
    quests[key] = {
      durationMin: num(row.durationMin, def.durationMin, 0.1, 1000000),
      energy: int(row.energy, def.energy, 0, 100),
      reward: int(row.reward, def.reward, 0, 1e9),
      exp: int(row.exp, def.exp, 0, 1e9),
      chance: num(row.chance, def.chance, 0, 100)
    };
  }
  const idle = {};
  for (const key of IDLE_KEYS) {
    const def = d.work.idle[key];
    const row = sw.idle?.[key] || {};
    idle[key] = {
      label: text(row.label, def.label, 40),
      durationMin: num(row.durationMin, def.durationMin, 0.1, 1000000),
      energy: int(row.energy, def.energy, 0, 100),
      yen: int(row.yen, def.yen, 0, 1e9),
      exp: int(row.exp, def.exp, 0, 1e9)
    };
  }
  const minChance = num(sw.minChance, d.work.minChance, 0, 100);
  const maxChance = Math.max(minChance, num(sw.maxChance, d.work.maxChance, 0, 100));
  const work = {
    quests,
    idle,
    caps: {
      quests: int(sw.caps?.quests, d.work.caps.quests, 1, 100),
      idle: int(sw.caps?.idle, d.work.caps.idle, 1, 100)
    },
    consolationPct: num(sw.consolationPct, d.work.consolationPct, 0, 100),
    rarityChanceBonus: num(sw.rarityChanceBonus, d.work.rarityChanceBonus, 0, 100),
    idleRarityBonus: {
      Common: num(sw.idleRarityBonus?.Common, d.work.idleRarityBonus.Common, 0, 1000),
      Rare: num(sw.idleRarityBonus?.Rare, d.work.idleRarityBonus.Rare, 0, 1000),
      Epic: num(sw.idleRarityBonus?.Epic, d.work.idleRarityBonus.Epic, 0, 1000),
      Legendary: num(sw.idleRarityBonus?.Legendary, d.work.idleRarityBonus.Legendary, 0, 1000)
    },
    minChance,
    maxChance
  };

  // --- arcade ---
  const sa = src.arcade || {};
  const ad = d.arcade;
  const trivia = {};
  for (const key of TRIVIA_KEYS) {
    const def = ad.trivia[key];
    const row = sa.trivia?.[key] || {};
    trivia[key] = {
      yen: int(row.yen, def.yen, 0, 1e9),
      exp: int(row.exp, def.exp, 0, 1e9),
      cooldownSec: num(row.cooldownSec, def.cooldownSec, 0, 2592000)
    };
  }
  const sg = sa.guess || {};
  const guess = {
    cooldownSec: num(sg.cooldownSec, ad.guess.cooldownSec, 0, 2592000),
    yen: int(sg.yen, ad.guess.yen, 0, 1e9),
    exp: int(sg.exp, ad.guess.exp, 0, 1e9),
    sessionMin: num(sg.sessionMin, ad.guess.sessionMin, 0.5, 1440),
    minFavourites: int(sg.minFavourites, ad.guess.minFavourites, 0, 1e6)
  };
  const sr = sa.reflex || {};
  const reflex = {
    cooldownSec: num(sr.cooldownSec, ad.reflex.cooldownSec, 0, 2592000),
    durationSec: num(sr.durationSec, ad.reflex.durationSec, 3, 3600),
    targets: int(sr.targets, ad.reflex.targets, 1, 100),
    maxYen: int(sr.maxYen, ad.reflex.maxYen, 0, 1e9),
    baseYen: int(sr.baseYen, ad.reflex.baseYen, 0, 1e9),
    perHitYen: int(sr.perHitYen, ad.reflex.perHitYen, 0, 1e9),
    exp: int(sr.exp, ad.reflex.exp, 0, 1e9)
  };
  const sga = sa.gamble || {};
  const gamble = {
    minBet: int(sga.minBet, ad.gamble.minBet, 1, 1e9),
    maxBet: int(sga.maxBet, ad.gamble.maxBet, 1, 1e12),
    diceMultiplier: num(sga.diceMultiplier, ad.gamble.diceMultiplier, 0, 1000),
    coinMultiplier: num(sga.coinMultiplier, ad.gamble.coinMultiplier, 0, 1000)
  };
  if (gamble.maxBet < gamble.minBet) gamble.maxBet = gamble.minBet;
  const sm = sa.marathon || {};
  const marathon = {
    rounds: int(sm.rounds, ad.marathon.rounds, 1, 100),
    cooldownMin: num(sm.cooldownMin, ad.marathon.cooldownMin, 0, 525600),
    sessionMin: num(sm.sessionMin, ad.marathon.sessionMin, 0.5, 1440),
    correctYen: int(sm.correctYen, ad.marathon.correctYen, 0, 1e9),
    wrongYen: int(sm.wrongYen, ad.marathon.wrongYen, 0, 1e9),
    perfectYen: int(sm.perfectYen, ad.marathon.perfectYen, 0, 1e9),
    expPerCorrect: int(sm.expPerCorrect, ad.marathon.expPerCorrect, 0, 1e9),
    expFinisher: int(sm.expFinisher, ad.marathon.expFinisher, 0, 1e9)
  };
  const sp = sa.multiplayer || {};
  const minRounds = int(sp.minRounds, ad.multiplayer.minRounds, 1, 100);
  const maxRounds = Math.max(minRounds, int(sp.maxRounds, ad.multiplayer.maxRounds, 1, 100));
  const multiplayer = {
    roundMs: int(sp.roundMs, ad.multiplayer.roundMs, 3000, 600000),
    revealMs: int(sp.revealMs, ad.multiplayer.revealMs, 0, 60000),
    maxPlayers: int(sp.maxPlayers, ad.multiplayer.maxPlayers, 2, 32),
    minRounds,
    maxRounds,
    lives: int(sp.lives, ad.multiplayer.lives, 1, 20),
    maxAnte: int(sp.maxAnte, ad.multiplayer.maxAnte, 0, 1e12),
    lobbyTtlMin: num(sp.lobbyTtlMin, ad.multiplayer.lobbyTtlMin, 1, 10080),
    stalePlayerMin: num(sp.stalePlayerMin, ad.multiplayer.stalePlayerMin, 0.5, 1440),
    rewardCooldownMin: num(sp.rewardCooldownMin, ad.multiplayer.rewardCooldownMin, 0, 10080),
    winnerYen: int(sp.winnerYen, ad.multiplayer.winnerYen, 0, 1e9),
    winnerExp: int(sp.winnerExp, ad.multiplayer.winnerExp, 0, 1e9),
    participantYen: int(sp.participantYen, ad.multiplayer.participantYen, 0, 1e9),
    participantExp: int(sp.participantExp, ad.multiplayer.participantExp, 0, 1e9)
  };

  // --- market ---
  const sk = src.market || {};
  const md = d.market;
  const priceOf = (rawMap, defMap, max) => {
    const out = {};
    for (const rarity of RARITIES) out[rarity] = int(rawMap?.[rarity], defMap[rarity], 0, max);
    return out;
  };
  let hourOptions = Array.isArray(sk.hourOptions)
    ? [...new Set(sk.hourOptions.filter((v) => Number(v) > 0).map((v) => int(v, 0, 1, 720)))].sort((x, y) => x - y)
    : [];
  if (!hourOptions.length) hourOptions = d.market.hourOptions.slice();
  const market = {
    feeBases: priceOf(sk.feeBases, md.feeBases, 1e9),
    feePercent: num(sk.feePercent, md.feePercent, 0, 100),
    hourStepFee: int(sk.hourStepFee, md.hourStepFee, 0, 1e9),
    minFee: int(sk.minFee, md.minFee, 0, 1e9),
    hourOptions,
    hourStepHours: num(sk.hourStepHours, md.hourStepHours, 1, 720),
    maxBatch: int(sk.maxBatch, md.maxBatch, 1, 200),
    maxPrice: {
      yen: int(sk.maxPrice?.yen, md.maxPrice.yen, 0, 1e12),
      en: int(sk.maxPrice?.en, md.maxPrice.en, 0, 1e12),
      ken: int(sk.maxPrice?.ken, md.maxPrice.ken, 0, 1e12)
    },
    kenRate: int(sk.kenRate, md.kenRate, 1, 1e12),
    auctionStart: priceOf(sk.auctionStart, md.auctionStart, 1e9)
  };

  return {
    rewards: { daily, weekly },
    summon: { tiers, banner },
    needs,
    rarity,
    work,
    arcade: { trivia, guess, reflex, gamble, marathon, multiplayer },
    market
  };
}

function deepMerge(base, patch) {
  if (Array.isArray(base) || Array.isArray(patch)) return patch === undefined ? base : patch;
  if (base && typeof base === 'object' && patch && typeof patch === 'object') {
    const out = { ...base };
    for (const key of Object.keys(patch)) {
      out[key] = key in base ? deepMerge(base[key], patch[key]) : patch[key];
    }
    return out;
  }
  return patch === undefined ? base : patch;
}

let cache = null;

function get() {
  if (cache) return cache;
  let stored = {};
  try {
    stored = JSON.parse(getSetting(KEY, '') || '{}') || {};
  } catch (_) {
    stored = {};
  }
  cache = normalize(stored);
  return cache;
}

function update(patch = {}) {
  const merged = deepMerge(clone(get()), clone(patch || {}));
  const next = normalize(merged);
  setSetting(KEY, JSON.stringify(next));
  cache = next;
  return get();
}

function reset() {
  const next = normalize(defaults());
  setSetting(KEY, JSON.stringify(next));
  cache = next;
  return get();
}

function invalidate() {
  cache = null;
}

// --- helpers for consumers -------------------------------------------------

function tiers() {
  return get().summon.tiers.map((tier) => {
    const parts = RARITIES.filter((rarity) => tier.weights[rarity] > 0)
      .map((rarity) => `${tier.weights[rarity]}% ${rarity}`);
    return {
      id: tier.id,
      name: tier.name,
      code: tier.code,
      currency: tier.currency,
      cost: tier.cost,
      cooldown: Math.round(tier.cooldownMin * 60000),
      weights: { ...tier.weights },
      description: parts.join(' / ') || 'No odds configured'
    };
  });
}

function bannerCost() {
  const b = get().summon.banner;
  return { ken: { single: b.singleCost, ten: b.tenCost } };
}

function bannerPity() {
  const b = get().summon.banner;
  return { softLimit: b.softLimit, hardLimit: b.hardLimit };
}

function calls() {
  const out = {};
  const quests = get().work.quests;
  for (const key of QUEST_KEYS) {
    const row = quests[key];
    out[key] = {
      duration: Math.round(row.durationMin * 60000),
      energy: row.energy,
      reward: row.reward,
      exp: row.exp,
      chance: row.chance
    };
  }
  return out;
}

function idle() {
  const out = {};
  const shifts = get().work.idle;
  for (const key of IDLE_KEYS) {
    const row = shifts[key];
    out[key] = {
      duration: Math.round(row.durationMin * 60000),
      energy: row.energy,
      yen: row.yen,
      exp: row.exp,
      label: row.label
    };
  }
  return out;
}

function caps() {
  const c = get().work.caps;
  return { quests: c.quests, idle: c.idle };
}

function adminPayload() {
  return { settings: clone(get()), defaults: defaults() };
}

module.exports = {
  KEY,
  RARITIES,
  defaults,
  get,
  update,
  reset,
  invalidate,
  tiers,
  bannerCost,
  bannerPity,
  calls,
  idle,
  caps,
  adminPayload
};
