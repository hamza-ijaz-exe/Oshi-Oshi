'use strict';

const { db, tx, now, addActivity, notify, getUser } = require('./db');
const config = require('./config');
const {
  randomRarity,
  randomCharacterForRarity,
  addCharacterToRoster,
  rosterCount
} = require('./game');

function cooldownRemaining(lastPullAt, cooldown) {
  if (!lastPullAt) return 0;
  return Math.max(0, lastPullAt + cooldown - now());
}

function tierState(userId) {
  const cooldowns = db.prepare('SELECT * FROM pull_cooldowns WHERE user_id = ?').all(userId);
  const map = new Map(cooldowns.map((row) => [row.tier_id, row.last_pull_at]));
  return config.tiers().map((tier) => ({
    ...tier,
    cooldownRemaining: cooldownRemaining(map.get(tier.id), tier.cooldown)
  }));
}

function getBannerRow(bannerId) {
  return db.prepare('SELECT * FROM banners WHERE id = ? AND active = 1 AND ends_at > ?').get(bannerId, now());
}

function pityRow(userId, bannerId) {
  db.prepare(
    'INSERT OR IGNORE INTO banner_pity (user_id, banner_id, pulls, legendary_pity, guaranteed_featured, hard_pity) VALUES (?, ?, 0, 0, 0, 0)'
  ).run(userId, bannerId);
  return db.prepare('SELECT * FROM banner_pity WHERE user_id = ? AND banner_id = ?').get(userId, bannerId);
}

function pullTier(userId, tierId) {
  const tier = config.tiers().find((row) => row.id === tierId);
  if (!tier) {
    const error = new Error('Unknown summon tier.');
    error.code = 'NOT_FOUND';
    throw error;
  }
  const user = getUser(userId);
  if (!user) throw new Error('User not found.');
  if (rosterCount(userId) + 1 > user.roster_slots) {
    const error = new Error('Roster is full. Expand capacity first.');
    error.code = 'ROSTER_FULL';
    throw error;
  }
  const cooldown = db.prepare('SELECT * FROM pull_cooldowns WHERE user_id = ? AND tier_id = ?').get(userId, tier.id);
  const remaining = remainingFromRow(cooldown, tier.cooldown);
  if (remaining > 0) {
    const error = new Error(`This tier is cooling down for ${Math.ceil(remaining / 1000)} seconds.`);
    error.code = 'COOLDOWN';
    error.remaining = remaining;
    throw error;
  }

  return tx(() => {
    const { spendCurrency } = require('./game');
    spendCurrency(userId, tier.currency, tier.cost, `summon_${tier.id}`, { tier: tier.id });
    const rarity = randomRarity(tier.weights);
    const characterId = randomCharacterForRarity(rarity);
    if (!characterId) throw new Error('No characters available.');
    const result = addCharacterToRoster(userId, characterId, `tier_${tier.id}`, rarity);
    if (!result.ok) throw new Error(result.error);
    db.prepare(`
      INSERT INTO summon_log (user_id, banner_id, source, cost, currency, character_id, rarity, featured, created_at)
      VALUES (?, NULL, ?, ?, ?, ?, ?, 0, ?)
    `).run(userId, tier.id, tier.cost, tier.currency, characterId, rarity, now());
    db.prepare(`
      INSERT INTO pull_cooldowns (user_id, tier_id, last_pull_at) VALUES (?, ?, ?)
      ON CONFLICT(user_id, tier_id) DO UPDATE SET last_pull_at = excluded.last_pull_at
    `).run(userId, tier.id, now());
    notify(userId, `Summoned ${result.character.name_full} [${rarity}] from ${tier.name}.`, 'summon');
    addActivity(userId, 'summon', `Summoned ${result.character.name_full} [${rarity}]`, {
      tier: tier.id,
      characterId
    });
    return {
      character: result.character,
      rarity,
      rosterId: result.rosterId,
      cost: tier.cost,
      currency: tier.currency,
      cooldownRemaining: tier.cooldown
    };
  });
}

function remainingFromRow(row, cooldown) {
  return row ? Math.max(0, row.last_pull_at + cooldown - now()) : 0;
}

function pullBanner(userId, bannerId, count = 1) {
  const banner = getBannerRow(bannerId);
  if (!banner) {
    const error = new Error('This banner is not active.');
    error.code = 'NOT_FOUND';
    throw error;
  }
  const pulls = Number(count) === 10 ? 10 : 1;
  const bannerCfg = config.get().summon.banner;
  const pityCfg = config.bannerPity();
  const costs = config.bannerCost();
  const cost = (costs[banner.kind] || costs.ken)[pulls === 10 ? 'ten' : 'single'];
  const currency = banner.kind === 'ken' ? 'ken' : 'yen';
  const user = getUser(userId);
  if (!user) throw new Error('User not found.');
  if (rosterCount(userId) + pulls > user.roster_slots) {
    const error = new Error(`Roster needs ${pulls} free slot${pulls === 1 ? '' : 's'}.`);
    error.code = 'ROSTER_FULL';
    throw error;
  }

  return tx(() => {
    const { spendCurrency } = require('./game');
    spendCurrency(userId, currency, cost, 'banner_summon', { bannerId, kind: banner.kind, pulls });
    const featuredIds = JSON.parse(banner.featured_ids || '[]').map(Number);
    const pity = pityRow(userId, banner.id);
    let guaranteePending = Boolean(pity.guaranteed_featured);
    let softPity = pity.legendary_pity || 0;
    let hardPity = pity.hard_pity || 0;
    const results = [];

    const randomLegendary = () => {
      const exclude = featuredIds.length ? `AND id NOT IN (${featuredIds.map(() => '?').join(',')})` : '';
      const pool = db.prepare(
        `SELECT id FROM characters WHERE rarity = 'Legendary' ${exclude} ORDER BY RANDOM() LIMIT 1`
      ).all(...featuredIds);
      return pool[0]?.id || null;
    };

    for (let index = 0; index < pulls; index += 1) {
      let rarity;
      let characterId = null;
      let featured = false;

      if (guaranteePending) {
        // HARD PITY — armed after a lost 50/50. No rolls in here: the counter
        // just charges and the featured is guaranteed when it fills.
        hardPity += 1;
        if (hardPity >= pityCfg.hardLimit) {
          rarity = 'Legendary';
          if (featuredIds.length) {
            characterId = featuredIds[0];
            featured = true;
          } else {
            characterId = randomLegendary();
          }
          guaranteePending = false;
          softPity = 0;
          hardPity = 0;
        }
      } else {
        // SOFT PITY — no legendary exists before the counter fills. The pull
        // that fills it rolls 50/50: featured Legendary, or a random Epic.
        softPity += 1;
        if (softPity >= pityCfg.softLimit) {
          const winLegendary = Math.random() < bannerCfg.featuredChance / 100;
          if (winLegendary) {
            rarity = 'Legendary';
            characterId = featuredIds.length ? featuredIds[0] : randomLegendary();
            featured = featuredIds.length > 0;
          } else {
            rarity = 'Epic';
            characterId = randomCharacterForRarity('Epic');
            // Lost the 50/50 — hard pity arms for the guaranteed featured.
            guaranteePending = featuredIds.length > 0;
          }
          // Either way the soft counter is spent; only a featured resets hard pity.
          softPity = 0;
          if (!guaranteePending) hardPity = 0;
        }
      }

      if (!characterId) {
        // Pre-soft-pity pulls (and any empty-pool fallback) stay in the normal pool.
        rarity = randomRarity(bannerCfg.rates);
        characterId = randomCharacterForRarity(rarity);
        featured = false;
      }
      results.push({ characterId, rarity, featured });
    }

    if (pulls === 10 && bannerCfg.tenPullGuarantee && !results.some((row) => row.rarity === 'Epic' || row.rarity === 'Legendary')) {
      const replacement = randomCharacterForRarity('Epic');
      if (replacement) results[results.length - 1] = { characterId: replacement, rarity: 'Epic', featured: false };
    }

    const inserted = [];
    for (const result of results) {
      const added = addCharacterToRoster(userId, result.characterId, `banner_${banner.kind}`);
      if (!added.ok) throw new Error(added.error);
      db.prepare(`
        INSERT INTO summon_log (user_id, banner_id, source, cost, currency, character_id, rarity, featured, created_at)
        VALUES (?, ?, 'banner', ?, ?, ?, ?, ?, ?)
      `).run(
        userId,
        banner.id,
        cost,
        currency,
        result.characterId,
        result.rarity,
        result.featured ? 1 : 0,
        now()
      );
      inserted.push({
        ...result,
        rosterId: added.rosterId,
        character: added.character
      });
    }

    db.prepare(`
      UPDATE banner_pity
      SET pulls = pulls + ?, legendary_pity = ?, guaranteed_featured = ?, hard_pity = ?
      WHERE user_id = ? AND banner_id = ?
    `).run(pulls, softPity, guaranteePending ? 1 : 0, hardPity, userId, banner.id);

    notify(userId, `Banner summon complete: ${inserted.map((row) => row.character.name_full).slice(0, 3).join(', ')}${inserted.length > 3 ? '…' : ''}.`, 'summon');
    addActivity(userId, 'summon', `Pulled ${pulls} from ${banner.title}`, {
      bannerId: banner.id,
      results: inserted.map((row) => ({ id: row.character.id, rarity: row.rarity, featured: row.featured }))
    });

    return {
      bannerId: banner.id,
      count: pulls,
      cost,
      currency,
      results: inserted,
      pity: {
        pulls: (pity.pulls || 0) + pulls,
        legendaryPity: softPity,
        hardPityProgress: hardPity,
        guaranteePending
      }
    };
  });
}

function getSummonLog(userId) {
  return db.prepare(`
    SELECT s.*, c.name_full, c.image_large, c.rarity AS current_rarity
    FROM summon_log s JOIN characters c ON c.id = s.character_id
    WHERE s.user_id = ? ORDER BY s.created_at DESC LIMIT 50
  `).all(userId);
}

module.exports = { tierState, pullTier, pullBanner, getSummonLog, getBannerRow };
