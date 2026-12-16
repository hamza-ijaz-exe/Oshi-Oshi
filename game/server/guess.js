'use strict';

const crypto = require('crypto');
const { db, tx, now, ensureDaily, addActivity, notify } = require('./db');
const { addCurrency, grantUserExp, spendCurrency } = require('./game');
const config = require('./config');

/* ---------------------------------------------------------------- solo gauntlet */

// Live config-backed tables: every read pulls the current moderation values.
const MARATHON = {
  get rounds() { return config.get().arcade.marathon.rounds; },
  get cooldown() { return config.get().arcade.marathon.cooldownMin * 60 * 1000; },
  get sessionMs() { return config.get().arcade.marathon.sessionMin * 60 * 1000; },
  get correctYen() { return config.get().arcade.marathon.correctYen; },
  get wrongYen() { return config.get().arcade.marathon.wrongYen; },
  get perfectYen() { return config.get().arcade.marathon.perfectYen; },
  get expPerCorrect() { return config.get().arcade.marathon.expPerCorrect; },
  get expFinisher() { return config.get().arcade.marathon.expFinisher; }
};

/* ------------------------------------------------------------------ multiplayer */

const MP = {
  get roundMs() { return config.get().arcade.multiplayer.roundMs; },
  get maxPlayers() { return config.get().arcade.multiplayer.maxPlayers; },
  get minRounds() { return config.get().arcade.multiplayer.minRounds; },
  get maxRounds() { return config.get().arcade.multiplayer.maxRounds; },
  get maxAnte() { return config.get().arcade.multiplayer.maxAnte; },
  get lobbyTtl() { return config.get().arcade.multiplayer.lobbyTtlMin * 60 * 1000; },
  get staleLobbyPlayer() { return config.get().arcade.multiplayer.stalePlayerMin * 60 * 1000; },
  get rewardCooldown() { return config.get().arcade.multiplayer.rewardCooldownMin * 60 * 1000; },
  get winner() { const m = config.get().arcade.multiplayer; return { yen: m.winnerYen, exp: m.winnerExp }; },
  get participant() { const m = config.get().arcade.multiplayer; return { yen: m.participantYen, exp: m.participantExp }; }
};

function shuffle(array) {
  const copy = array.slice();
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function fail(message, code = 'INVALID') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function characterRows(animeIds) {
  const ids = Array.isArray(animeIds)
    ? [...new Set(animeIds.map(Number).filter((id) => Number.isInteger(id) && id > 0))]
    : [];
  const columns = 'id, name_full, image_large, primary_anime_id';
  if (!ids.length) {
    return db.prepare(`
      SELECT ${columns} FROM characters
      WHERE image_large IS NOT NULL AND favourites > 20
      ORDER BY favourites DESC LIMIT 800
    `).all();
  }
  const marks = ids.map(() => '?').join(',');
  const rows = db.prepare(`
    SELECT ${columns} FROM characters
    WHERE image_large IS NOT NULL AND primary_anime_id IN (${marks})
    LIMIT 800
  `).all(...ids);
  if (rows.length >= 8) return rows;
  return db.prepare(`
    SELECT ${columns} FROM characters
    WHERE image_large IS NOT NULL AND favourites > 20
    ORDER BY favourites DESC LIMIT 800
  `).all();
}

function buildQuestion(rows) {
  if (!Array.isArray(rows) || rows.length < 5) return null;
  const target = rows[crypto.randomInt(rows.length)];
  const names = new Set([target.name_full]);
  const decoys = [];
  const sameAnime = shuffle(rows.filter((row) => row.primary_anime_id === target.primary_anime_id && row.id !== target.id));
  const everyone = shuffle(rows.filter((row) => row.id !== target.id));
  for (const row of (sameAnime.length >= 3 ? sameAnime : everyone)) {
    if (decoys.length >= 3) break;
    if (names.has(row.name_full)) continue;
    names.add(row.name_full);
    decoys.push(row.name_full);
  }
  for (const row of everyone) {
    if (decoys.length >= 3) break;
    if (names.has(row.name_full)) continue;
    names.add(row.name_full);
    decoys.push(row.name_full);
  }
  if (decoys.length < 3) return null;
  const options = shuffle([target.name_full, ...decoys]);
  return {
    characterId: target.id,
    image: target.image_large,
    options,
    answerIndex: options.indexOf(target.name_full)
  };
}

function publicQuestion(question, index, total) {
  return {
    index,
    total,
    image: question.image,
    options: question.options
  };
}

/* ---------------------------------------------------------------- gauntlet API */

function startMarathon(userId) {
  const state = ensureDaily(userId);
  const stamp = now();
  const last = Number(state.last_marathon_at || 0);
  if (last && stamp - last < MARATHON.cooldown) {
    const error = fail(
      `Gauntlet recharging: ${Math.ceil((MARATHON.cooldown - (stamp - last)) / 1000)}s remaining.`,
      'COOLDOWN'
    );
    error.remaining = MARATHON.cooldown - (stamp - last);
    throw error;
  }
  const rows = characterRows(null);
  const questions = [];
  const used = new Set();
  for (let index = 0; index < MARATHON.rounds; index += 1) {
    let question = null;
    for (let attempt = 0; attempt < 24 && !question; attempt += 1) {
      const candidate = buildQuestion(rows);
      if (candidate && !used.has(candidate.characterId)) question = candidate;
    }
    if (!question) question = buildQuestion(rows);
    if (!question) throw new Error('Not enough characters with art for a gauntlet.');
    used.add(question.characterId);
    questions.push(question);
  }
  const sessionToken = crypto.randomBytes(24).toString('base64url');
  db.prepare(`
    INSERT INTO guess_marathon (token, user_id, questions, q_index, correct, wrong, created_at, expires_at, used)
    VALUES (?, ?, ?, 0, 0, 0, ?, ?, 0)
  `).run(sessionToken, userId, JSON.stringify(questions), stamp, stamp + MARATHON.sessionMs);
  db.prepare('UPDATE daily_state SET last_marathon_at = ? WHERE user_id = ?').run(stamp, userId);
  return {
    token: sessionToken,
    total: MARATHON.rounds,
    index: 0,
    correct: 0,
    wrong: 0,
    question: publicQuestion(questions[0], 0, MARATHON.rounds),
    rules: {
      correctYen: MARATHON.correctYen,
      wrongYen: MARATHON.wrongYen,
      perfectYen: MARATHON.perfectYen,
      cooldown: MARATHON.cooldown
    }
  };
}

function resumeMarathon(userId) {
  const row = db.prepare(`
    SELECT * FROM guess_marathon
    WHERE user_id = ? AND used = 0 AND expires_at > ?
    ORDER BY created_at DESC LIMIT 1
  `).get(userId, now());
  if (!row) return null;
  const questions = JSON.parse(row.questions || '[]');
  const question = questions[row.q_index];
  if (!question) return null;
  return {
    token: row.token,
    total: questions.length,
    index: row.q_index,
    correct: row.correct,
    wrong: row.wrong,
    question: publicQuestion(question, row.q_index, questions.length),
    rules: marathonRules()
  };
}

function marathonRules() {
  return {
    rounds: MARATHON.rounds,
    correctYen: MARATHON.correctYen,
    wrongYen: MARATHON.wrongYen,
    perfectYen: MARATHON.perfectYen,
    cooldown: MARATHON.cooldown
  };
}

function marathonInfo(userId) {
  const state = ensureDaily(userId);
  const stamp = now();
  const last = Number(state.last_marathon_at || 0);
  return {
    session: resumeMarathon(userId),
    cooldownRemaining: last ? Math.max(0, MARATHON.cooldown - (stamp - last)) : 0,
    rules: marathonRules()
  };
}

function answerMarathon(userId, sessionToken, selectedIndex) {
  const row = db.prepare('SELECT * FROM guess_marathon WHERE token = ? AND user_id = ?').get(sessionToken, userId);
  if (!row || row.used || row.expires_at <= now()) throw fail('Gauntlet session expired.', 'EXPIRED');
  const questions = JSON.parse(row.questions || '[]');
  const question = questions[row.q_index];
  if (!question) throw fail('Gauntlet session expired.', 'EXPIRED');

  const correct = Number(selectedIndex) === question.answerIndex;
  const correctCount = row.correct + (correct ? 1 : 0);
  const wrongCount = row.wrong + (correct ? 0 : 1);
  const correctAnswer = question.options[question.answerIndex];
  const nextIndex = row.q_index + 1;

  if (nextIndex >= questions.length) {
    const payoutYen = Math.max(
      0,
      correctCount * MARATHON.correctYen - wrongCount * MARATHON.wrongYen
        + (correctCount === questions.length ? MARATHON.perfectYen : 0)
    );
    const payoutExp = correctCount * MARATHON.expPerCorrect + MARATHON.expFinisher;
    return tx(() => {
      db.prepare('UPDATE guess_marathon SET used = 1, correct = ?, wrong = ? WHERE token = ?')
        .run(correctCount, wrongCount, sessionToken);
      if (payoutYen) addCurrency(userId, 'yen', payoutYen, 'guess_marathon', { correct: correctCount });
      grantUserExp(userId, payoutExp);
      addActivity(userId, 'guess', `Gauntlet complete: ${correctCount}/${questions.length} (+${payoutYen} Yen).`, {
        correct: correctCount,
        total: questions.length
      });
      notify(userId, `Gauntlet complete: ${correctCount}/${questions.length} — +${payoutYen} Yen.`, correctCount >= 7 ? 'success' : 'info');
      return {
        done: true,
        correct,
        correctAnswer,
        stats: { index: questions.length, total: questions.length, correct: correctCount, wrong: wrongCount },
        payout: { yen: payoutYen, exp: payoutExp },
        question: null
      };
    });
  }

  db.prepare('UPDATE guess_marathon SET q_index = ?, correct = ?, wrong = ? WHERE token = ?')
    .run(nextIndex, correctCount, wrongCount, sessionToken);
  return {
    done: false,
    correct,
    correctAnswer,
    stats: { index: nextIndex, total: questions.length, correct: correctCount, wrong: wrongCount },
    payout: null,
    question: publicQuestion(questions[nextIndex], nextIndex, questions.length)
  };
}

/* ------------------------------------------------------------- multiplayer core */

function normalizeAnimeIds(input) {
  if (!Array.isArray(input)) return null;
  const ids = [...new Set(input.map(Number).filter((id) => Number.isInteger(id) && id > 0))].slice(0, 12);
  if (!ids.length) return null;
  const marks = ids.map(() => '?').join(',');
  const valid = db.prepare(`SELECT id FROM anime WHERE id IN (${marks})`).all(...ids).map((row) => row.id);
  return valid.length ? valid : null;
}

function normalizeAnte(value) {
  if (value === undefined || value === null || value === '') return 0;
  const amount = Math.trunc(Number(value));
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (amount < 100 || amount > MP.maxAnte) {
    throw fail(`Ante must be 0 or between 100 and ${MP.maxAnte.toLocaleString('en-US')} Yen.`);
  }
  return amount;
}

function lobbyCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let attempt = 0; attempt < 30; attempt += 1) {
    let code = '';
    for (let index = 0; index < 5; index += 1) code += alphabet[crypto.randomInt(alphabet.length)];
    if (!db.prepare('SELECT 1 AS found FROM guess_lobbies WHERE code = ?').get(code)) return code;
  }
  throw new Error('Could not allocate a lobby code.');
}

function lobbyRow(code) {
  return db.prepare('SELECT * FROM guess_lobbies WHERE code = ?').get(String(code || '').toUpperCase());
}

function playerRows(code) {
  return db.prepare(`
    SELECT p.*, COALESCE(u.display_name, u.username, 'Player') AS name
    FROM guess_lobby_players p LEFT JOIN users u ON u.id = p.user_id
    WHERE p.lobby_code = ? ORDER BY p.last_seen ASC
  `).all(code);
}

function playerRow(code, userId) {
  return db.prepare('SELECT * FROM guess_lobby_players WHERE lobby_code = ? AND user_id = ?').get(code, userId);
}

function cleanup() {
  const stamp = now();
  db.prepare('DELETE FROM guess_lobbies WHERE updated_at < ?').run(stamp - MP.lobbyTtl);
  db.prepare(`
    DELETE FROM guess_lobby_players
    WHERE last_seen < ?
      AND UPPER(lobby_code) IN (SELECT code FROM guess_lobbies WHERE status = 'lobby')
      AND user_id NOT IN (SELECT host_id FROM guess_lobbies WHERE status = 'lobby')
  `).run(stamp - MP.staleLobbyPlayer);
}

function leaveLobby(userId, code) {
  const lobby = lobbyRow(code);
  if (!lobby) return { left: true, closed: true };
  db.prepare('DELETE FROM guess_lobby_players WHERE lobby_code = ? AND user_id = ?').run(lobby.code, userId);
  const remaining = playerRows(lobby.code);
  if (!remaining.length) {
    db.prepare('DELETE FROM guess_lobbies WHERE code = ?').run(lobby.code);
    return { left: true, closed: true };
  }
  if (lobby.host_id === userId) {
    db.prepare('UPDATE guess_lobbies SET host_id = ?, updated_at = ? WHERE code = ?')
      .run(remaining[0].user_id, now(), lobby.code);
  }
  return { left: true, closed: false };
}

function leaveAllLobbies(userId) {
  const rows = db.prepare('SELECT lobby_code FROM guess_lobby_players WHERE user_id = ?').all(userId);
  for (const row of rows) leaveLobby(userId, row.lobby_code);
}

function createLobby(userId, options = {}) {
  cleanup();
  const mode = options.mode === 'race' ? 'race' : 'lms';
  const rounds = Math.min(MP.maxRounds, Math.max(MP.minRounds, Number(options.rounds) || 5));
  const ante = normalizeAnte(options.ante);
  const animeIds = normalizeAnimeIds(options.animeIds);
  leaveAllLobbies(userId);
  const code = lobbyCode();
  const stamp = now();
  tx(() => {
    db.prepare(`
      INSERT INTO guess_lobbies (code, host_id, mode, rounds, anime_ids, status, round, question, question_at, created_at, updated_at, ante, pot)
      VALUES (?, ?, ?, ?, ?, 'lobby', 0, NULL, 0, ?, ?, ?, 0)
    `).run(code, userId, mode, rounds, animeIds ? JSON.stringify(animeIds) : null, stamp, stamp, ante);
    db.prepare(`
      INSERT INTO guess_lobby_players (lobby_code, user_id, lives, score, answered, answer_index, correct, answered_at, eliminated, last_seen)
      VALUES (?, ?, ?, 0, 0, NULL, 0, 0, 0, ?)
    `).run(code, userId, config.get().arcade.multiplayer.lives, stamp);
  });
  return getLobbyState(code, userId);
}

function joinLobby(userId, codeInput) {
  cleanup();
  const lobby = lobbyRow(codeInput);
  if (!lobby) throw fail('No lobby with that code.', 'NOT_FOUND');
  if (lobby.status !== 'lobby') throw fail('That lobby has already started.', 'FULL');
  const existing = playerRow(lobby.code, userId);
  if (!existing) {
    if (playerRows(lobby.code).length >= MP.maxPlayers) throw fail('This lobby is full.', 'FULL');
    leaveAllLobbies(userId);
    db.prepare(`
      INSERT INTO guess_lobby_players (lobby_code, user_id, lives, score, answered, answer_index, correct, answered_at, eliminated, last_seen)
      VALUES (?, ?, ?, 0, 0, NULL, 0, 0, 0, ?)
    `).run(lobby.code, userId, config.get().arcade.multiplayer.lives, now());
  }
  db.prepare('UPDATE guess_lobbies SET updated_at = ? WHERE code = ?').run(now(), lobby.code);
  return getLobbyState(lobby.code, userId);
}

function updateLobby(userId, codeInput, options = {}) {
  const lobby = lobbyRow(codeInput);
  if (!lobby) throw fail('No lobby with that code.', 'NOT_FOUND');
  if (lobby.host_id !== userId) throw fail('Only the host can change settings.', 'INVALID');
  if (lobby.status !== 'lobby') throw fail('Settings are locked once the match starts.', 'INVALID');
  const mode = options.mode === 'race' ? 'race' : 'lms';
  const rounds = Math.min(MP.maxRounds, Math.max(MP.minRounds, Number(options.rounds) || lobby.rounds));
  const animeIds = 'animeIds' in options ? normalizeAnimeIds(options.animeIds) : (lobby.anime_ids ? JSON.parse(lobby.anime_ids) : null);
  const ante = 'ante' in options ? normalizeAnte(options.ante) : (Number(lobby.ante) || 0);
  db.prepare('UPDATE guess_lobbies SET mode = ?, rounds = ?, anime_ids = ?, ante = ?, updated_at = ? WHERE code = ?')
    .run(mode, rounds, animeIds ? JSON.stringify(animeIds) : null, ante, now(), lobby.code);
  return getLobbyState(lobby.code, userId);
}

function startLobby(userId, codeInput) {
  const lobby = lobbyRow(codeInput);
  if (!lobby) throw fail('No lobby with that code.', 'NOT_FOUND');
  if (lobby.host_id !== userId) throw fail('Only the host can start the match.', 'INVALID');
  if (lobby.status !== 'lobby') throw fail('This match is already running.', 'INVALID');
  const players = playerRows(lobby.code);
  if (players.length < 2) throw fail('At least two players are needed.', 'INVALID');
  const ante = Number(lobby.ante) || 0;
  if (ante > 0) {
    const broke = players.find((player) => {
      const row = db.prepare('SELECT yen FROM users WHERE id = ?').get(player.user_id);
      return (Number(row?.yen) || 0) < ante;
    });
    if (broke) {
      throw fail(`${broke.name} can't cover the ante of ${ante.toLocaleString('en-US')} Yen.`, 'INSUFFICIENT_FUNDS');
    }
  }
  const animeIds = lobby.anime_ids ? JSON.parse(lobby.anime_ids) : null;
  const question = buildQuestion(characterRows(animeIds));
  if (!question) throw fail('Not enough characters in the selected anime.', 'INVALID');
  const stamp = now();
  tx(() => {
    if (ante > 0) {
      for (const player of players) {
        spendCurrency(player.user_id, 'yen', ante, 'guess_mp_ante', { lobby: lobby.code });
      }
      db.prepare('UPDATE guess_lobby_players SET staked = 1 WHERE lobby_code = ?').run(lobby.code);
    }
    db.prepare(`
      UPDATE guess_lobbies SET status = 'active', round = 1, question = ?, question_at = ?, reveal_at = 0,
        final_round = 0, updated_at = ?, pot = ?
      WHERE code = ?
    `).run(JSON.stringify(question), stamp, stamp, ante * players.length, lobby.code);
    db.prepare(`
      UPDATE guess_lobby_players
      SET lives = ?, score = 0, answered = 0, answer_index = NULL, correct = 0, answered_at = 0, eliminated = 0
      WHERE lobby_code = ?
    `).run(config.get().arcade.multiplayer.lives, lobby.code);
  });
  return getLobbyState(lobby.code, userId);
}

function answerLobby(userId, codeInput, selectedIndex) {
  const lobby = lobbyRow(codeInput);
  if (!lobby) throw fail('No lobby with that code.', 'NOT_FOUND');
  if (lobby.status !== 'active') throw fail('No round is live right now.', 'INVALID');
  autoAdvance(lobby.code);
  const fresh = lobbyRow(lobby.code);
  if (!fresh || fresh.status !== 'active') return getLobbyState(lobby.code, userId);
  if (fresh.reveal_at) throw fail('Round is revealing the answer - wait for the next question.', 'INVALID');
  const player = playerRow(fresh.code, userId);
  if (!player) throw fail('You are not in this lobby.', 'NOT_FOUND');
  if (player.eliminated) throw fail('You are spectating this match.', 'INVALID');
  if (player.answered) throw fail('You already locked in this round.', 'INVALID');
  const question = JSON.parse(fresh.question || 'null');
  if (!question) throw fail('No round is live right now.', 'INVALID');
  const chosen = Number(selectedIndex);
  const correct = Number.isInteger(chosen) && chosen === question.answerIndex;
  db.prepare(`
    UPDATE guess_lobby_players
    SET answered = 1, answer_index = ?, correct = ?, answered_at = ?
    WHERE lobby_code = ? AND user_id = ?
  `).run(Number.isInteger(chosen) ? chosen : -1, correct ? 1 : 0, now(), fresh.code, userId);
  db.prepare('UPDATE guess_lobbies SET updated_at = ? WHERE code = ?').run(now(), fresh.code);
  autoAdvance(fresh.code);
  return getLobbyState(fresh.code, userId);
}

// Two-phase rounds:
//   answer (reveal_at = 0)  -> wait until every alive player locked in, or timeout
//   reveal (reveal_at > 0)  -> show the correct answer + who scored, then advance
// Nothing about correctness is leaked while the round is still open.
function autoAdvance(code) {
  const lobby = lobbyRow(code);
  if (!lobby || lobby.status !== 'active') return;
  if (lobby.reveal_at) {
    if (now() - lobby.reveal_at >= config.get().arcade.multiplayer.revealMs) advanceAfterReveal(lobby);
    return;
  }
  const players = playerRows(lobby.code);
  const alive = players.filter((player) => !player.eliminated);
  const allAnswered = alive.length > 0 && alive.every((player) => player.answered);
  const timedOut = now() - lobby.question_at >= MP.roundMs;
  if (allAnswered || timedOut) finalizeRound(lobby, players);
}

function finalizeRound(lobby, players) {
  const fresh = lobbyRow(lobby.code);
  if (!fresh || fresh.status !== 'active' || fresh.reveal_at) return;
  const question = JSON.parse(fresh.question || 'null');
  const stamp = now();
  const correctOrder = players
    .filter((player) => !player.eliminated && player.answered && player.correct)
    .sort((a, b) => a.answered_at - b.answered_at);
  const winnerId = correctOrder[0]?.user_id || null;

  tx(() => {
    if (fresh.mode === 'race') {
      if (winnerId) {
        db.prepare('UPDATE guess_lobby_players SET score = score + 1 WHERE lobby_code = ? AND user_id = ?')
          .run(fresh.code, winnerId);
      }
    } else {
      for (const player of players) {
        if (player.eliminated) continue;
        if (player.answered && player.correct) {
          db.prepare('UPDATE guess_lobby_players SET score = score + 100 WHERE lobby_code = ? AND user_id = ?')
            .run(fresh.code, player.user_id);
        } else {
          const lives = Math.max(0, player.lives - 1);
          db.prepare('UPDATE guess_lobby_players SET lives = ?, eliminated = ? WHERE lobby_code = ? AND user_id = ?')
            .run(lives, lives <= 0 ? 1 : 0, fresh.code, player.user_id);
        }
      }
    }

    if (question) {
      db.prepare(`
        INSERT INTO guess_lobby_rounds (lobby_code, round, character_id, winner_id, created_at)
        VALUES (?, ?, ?, ?, ?)
      `).run(fresh.code, fresh.round, question.characterId || null, winnerId, stamp);
    }

    const after = playerRows(fresh.code);
    const survivors = after.filter((player) => !player.eliminated);
    const finalRound = fresh.mode === 'lms'
      ? survivors.length <= 1 || fresh.round >= fresh.rounds
      : fresh.round >= fresh.rounds;
    db.prepare('UPDATE guess_lobbies SET reveal_at = ?, final_round = ?, updated_at = ? WHERE code = ?')
      .run(stamp, finalRound ? 1 : 0, stamp, fresh.code);
  });
}

function advanceAfterReveal(lobby) {
  const fresh = lobbyRow(lobby.code);
  if (!fresh || fresh.status !== 'active' || !fresh.reveal_at) return;
  tx(() => {
    if (fresh.final_round || fresh.round >= fresh.rounds) {
      finishLobby(fresh, playerRows(fresh.code));
      return;
    }
    const stamp = now();
    const question = JSON.parse(fresh.question || 'null');
    const animeIds = fresh.anime_ids ? JSON.parse(fresh.anime_ids) : null;
    const next = buildQuestion(characterRows(animeIds)) || question;
    db.prepare(`
      UPDATE guess_lobbies SET round = ?, question = ?, question_at = ?, reveal_at = 0, final_round = 0, updated_at = ?
      WHERE code = ?
    `).run(fresh.round + 1, JSON.stringify(next), stamp, stamp, fresh.code);
    db.prepare(`
      UPDATE guess_lobby_players
      SET answered = 0, answer_index = NULL, correct = 0, answered_at = 0
      WHERE lobby_code = ?
    `).run(fresh.code);
  });
}

function finishLobby(lobby, players) {
  const stamp = now();
  const ranked = players.slice().sort((a, b) => {
    if (lobby.mode === 'lms') {
      if (a.eliminated !== b.eliminated) return a.eliminated - b.eliminated;
      if (b.lives !== a.lives) return b.lives - a.lives;
    }
    return b.score - a.score;
  });
  const winner = ranked[0] || null;

  db.prepare(`
    UPDATE guess_lobbies
    SET status = 'finished', question = NULL, question_at = 0, updated_at = ?
    WHERE code = ?
  `).run(stamp, lobby.code);
  db.prepare('DELETE FROM guess_lobby_rounds WHERE lobby_code = ? AND round = 0').run(lobby.code);

  if (players.length < 2 || !winner) return;

  const pot = Number(lobby.pot) || 0;
  const ante = Number(lobby.ante) || 0;
  if (pot > 0) {
    addCurrency(winner.user_id, 'yen', pot, 'guess_mp_pot', { lobby: lobby.code, ante });
  }

  const state = ensureDaily(winner.user_id);
  const lastReward = Number(state.last_mp_reward_at || 0);
  const rewarded = !lastReward || stamp - lastReward >= MP.rewardCooldown;

  for (const player of players) {
    const isWinner = player.user_id === winner.user_id;
    const reward = isWinner ? MP.winner : MP.participant;
    grantUserExp(player.user_id, reward.exp);
    if (!rewarded) continue;
    addCurrency(player.user_id, 'yen', reward.yen, isWinner ? 'guess_mp_win' : 'guess_mp_play', { lobby: lobby.code });
  }
  if (rewarded) {
    db.prepare('UPDATE daily_state SET last_mp_reward_at = ? WHERE user_id = ?').run(stamp, winner.user_id);
  }
  addActivity(winner.user_id, 'guess', `Won a multiplayer decryption room (${lobby.mode === 'lms' ? 'Last One Standing' : 'First Signal'})${pot ? ` and took the ${pot.toLocaleString('en-US')} Yen pot` : ''}.`, {
    lobby: lobby.code,
    mode: lobby.mode
  });
  notify(winner.user_id, `Multiplayer victory! ${pot ? `+${pot.toLocaleString('en-US')} Yen pot` : rewarded ? `+${MP.winner.yen.toLocaleString('en-US')} Yen` : 'Reward on cooldown'}`, 'success');
}

function getLobbyState(codeInput, userId) {
  const code = String(codeInput || '').toUpperCase();
  const lobby = lobbyRow(code);
  if (!lobby) throw fail('No lobby with that code.', 'NOT_FOUND');
  if (lobby.status === 'active') autoAdvance(lobby.code);

  const fresh = lobbyRow(code);
  if (!fresh) throw fail('This lobby has closed.', 'NOT_FOUND');
  db.prepare('UPDATE guess_lobby_players SET last_seen = ? WHERE lobby_code = ? AND user_id = ?')
    .run(now(), code, userId);

  // Reveal phase: the round is settled but the answer + who scored stay on
  // screen for a few seconds before the next question loads.
  const showing = fresh.status === 'finished' || Boolean(fresh.reveal_at);
  const players = playerRows(code).map((player) => ({
    id: player.user_id,
    name: player.name,
    lives: player.lives,
    score: player.score,
    eliminated: Boolean(player.eliminated),
    answered: Boolean(player.answered),
    // Never leak correctness while the round is still open for answers.
    correct: showing ? Boolean(player.correct) : null,
    answerIndex: showing
      ? (player.answer_index !== null && player.answer_index !== undefined ? Number(player.answer_index) : null)
      : (player.user_id === userId && player.answer_index !== null && player.answer_index !== undefined
        ? Number(player.answer_index)
        : null),
    staked: Boolean(player.staked),
    isHost: player.user_id === fresh.host_id,
    isMe: player.user_id === userId
  }));

  const question = fresh.status === 'active' && fresh.question ? JSON.parse(fresh.question) : null;
  const mine = players.find((player) => player.isMe) || null;
  const roundsLog = db.prepare(`
    SELECT round, character_id, winner_id, created_at FROM guess_lobby_rounds
    WHERE lobby_code = ? ORDER BY id DESC LIMIT 4
  `).all(code).reverse();
  const settled = roundsLog.find((entry) => Number(entry.round) === Number(fresh.round));

  const animeIds = fresh.anime_ids ? JSON.parse(fresh.anime_ids) : [];
  const animeTitles = animeIds.length
    ? db.prepare(`SELECT id, COALESCE(title_english, title_romaji, title_native) AS title FROM anime WHERE id IN (${animeIds.map(() => '?').join(',')})`)
      .all(...animeIds)
    : [];

  return {
    serverTime: now(),
    lobby: {
      code: fresh.code,
      mode: fresh.mode,
      rounds: fresh.rounds,
      round: fresh.round,
      status: fresh.status,
      hostId: fresh.host_id,
      isHost: fresh.host_id === userId,
      questionAt: fresh.question_at,
      roundMs: MP.roundMs,
      phase: fresh.status === 'finished' ? 'finished' : fresh.reveal_at ? 'reveal' : 'answer',
      revealAt: Number(fresh.reveal_at) || 0,
      revealMs: config.get().arcade.multiplayer.revealMs,
      finalRound: Boolean(fresh.final_round),
      maxPlayers: MP.maxPlayers,
      ante: Number(fresh.ante) || 0,
      pot: Number(fresh.pot) || 0,
      maxAnte: MP.maxAnte,
      animeIds,
      animeTitles
    },
    players,
    me: mine,
    question: question
      ? {
        image: question.image,
        options: question.options,
        answerIndex: showing ? question.answerIndex : undefined,
        correctAnswer: showing ? question.options[question.answerIndex] : undefined
      }
      : null,
    revealed: showing ? true : null,
    roundWinnerId: showing && settled ? settled.winner_id : null,
    roundsLog
  };
}

function listLobbies() {
  cleanup();
  const rows = db.prepare(`
    SELECT l.*, COALESCE(u.display_name, u.username, 'Host') AS host_name,
           (SELECT COUNT(*) FROM guess_lobby_players p WHERE p.lobby_code = l.code) AS player_count
    FROM guess_lobbies l LEFT JOIN users u ON u.id = l.host_id
    WHERE l.status = 'lobby' AND l.updated_at > ?
    ORDER BY l.updated_at DESC LIMIT 30
  `).all(now() - 10 * 60 * 1000);
  return rows.map((row) => {
    const animeIds = row.anime_ids ? JSON.parse(row.anime_ids) : [];
    const animeTitles = animeIds.length
      ? db.prepare(`SELECT COALESCE(title_english, title_romaji, title_native) AS title FROM anime WHERE id IN (${animeIds.map(() => '?').join(',')}) LIMIT 3`)
        .all(...animeIds).map((item) => item.title).filter(Boolean)
      : [];
    return {
      code: row.code,
      host: row.host_name,
      mode: row.mode,
      rounds: row.rounds,
      ante: Number(row.ante) || 0,
      players: row.player_count,
      maxPlayers: MP.maxPlayers,
      animeTitles
    };
  });
}

function resetLobby(userId, codeInput) {
  const lobby = lobbyRow(codeInput);
  if (!lobby) throw fail('No lobby with that code.', 'NOT_FOUND');
  if (lobby.host_id !== userId) throw fail('Only the host can restart the match.', 'INVALID');
  db.prepare(`
    UPDATE guess_lobbies
    SET status = 'lobby', round = 0, question = NULL, question_at = 0, reveal_at = 0, final_round = 0,
        pot = 0, updated_at = ?
    WHERE code = ?
  `).run(now(), lobby.code);
  db.prepare(`
    UPDATE guess_lobby_players
    SET lives = 3, score = 0, answered = 0, answer_index = NULL, correct = 0, answered_at = 0, eliminated = 0, staked = 0
    WHERE lobby_code = ?
  `).run(lobby.code);
  return getLobbyState(lobby.code, userId);
}

function leaveLobbyForUser(userId, code) {
  return leaveLobby(userId, code);
}

module.exports = {
  MARATHON,
  MP,
  startMarathon,
  resumeMarathon,
  marathonInfo,
  answerMarathon,
  createLobby,
  joinLobby,
  updateLobby,
  startLobby,
  resetLobby,
  answerLobby,
  getLobbyState,
  listLobbies,
  leaveLobby: leaveLobbyForUser
};
