'use strict';

const crypto = require('crypto');
const { db, tx, now, utcDay, ensureDaily, addActivity, notify } = require('./db');
const {
  RARITY,
  getCharacter,
  randomCharacterForRarity,
  addCharacterToRoster,
  addCurrency,
  spendCurrency,
  grantUserExp,
  addRosterExp,
  rosterCount,
  applyDecay
} = require('./game');
const { getUser } = require('./db');
const config = require('./config');

// Live view of the trivia payouts/cooldowns from the central game config.
const TRIVIA_REWARD = new Proxy({}, {
  get(_, level) {
    const row = config.get().arcade.trivia[level];
    if (!row) return undefined;
    return { yen: row.yen, exp: row.exp, cooldown: row.cooldownSec * 1000 };
  }
});

function restDurationMs() {
  return config.get().needs.restMinutes * 60 * 1000;
}

function token() {
  return crypto.randomBytes(24).toString('base64url');
}

function decodeBase64(value) {
  try {
    return Buffer.from(String(value), 'base64').toString('utf8');
  } catch (_) {
    return String(value || '');
  }
}

function decodeEntities(value) {
  return String(value || '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&eacute;/g, 'é')
    .replace(/&hellip;/g, '…')
    .replace(/&mdash;/g, '—');
}

function cleanQuestion(value) {
  return decodeEntities(String(value || '').replace(/<[^>]+>/g, '')).trim();
}

async function fetchTrivia(difficulty) {
  try {
    const response = await fetch(
      `https://opentdb.com/api.php?amount=1&category=31&difficulty=${difficulty}&type=multiple&encode=base64`,
      { signal: AbortSignal.timeout(9000) }
    );
    const payload = await response.json();
    const item = payload?.results?.[0];
    if (!item) throw new Error('No trivia question.');
    const correct = cleanQuestion(decodeBase64(item.correct_answer));
    const options = [
      correct,
      ...(item.incorrect_answers || []).map((value) => cleanQuestion(decodeBase64(value)))
    ];
    const shuffled = options.sort(() => Math.random() - 0.5);
    return {
      question: cleanQuestion(decodeBase64(item.question)),
      options: shuffled,
      answerIndex: shuffled.indexOf(correct),
      source: 'opentdb'
    };
  } catch (_) {
    const character = db.prepare(`
      SELECT c.name_full, a.id AS anime_id,
             COALESCE(a.title_english, a.title_romaji, a.title_native) AS anime_title
      FROM characters c JOIN anime a ON a.id = c.primary_anime_id
      WHERE c.image_large IS NOT NULL
      ORDER BY RANDOM() LIMIT 1
    `).get();
    if (!character) {
      return {
        question: 'Which studio produced Cowboy Bebop?',
        options: ['Sunrise', 'Bones', 'Madhouse', 'MAPPA'],
        answerIndex: 0,
        source: 'fallback'
      };
    }
    const options = [character.anime_title];
    const distractors = db.prepare(`
      SELECT COALESCE(title_english, title_romaji, title_native) AS title
      FROM anime WHERE id != ? ORDER BY RANDOM() LIMIT 3
    `).all(character.anime_id);
    for (const row of distractors) if (row.title && !options.includes(row.title)) options.push(row.title);
    while (options.length < 4) options.push(`Unknown Archive ${options.length + 1}`);
    const shuffled = options.slice(0, 4).sort(() => Math.random() - 0.5);
    return {
      question: `Which anime features ${character.name_full}?`,
      options: shuffled,
      answerIndex: shuffled.indexOf(character.anime_title),
      source: 'dataset'
    };
  }
}

async function startTrivia(userId, difficulty) {
  const level = String(difficulty || 'easy').toLowerCase();
  if (!TRIVIA_REWARD[level]) {
    const error = new Error('Difficulty must be easy, medium, or hard.');
    error.code = 'INVALID';
    throw error;
  }
  const state = ensureDaily(userId);
  const field = `last_trivia_${level}`;
  const remaining = Math.max(0, (state[field] || 0) + TRIVIA_REWARD[level].cooldown - now());
  if (remaining > 0) {
    const error = new Error(`Trivia is cooling down for ${Math.ceil(remaining / 1000)} seconds.`);
    error.code = 'COOLDOWN';
    error.remaining = remaining;
    throw error;
  }
  const question = await fetchTrivia(level);
  const sessionToken = token();
  const reward = TRIVIA_REWARD[level];
  db.prepare(`
    INSERT INTO trivia_sessions (
      token, user_id, question, options, answer_index, difficulty,
      reward_yen, reward_exp, created_at, expires_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sessionToken,
    userId,
    question.question,
    JSON.stringify(question.options),
    question.answerIndex,
    level,
    reward.yen,
    reward.exp,
    now(),
    now() + 5 * 60 * 1000
  );
  db.prepare(`UPDATE daily_state SET ${field} = ? WHERE user_id = ?`).run(now(), userId);
  return {
    token: sessionToken,
    difficulty: level,
    question: question.question,
    options: question.options,
    reward: { yen: reward.yen, exp: reward.exp },
    source: question.source
  };
}

function answerTrivia(userId, sessionToken, selectedIndex) {
  const session = db.prepare('SELECT * FROM trivia_sessions WHERE token = ? AND user_id = ?').get(sessionToken, userId);
  if (!session || session.used || session.expires_at <= now()) {
    const error = new Error('Trivia session expired.');
    error.code = 'EXPIRED';
    throw error;
  }
  db.prepare('UPDATE trivia_sessions SET used = 1 WHERE token = ?').run(sessionToken);
  const correct = Number(selectedIndex) === session.answer_index;
  const options = JSON.parse(session.options || '[]');
  if (correct) {
    addCurrency(userId, 'yen', session.reward_yen, 'trivia_reward', { difficulty: session.difficulty });
    grantUserExp(userId, session.reward_exp);
    addActivity(userId, 'trivia', `Trivia cleared: ${session.difficulty} (+${session.reward_yen} Yen)`, {
      difficulty: session.difficulty
    });
    notify(userId, `Trivia correct: +${session.reward_yen} Yen.`, 'success');
  }
  return {
    correct,
    correctIndex: session.answer_index,
    correctAnswer: options[session.answer_index],
    reward: correct ? { yen: session.reward_yen, exp: session.reward_exp } : null
  };
}

function startGuess(userId) {
  const state = ensureDaily(userId);
  const stamp = now();
  const guessCfg = config.get().arcade.guess;
  const last = Number(state.last_guess_at || 0);
  if (last && stamp - last < guessCfg.cooldownSec * 1000) {
    const error = new Error(`Signal recharging: ${Math.ceil((guessCfg.cooldownSec * 1000 - (stamp - last)) / 1000)}s remaining.`);
    error.code = 'COOLDOWN';
    throw error;
  }
  const character = db.prepare(`
    SELECT * FROM characters
    WHERE image_large IS NOT NULL AND favourites > ?
    ORDER BY RANDOM() LIMIT 1
  `).get(guessCfg.minFavourites);
  if (!character) throw new Error('No character available.');
  const options = [character.name_full];
  const rows = db.prepare(`
    SELECT name_full FROM characters WHERE id != ? AND image_large IS NOT NULL ORDER BY RANDOM() LIMIT 12
  `).all(character.id);
  for (const row of rows) {
    if (!options.includes(row.name_full)) options.push(row.name_full);
    if (options.length >= 4) break;
  }
  while (options.length < 4) options.push(`Unknown Character ${options.length + 1}`);
  const shuffled = options.slice(0, 4).sort(() => Math.random() - 0.5);
  const sessionToken = token();
  db.prepare(`
    INSERT INTO guess_sessions (token, user_id, character_id, options, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(sessionToken, userId, character.id, JSON.stringify(shuffled), now(), now() + guessCfg.sessionMin * 60 * 1000);
  db.prepare('UPDATE daily_state SET last_guess_day = ?, last_guess_at = ? WHERE user_id = ?').run(utcDay(), stamp, userId);
  return {
    token: sessionToken,
    image: character.image_large || character.image_medium,
    options: shuffled,
    reward: { yen: guessCfg.yen, exp: guessCfg.exp }
  };
}

function answerGuess(userId, sessionToken, selectedIndex) {
  const session = db.prepare('SELECT * FROM guess_sessions WHERE token = ? AND user_id = ?').get(sessionToken, userId);
  if (!session || session.used || session.expires_at <= now()) {
    const error = new Error('Target Decryption session expired.');
    error.code = 'EXPIRED';
    throw error;
  }
  db.prepare('UPDATE guess_sessions SET used = 1 WHERE token = ?').run(sessionToken);
  const character = getCharacter(session.character_id);
  const options = JSON.parse(session.options || '[]');
  const correctIndex = options.indexOf(character?.name_full);
  const correct = Number(selectedIndex) === correctIndex;
  const guessCfg = config.get().arcade.guess;
  if (correct) {
    addCurrency(userId, 'yen', guessCfg.yen, 'guess_reward');
    grantUserExp(userId, guessCfg.exp);
    addActivity(userId, 'guess', `Target Decryption complete: ${character.name_full}`, { characterId: character.id });
    notify(userId, `Target Decryption successful: +${guessCfg.yen.toLocaleString()} Yen.`, 'success');
  }
  return {
    correct,
    correctIndex,
    correctAnswer: character?.name_full || '',
    character: character ? { id: character.id, name: character.name_full, image: character.image_large } : null,
    reward: correct ? { yen: guessCfg.yen, exp: guessCfg.exp } : null
  };
}

function gamble(userId, type, bet, choice) {
  const gambleCfg = config.get().arcade.gamble;
  const amount = Math.floor(Number(bet));
  if (!Number.isFinite(amount) || amount < gambleCfg.minBet || amount > gambleCfg.maxBet) {
    const error = new Error(`Bet must be between ${gambleCfg.minBet.toLocaleString()} and ${gambleCfg.maxBet.toLocaleString()} Yen.`);
    error.code = 'INVALID';
    throw error;
  }
  return tx(() => {
    spendCurrency(userId, 'yen', amount, `gamble_${type}`);
    if (type === 'dice') {
      const pick = Math.floor(Number(choice));
      if (pick < 1 || pick > 6) throw new Error('Pick a dice value from 1 to 6.');
      const roll = Math.floor(Math.random() * 6) + 1;
      const won = roll === pick;
      const payout = won ? Math.floor(amount * gambleCfg.diceMultiplier) : 0;
      if (payout) addCurrency(userId, 'yen', payout, 'gamble_win');
      addActivity(userId, 'gamble', `Dice ${roll}: ${won ? `won ${payout}` : `lost ${amount}`} Yen`, { type, roll });
      return { type, roll, won, payout, balanceDelta: payout - amount };
    }
    if (type === 'coin') {
      const pick = String(choice || '').toLowerCase();
      if (!['heads', 'tails'].includes(pick)) throw new Error('Pick heads or tails.');
      const flip = Math.random() < 0.5 ? 'heads' : 'tails';
      const won = flip === pick;
      const payout = won ? Math.floor(amount * gambleCfg.coinMultiplier) : 0;
      if (payout) addCurrency(userId, 'yen', payout, 'gamble_win');
      addActivity(userId, 'gamble', `Coin ${flip}: ${won ? `won ${payout}` : `lost ${amount}`} Yen`, { type, flip });
      return { type, flip, won, payout, balanceDelta: payout - amount };
    }
    throw new Error('Unknown gamble type.');
  });
}

function startReflex(userId) {
  const state = ensureDaily(userId);
  const stamp = now();
  const reflexCfg = config.get().arcade.reflex;
  const last = Number(state.last_reflex_at || 0);
  if (last && stamp - last < reflexCfg.cooldownSec * 1000) {
    const error = new Error(`Reflex grid recharging: ${Math.ceil((reflexCfg.cooldownSec * 1000 - (stamp - last)) / 1000)}s remaining.`);
    error.code = 'COOLDOWN';
    throw error;
  }
  db.prepare('UPDATE daily_state SET last_reflex_at = ? WHERE user_id = ?').run(stamp, userId);
  const sessionToken = token();
  db.prepare(`
    INSERT INTO reflex_sessions (token, user_id, started_at, expires_at, target_count)
    VALUES (?, ?, ?, ?, ?)
  `).run(sessionToken, userId, stamp, stamp + reflexCfg.durationSec * 1000, reflexCfg.targets);
  return {
    token: sessionToken,
    targets: reflexCfg.targets,
    duration: reflexCfg.durationSec,
    reward: { yen: Math.min(reflexCfg.maxYen, reflexCfg.baseYen + reflexCfg.targets * reflexCfg.perHitYen), exp: reflexCfg.exp }
  };
}

function completeReflex(userId, sessionToken, hits) {
  const session = db.prepare('SELECT * FROM reflex_sessions WHERE token = ? AND user_id = ?').get(sessionToken, userId);
  if (!session || session.used || session.expires_at <= now()) {
    const error = new Error('Reflex session expired.');
    error.code = 'EXPIRED';
    throw error;
  }
  const reflexCfg = config.get().arcade.reflex;
  const count = Math.max(0, Math.min(Math.max(30, reflexCfg.targets), Math.floor(Number(hits) || 0)));
  if (count < 1) throw new Error('No targets acquired.');
  db.prepare('UPDATE reflex_sessions SET used = 1 WHERE token = ?').run(sessionToken);
  const yen = Math.min(reflexCfg.maxYen, reflexCfg.baseYen + count * reflexCfg.perHitYen);
  addCurrency(userId, 'yen', yen, 'reflex_reward');
  grantUserExp(userId, reflexCfg.exp);
  addActivity(userId, 'reflex', `Reflex grid cleared: ${count} targets (+${yen} Yen)`, { hits: count });
  return { hits: count, reward: { yen, exp: reflexCfg.exp } };
}

function startQuest(userId, rosterId, difficulty) {
  const call = config.calls()[String(difficulty || '').toLowerCase()];
  if (!call) throw new Error('Unknown quest difficulty.');
  const workCfg = config.get().work;
  const maxActive = workCfg.caps.quests;
  let roster = db.prepare('SELECT * FROM roster WHERE id = ? AND user_id = ?').get(rosterId, userId);
  if (!roster) throw new Error('Active roster character required.');
  roster = applyDecay(roster);
  if (roster.status !== 'active') throw new Error('Active roster character required.');
  if ((roster.rest_ends_at || 0) > now()) throw new Error('Character is resting and cannot be deployed yet.');
  if (roster.energy < call.energy) throw new Error('Character is too exhausted for this quest.');
  const activeCount = db.prepare("SELECT COUNT(*) AS count FROM quests WHERE user_id = ? AND status = 'active'").get(userId).count;
  if (activeCount >= maxActive) throw new Error(`Quest limit reached (${maxActive} active).`);
  const active = db.prepare("SELECT id FROM quests WHERE roster_id = ? AND status = 'active'").get(rosterId);
  if (active) throw new Error('That character is already deployed.');
  const chance = Math.max(
    workCfg.minChance,
    Math.min(workCfg.maxChance, call.chance + (RARITY[roster.rarity]?.tier || 1) * workCfg.rarityChanceBonus)
  );
  return tx(() => {
    const stamp = now();
    const info = db.prepare(`
      INSERT INTO quests (
        user_id, roster_id, name, difficulty, duration, started_at, ends_at,
        reward_yen, reward_exp, success_chance, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `).run(
      userId,
      rosterId,
      `Expedition // ${String(difficulty).toUpperCase()}`,
      String(difficulty).toLowerCase(),
      call.duration,
      stamp,
      stamp + call.duration,
      call.reward,
      call.exp,
      chance,
      stamp
    );
    db.prepare('UPDATE roster SET energy = MAX(0, energy - ?), needs_updated_at = ? WHERE id = ?')
      .run(call.energy, stamp, rosterId);
    addActivity(userId, 'quest', `Deployed ${getCharacter(roster.character_id)?.name_full || 'character'} on a ${difficulty} quest.`, {
      questId: Number(info.lastInsertRowid)
    });
    return db.prepare('SELECT * FROM quests WHERE id = ?').get(Number(info.lastInsertRowid));
  });
}

function claimQuest(userId, questId) {
  const quest = db.prepare('SELECT * FROM quests WHERE id = ? AND user_id = ?').get(questId, userId);
  if (!quest || quest.status !== 'active') throw new Error('Quest is not active.');
  if (quest.ends_at > now()) throw new Error('Quest is still running.');
  return tx(() => {
    const success = Math.random() * 100 < quest.success_chance;
    const consolation = config.get().work.consolationPct / 100;
    const yen = success ? quest.reward_yen : Math.floor(quest.reward_yen * consolation);
    const exp = success ? quest.reward_exp : Math.floor(quest.reward_exp * consolation);
    addCurrency(userId, 'yen', yen, success ? 'quest_reward' : 'quest_consolation');
    grantUserExp(userId, exp);
    addRosterExp(quest.roster_id, exp);
    db.prepare("UPDATE quests SET status = 'claimed', result = ? WHERE id = ?")
      .run(success ? 'success' : 'failed', quest.id);
    notify(userId, success ? `Quest succeeded: +${yen} Yen.` : `Quest failed; recovered ${yen} Yen.`, success ? 'success' : 'danger');
    addActivity(userId, 'quest', `${success ? 'Completed' : 'Failed'} quest: ${quest.name}`, { questId: quest.id });
    return { success, yen, exp };
  });
}

function startIdle(userId, rosterId, hours) {
  const shift = config.idle()[Number(hours)];
  if (!shift) throw new Error('Choose one of the available shift lengths.');
  const maxActive = config.get().work.caps.idle;
  let roster = db.prepare('SELECT * FROM roster WHERE id = ? AND user_id = ?').get(rosterId, userId);
  if (!roster) throw new Error('Active roster character required.');
  roster = applyDecay(roster);
  if (roster.status !== 'active') throw new Error('Active roster character required.');
  if ((roster.rest_ends_at || 0) > now()) throw new Error('Character is resting and cannot be deployed yet.');
  if (roster.energy < shift.energy) throw new Error('Character is too exhausted for this shift.');
  const activeCount = db.prepare("SELECT COUNT(*) AS count FROM idle_work WHERE user_id = ? AND status = 'active'").get(userId).count;
  if (activeCount >= maxActive) throw new Error(`Idle limit reached (${maxActive} active).`);
  const active = db.prepare("SELECT id FROM idle_work WHERE roster_id = ? AND status = 'active'").get(rosterId);
  if (active) throw new Error('That character is already working.');
  // Higher-rarity characters earn a percentage bonus on top of the base shift.
  const bonusPct = Number(config.get().work.idleRarityBonus?.[roster.rarity] || 0);
  const mult = 1 + bonusPct / 100;
  const rewardYen = Math.round(shift.yen * mult);
  const rewardExp = Math.round(shift.exp * mult);
  return tx(() => {
    const stamp = now();
    const info = db.prepare(`
      INSERT INTO idle_work (
        user_id, roster_id, name, duration, started_at, ends_at,
        reward_yen, reward_exp, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `).run(
      userId,
      rosterId,
      `Idle shift // ${shift.label}`,
      shift.duration,
      stamp,
      stamp + shift.duration,
      rewardYen,
      rewardExp,
      stamp
    );
    db.prepare('UPDATE roster SET energy = MAX(0, energy - ?), needs_updated_at = ? WHERE id = ?')
      .run(shift.energy, stamp, rosterId);
    addActivity(userId, 'idle', `Started ${shift.label} with ${getCharacter(roster.character_id)?.name_full || 'character'}.`, {
      idleId: Number(info.lastInsertRowid)
    });
    return db.prepare('SELECT * FROM idle_work WHERE id = ?').get(Number(info.lastInsertRowid));
  });
}

function claimIdle(userId, idleId) {
  const work = db.prepare('SELECT * FROM idle_work WHERE id = ? AND user_id = ?').get(idleId, userId);
  if (!work || work.status !== 'active') throw new Error('Idle shift is not active.');
  if (work.ends_at > now()) throw new Error('Idle shift is still running.');
  return tx(() => {
    addCurrency(userId, 'yen', work.reward_yen, 'idle_reward');
    grantUserExp(userId, work.reward_exp);
    addRosterExp(work.roster_id, work.reward_exp);
    db.prepare("UPDATE idle_work SET status = 'claimed' WHERE id = ?").run(work.id);
    notify(userId, `Idle shift complete: +${work.reward_yen} Yen.`, 'success');
    addActivity(userId, 'idle', `Idle shift complete: +${work.reward_yen} Yen`, { idleId: work.id });
    return { yen: work.reward_yen, exp: work.reward_exp };
  });
}

function feedRoster(userId, rosterId) {
  const roster = db.prepare("SELECT * FROM roster WHERE id = ? AND user_id = ? AND status = 'active'").get(rosterId, userId);
  if (!roster) throw new Error('Character not found.');
  if (roster.hunger >= 99.5) throw new Error('Character is already fully fed.');
  const needs = config.get().needs;
  const cost = RARITY[roster.rarity]?.feed || 100;
  return tx(() => {
    spendCurrency(userId, 'yen', cost, 'roster_feed', { rosterId });
    const stamp = now();
    db.prepare(`
      UPDATE roster SET hunger = MIN(100, hunger + ?), trust = MIN(100, trust + ?), needs_updated_at = ?, last_care_at = ?
      WHERE id = ?
    `).run(needs.feedRestore, needs.feedTrust, stamp, stamp, rosterId);
    addActivity(userId, 'care', `Fed ${getCharacter(roster.character_id)?.name_full || 'character'}.`, { rosterId });
    return { cost, costType: 'yen' };
  });
}

function feedAll(userId) {
  const rows = db.prepare("SELECT * FROM roster WHERE user_id = ? AND status = 'active' AND hunger < 99.5").all(userId);
  if (!rows.length) return { count: 0, cost: 0 };
  const cost = rows.reduce((sum, row) => sum + (RARITY[row.rarity]?.feed || 100), 0);
  return tx(() => {
    spendCurrency(userId, 'yen', cost, 'roster_feed_all', { count: rows.length });
    const stamp = now();
    const feedTrust = config.get().needs.feedTrust;
    const update = db.prepare('UPDATE roster SET hunger = 100, trust = MIN(100, trust + ?), needs_updated_at = ?, last_care_at = ? WHERE id = ?');
    for (const row of rows) update.run(feedTrust, stamp, stamp, row.id);
    addActivity(userId, 'care', `Auto-fed ${rows.length} characters.`, { count: rows.length });
    return { count: rows.length, cost };
  });
}

function rosterBusyReason(rosterId) {
  const quest = db.prepare("SELECT name FROM quests WHERE roster_id = ? AND status = 'active' LIMIT 1").get(rosterId);
  if (quest) return `Character is out on a quest (${quest.name}) and cannot rest until it finishes.`;
  const idle = db.prepare("SELECT id FROM idle_work WHERE roster_id = ? AND status = 'active' LIMIT 1").get(rosterId);
  if (idle) return 'Character is on an idle shift and cannot rest until it finishes.';
  return null;
}

function restRoster(userId, rosterId) {
  const roster = db.prepare("SELECT * FROM roster WHERE id = ? AND user_id = ? AND status = 'active'").get(rosterId, userId);
  if (!roster) throw new Error('Character not found.');
  const stamp = now();
  if ((roster.rest_ends_at || 0) > stamp) {
    const left = Math.ceil(((roster.rest_ends_at - stamp) / 60000));
    throw new Error(`Character is already resting (${left}m left).`);
  }
  const busy = rosterBusyReason(rosterId);
  if (busy) throw new Error(busy);
  const restMs = restDurationMs();
  const restEndsAt = stamp + restMs;
  db.prepare('UPDATE roster SET last_rest_at = ?, rest_ends_at = ?, last_care_at = ? WHERE id = ?')
    .run(stamp, restEndsAt, stamp, rosterId);
  addActivity(userId, 'care', `Rested ${getCharacter(roster.character_id)?.name_full || 'character'}.`, { rosterId });
  return { resting: true, restEndsAt, restDurationMs: restMs };
}

function restAll(userId) {
  const rows = db.prepare("SELECT * FROM roster WHERE user_id = ? AND status = 'active'").all(userId);
  const stamp = now();
  let count = 0;
  let skipped = 0;
  const update = db.prepare('UPDATE roster SET last_rest_at = ?, rest_ends_at = ?, last_care_at = ? WHERE id = ?');
  const restMs = restDurationMs();
  const restEndsAt = stamp + restMs;
  for (const row of rows) {
    if ((row.rest_ends_at || 0) > stamp) continue;
    if (rosterBusyReason(row.id)) { skipped += 1; continue; }
    update.run(stamp, restEndsAt, stamp, row.id);
    count += 1;
  }
  if (count) addActivity(userId, 'care', `Started rest for ${count} characters.`, { count, skipped });
  return { count, skipped, restEndsAt, restDurationMs: restMs };
}

module.exports = {
  startTrivia,
  answerTrivia,
  startGuess,
  answerGuess,
  gamble,
  startReflex,
  completeReflex,
  startQuest,
  claimQuest,
  startIdle,
  claimIdle,
  feedRoster,
  feedAll,
  restRoster,
  restAll,
  get CALLS() { return config.calls(); },
  get IDLE() { return config.idle(); }
};
