'use strict';

// Global chat: message store, search, mention notifications, and the / commands
// (free player-to-player transfers). Everything here is server-authoritative --
// the client only renders what these functions return.
const {
  db, now, tx, getUser, getUserByUsername, notify, addActivity
} = require('./db');
const auth = require('./auth');
const game = require('./game');
const live = require('./live');

const BODY_MAX = 2000;
const PAGE_SIZE = 30;
const ONLINE_WINDOW = 5 * 60 * 1000;
const CURRENCIES = { yen: 'yen', '¥': 'yen', y: 'yen', ken: 'ken', '券': 'ken', k: 'ken' };
const MENTION_RE = /@([A-Za-z0-9_]{3,20})/g;
const SUMMARY_LIMIT = 90;

// One ping notification per sender/target pair per 10 minutes, so a chatty
// conversation cannot turn into a notification flood.
const mentionStamps = new Map();
const MENTION_WINDOW = 10 * 60 * 1000;

function codedError(message, code = 'INVALID') {
  const error = new Error(message);
  error.code = code;
  return error;
}

function displayName(row) {
  return row?.display_name || row?.username || 'Player';
}

// ---------------------------------------------------------------------------
// Message reads
// ---------------------------------------------------------------------------

const MESSAGE_SELECT = `
  SELECT m.id, m.user_id, m.body, m.reply_to, m.edited_at, m.deleted_at, m.is_system, m.created_at,
         u.username, u.display_name, u.level,
         r.body AS reply_body, r.deleted_at AS reply_deleted_at,
         ru.username AS reply_username, ru.display_name AS reply_name
  FROM chat_messages m
  LEFT JOIN users u ON u.id = m.user_id
  LEFT JOIN chat_messages r ON r.id = m.reply_to
  LEFT JOIN users ru ON ru.id = r.user_id
`;

function shapeMessage(row, viewerId) {
  const isMod = Number(row.is_system) === 2;
  return {
    id: row.id,
    body: row.deleted_at ? '' : row.body,
    createdAt: row.created_at,
    editedAt: row.edited_at || 0,
    deleted: Boolean(row.deleted_at),
    system: Boolean(row.is_system),
    systemKind: isMod ? 'broadcast' : row.is_system ? 'receipt' : null,
    mine: Boolean(row.user_id && row.user_id === viewerId),
    author: isMod ? {
      id: null,
      username: 'command',
      displayName: 'COMMAND // MODERATION',
      level: 99
    } : {
      id: row.user_id,
      username: row.username || 'player',
      displayName: displayName(row),
      level: row.level || 1
    },
    replyTo: row.reply_to ? {
      id: row.reply_to,
      username: row.reply_username || '',
      displayName: row.reply_name || row.reply_username || 'Player',
      body: row.reply_deleted_at ? '' : (row.reply_body || ''),
      deleted: Boolean(row.reply_deleted_at)
    } : null
  };
}

function onlineCount() {
  return db.prepare('SELECT COUNT(*) AS count FROM users WHERE last_seen >= ?').get(now() - ONLINE_WINDOW).count;
}

// Ephemeral "X is typing..." presence (in memory, short TTL).
const TYPING_TTL = 6500;
const typing = new Map();

function markTyping(user, isTyping) {
  if (!user?.id) return;
  if (isTyping) {
    const name = user.display_name || user.displayName || user.username || 'Player';
    typing.set(String(user.id), { name: String(name), until: now() + TYPING_TTL });
  } else {
    typing.delete(String(user.id));
  }
}

function typingNames(viewerId) {
  const stamp = now();
  const names = [];
  for (const [id, entry] of typing) {
    if (entry.until <= stamp) {
      typing.delete(id);
      continue;
    }
    if (id === String(viewerId)) continue;
    names.push(entry.name);
  }
  return names.slice(0, 4);
}

// Unread = messages from other people past this player's last read marker.
function unreadCount(userId) {
  return db.prepare(`
    SELECT COUNT(*) AS count FROM chat_messages m
    WHERE m.id > COALESCE((SELECT last_read_id FROM chat_reads WHERE user_id = ?), 0)
      AND (m.user_id IS NULL OR m.user_id <> ?)
  `).get(userId, userId).count;
}

function markRead(userId, messageId) {
  const target = Number(messageId) > 0 ? Number(messageId) : latestId();
  db.prepare(`
    INSERT INTO chat_reads (user_id, last_read_id) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)
  `).run(userId, target);
  return { unread: 0, lastReadId: target };
}

function latestId() {
  return db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM chat_messages').get().id;
}

function pageBefore(viewerId, beforeId, limit) {
  const rows = db.prepare(`${MESSAGE_SELECT} WHERE m.id < ? ORDER BY m.id DESC LIMIT ?`)
    .all(beforeId, limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  return { messages: page.map((row) => shapeMessage(row, viewerId)), hasMore };
}

function pageLatest(viewerId, limit) {
  const rows = db.prepare(`${MESSAGE_SELECT} ORDER BY m.id DESC LIMIT ?`).all(limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  return { messages: page.map((row) => shapeMessage(row, viewerId)), hasMore };
}

function listMessages(viewerId, options = {}) {
  const limit = Math.min(80, Math.max(1, Number(options.limit) || PAGE_SIZE));
  const before = Number(options.before);
  const after = Number(options.after);
  const around = Number(options.around);
  const since = Number(options.since);
  let result;
  if (Number.isInteger(around) && around > 0) {
    const half = Math.max(6, Math.floor(limit / 2));
    const older = pageBefore(viewerId, around, half);
    const newerRows = db.prepare(`${MESSAGE_SELECT} WHERE m.id >= ? ORDER BY m.id ASC LIMIT ?`)
      .all(around, limit);
    const messages = [...older.messages, ...newerRows.map((row) => shapeMessage(row, viewerId))];
    const seen = new Set();
    result = {
      messages: messages.filter((message) => (seen.has(message.id) ? false : seen.add(message.id))).slice(-limit - 1),
      hasMore: older.hasMore
    };
  } else if (Number.isInteger(after) && after >= 0) {
    const rows = db.prepare(`${MESSAGE_SELECT} WHERE m.id > ? ORDER BY m.id ASC LIMIT ?`)
      .all(after, limit);
    result = { messages: rows.map((row) => shapeMessage(row, viewerId)), hasMore: false };
  } else if (Number.isInteger(before) && before > 0) {
    result = pageBefore(viewerId, before, limit);
  } else {
    result = pageLatest(viewerId, limit);
  }
  // Live edits and deletions: rows touched since the caller's last sync that are
  // already in its loaded window (ids <= after), so a delete lands within one
  // poll instead of on the next page load.
  let changes = [];
  if (Number.isInteger(since) && since > 0) {
    const maxId = Number.isInteger(after) && after > 0 ? after : latestId();
    const rows = db.prepare(`
      ${MESSAGE_SELECT}
      WHERE m.id <= ? AND (m.edited_at > ? OR m.deleted_at > ?)
      ORDER BY m.id DESC LIMIT 60
    `).all(maxId, since, since);
    changes = rows.reverse().map((row) => shapeMessage(row, viewerId));
  }
  return {
    ...result,
    changes,
    latestId: latestId(),
    online: onlineCount(),
    typing: typingNames(viewerId),
    serverTime: now()
  };
}

function searchMessages(viewerId, rawQuery) {
  const query = String(rawQuery || '').trim().slice(0, 80);
  if (query.length < 2) throw codedError('Search needs at least 2 characters.');
  const like = `%${query.replace(/[%_\\]/g, '\\$&')}%`;
  const rows = db.prepare(`
    ${MESSAGE_SELECT}
    WHERE m.deleted_at = 0 AND m.body LIKE ? ESCAPE '\\'
    ORDER BY m.id DESC LIMIT 60
  `).all(like);
  return { query, messages: rows.map((row) => shapeMessage(row, viewerId)) };
}

// ---------------------------------------------------------------------------
// Message writes
// ---------------------------------------------------------------------------

function cleanBody(raw) {
  const body = String(raw ?? '').replace(/\r\n/g, '\n').trim();
  if (!body) throw codedError('Type a message first.');
  if (body.length > BODY_MAX) throw codedError(`Messages are limited to ${BODY_MAX} characters.`);
  return body;
}

function resolveReply(replyTo) {
  if (replyTo === null || replyTo === undefined || replyTo === '') return null;
  const id = Number(replyTo);
  if (!Number.isInteger(id) || id <= 0) throw codedError('Invalid reply target.');
  if (!db.prepare('SELECT id FROM chat_messages WHERE id = ?').get(id)) {
    throw codedError('The message you are replying to no longer exists.', 'NOT_FOUND');
  }
  return id;
}

function pingMentions(author, body) {
  const handles = new Set();
  for (const match of body.matchAll(MENTION_RE)) handles.add(match[1].toLowerCase());
  if (!handles.size) return [];
  const pinged = [];
  const stamp = now();
  for (const handle of [...handles].slice(0, 8)) {
    const target = getUserByUsername(handle);
    if (!target || target.id === author.id) continue;
    const key = `${author.id}:${target.id}`;
    if (stamp - (mentionStamps.get(key) || 0) < MENTION_WINDOW) continue;
    mentionStamps.set(key, stamp);
    notify(target.id, `${displayName(author)} pinged you in Global Chat: “${body.replace(/\s+/g, ' ').slice(0, SUMMARY_LIMIT)}”`, 'info');
    pinged.push(target.username);
  }
  if (mentionStamps.size > 4000) {
    for (const [key, value] of mentionStamps) if (stamp - value > MENTION_WINDOW) mentionStamps.delete(key);
  }
  return pinged;
}

function assertNotMuted(user) {
  const mutedUntil = Number(user?.muted_until || 0);
  if (mutedUntil === -1) throw codedError('You are permanently muted in Global Chat.', 'FORBIDDEN');
  if (mutedUntil > now()) {
    const mins = Math.max(1, Math.ceil((mutedUntil - now()) / 60000));
    throw codedError(`You are muted in Global Chat for ${mins} more minute${mins === 1 ? '' : 's'}.`, 'FORBIDDEN');
  }
}

function createMessage(user, rawBody, replyTo, meta = {}) {
  assertNotMuted(user);
  const body = cleanBody(rawBody);
  const reply = resolveReply(replyTo);
  const stamp = now();
  const result = db.prepare(`
    INSERT INTO chat_messages (user_id, body, reply_to, created_at)
    VALUES (?, ?, ?, ?)
  `).run(user.id, body, reply, stamp);
  const mentioned = meta.notifyMentions === false ? [] : pingMentions(user, body);
  if (reply) {
    const parent = db.prepare('SELECT user_id FROM chat_messages WHERE id = ?').get(reply);
    if (parent && parent.user_id !== user.id) {
      notify(parent.user_id, `${displayName(user)} replied to your message in Global Chat.`, 'info');
    }
  }
  const row = db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(Number(result.lastInsertRowid));
  // Chat traffic belongs in the moderation feed like every other player action.
  try {
    live.pushEvent('chat', {
      userId: user.id,
      username: user.username,
      displayName: displayName(user),
      message: `Global Chat: ${body.slice(0, 160)}`
    });
  } catch (_) { /* telemetry must never break a message */ }
  return { message: shapeMessage(row, user.id), mentioned };
}

function editMessage(user, messageId, rawBody) {
  assertNotMuted(user);
  const id = Number(messageId);
  const row = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id);
  if (!row || row.deleted_at) throw codedError('Message not found.', 'NOT_FOUND');
  if (row.is_system) throw codedError('System receipts cannot be edited.', 'FORBIDDEN');
  if (row.user_id !== user.id) throw codedError('You can only edit your own messages.', 'FORBIDDEN');
  const body = cleanBody(rawBody);
  if (body === row.body) {
    const same = db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(id);
    return { message: shapeMessage(same, user.id), changed: false };
  }
  db.prepare('UPDATE chat_messages SET body = ?, edited_at = ? WHERE id = ?').run(body, now(), id);
  const updated = db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(id);
  return { message: shapeMessage(updated, user.id), changed: true };
}

function deleteMessage(user, messageId) {
  const id = Number(messageId);
  const row = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id);
  if (!row || row.deleted_at) throw codedError('Message not found.', 'NOT_FOUND');
  if (row.is_system) throw codedError('System receipts cannot be deleted.', 'FORBIDDEN');
  if (row.user_id !== user.id) throw codedError('You can only delete your own messages.', 'FORBIDDEN');
  db.prepare("UPDATE chat_messages SET body = '', deleted_at = ?, edited_at = 0 WHERE id = ?").run(now(), id);
  const updated = db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(id);
  return { message: shapeMessage(updated, user.id) };
}

// ---------------------------------------------------------------------------
// Suggestions
// ---------------------------------------------------------------------------

function likeTerm(raw) {
  return `%${String(raw || '').trim().replace(/[%_\\]/g, '\\$&')}%`;
}

function findPeople(viewerId, rawQuery) {
  const query = String(rawQuery || '').trim().replace(/^@/, '').slice(0, 30);
  const like = likeTerm(query);
  const rows = db.prepare(`
    SELECT id, username, display_name, level, last_seen FROM users
    WHERE id <> ? AND (username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\')
    ORDER BY last_seen DESC, username ASC LIMIT 8
  `).all(viewerId, like, like);
  return rows.map((row) => ({
    id: row.id,
    username: row.username,
    displayName: displayName(row),
    level: row.level || 1,
    online: row.last_seen >= now() - ONLINE_WINDOW
  }));
}

function findGiftables(userId, rawQuery) {
  const query = String(rawQuery || '').trim().slice(0, 40);
  const like = likeTerm(query);
  const rows = db.prepare(`
    SELECT r.id AS roster_id, r.level, r.rarity, c.name_full, c.image_medium
    FROM roster r
    JOIN characters c ON c.id = r.character_id
    WHERE r.user_id = ? AND r.status = 'active' AND c.name_full LIKE ? ESCAPE '\\'
    ORDER BY r.level DESC, c.name_full ASC LIMIT 8
  `).all(userId, like);
  return rows.map((row) => ({
    rosterId: row.roster_id,
    name: row.name_full,
    rarity: row.rarity,
    level: row.level,
    image: row.image_medium || ''
  }));
}

// ---------------------------------------------------------------------------
// Slash commands
// ---------------------------------------------------------------------------

function parseAmount(raw) {
  const text = String(raw || '').trim().replace(/[, _]/g, '');
  const match = /^(\d+(?:\.\d+)?)([kmbt])?$/i.exec(text);
  if (!match) throw codedError(`“${raw}” is not a valid amount. Try 1k, 2.5M or 500.`);
  const multiplier = { k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[(match[2] || '').toLowerCase()] || 1;
  const value = Math.floor(Number(match[1]) * multiplier);
  if (!Number.isFinite(value) || value <= 0) throw codedError('The amount must be a positive number.');
  if (value > 1e15) throw codedError('That amount is beyond the ledger limit.');
  return value;
}

function resolvePlayer(token) {
  const handle = String(token || '').replace(/^@/, '').trim();
  if (!handle) throw codedError('Mention a player, e.g. /send @player yen 1k.');
  const byUsername = getUserByUsername(handle);
  if (byUsername) return byUsername;
  const byDisplay = db.prepare('SELECT * FROM users WHERE display_name = ? COLLATE NOCASE').all(handle);
  if (byDisplay.length === 1) return byDisplay[0];
  if (byDisplay.length > 1) throw codedError(`More than one player is called “${handle}”. Use their @username.`);
  throw codedError(`@${handle} is not on the network.`, 'NOT_FOUND');
}

function formatAmount(value, currency) {
  return currency === 'yen' ? `¥${value.toLocaleString('en-US')}` : `${value.toLocaleString('en-US')} KEN`;
}

function helpPayload() {
  return {
    kind: 'help',
    title: 'COMMAND DECK',
    message: 'Free player-to-player transfers, straight from chat.',
    rows: [
      { label: '/send', value: '@player yen|ken 1k' },
      { label: '/give', value: '@player character name' },
      { label: '/help', value: 'this card' }
    ],
    system: [
      '### COMMAND DECK',
      'Free transfers, straight from Global Chat. Nothing is posted publicly — only you see the receipt.',
      '- `/send @player yen 1k` — send Yen. Abbreviations: **k**, **M**, **B**, **T**.',
      '- `/send @player ken 1` — send Ken.',
      '- `/give @player character name` — hand one of your characters over for free.',
      '- `/help` — this card.',
      '',
      '> Type `@` to ping someone. Type `/` for the command palette.'
    ].join('\n')
  };
}

function commandSend(user, rest) {
  const parts = String(rest || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length !== 3) {
    throw codedError('Usage: /send @player [yen|ken] [amount] — e.g. /send @alice yen 2.5k.');
  }
  if (!parts[0].startsWith('@')) throw codedError('The first argument must be a player, e.g. @alice.');
  const target = resolvePlayer(parts[0]);
  if (target.id === user.id) throw codedError('You cannot send currency to yourself.');
  const currencyKey = CURRENCIES[parts[1].toLowerCase()];
  const currency = currencyKey || CURRENCIES[parts[2].toLowerCase()];
  const amountToken = currencyKey ? parts[2] : parts[1];
  if (!currency) throw codedError('Pick a currency: yen or ken.');
  const amount = parseAmount(amountToken);
  const sender = getUser(user.id);
  if (!sender) throw codedError('Player record not found.', 'NOT_FOUND');
  if ((sender[currency] || 0) < amount) {
    throw codedError(`Insufficient funds. You hold ${formatAmount(sender[currency] || 0, currency)}.`, 'INSUFFICIENT_FUNDS');
  }
  let message;
  tx(() => {
    game.addCurrency(user.id, currency, -amount, 'chat_transfer', { to: target.id, toName: target.username });
    game.addCurrency(target.id, currency, amount, 'chat_transfer', { from: user.id, fromName: user.username });
    addActivity(user.id, 'transfer', `Sent ${formatAmount(amount, currency)} to @${target.username}.`, { to: target.id });
    addActivity(target.id, 'transfer', `Received ${formatAmount(amount, currency)} from @${user.username}.`, { from: user.id });
    notify(target.id, `${displayName(user)} sent you ${formatAmount(amount, currency)} in Global Chat.`, 'success');
    // Posted as a real chat message so the whole channel sees the transfer.
    message = postSystemMessage(user.id, `**Transfer complete.** Sent **${formatAmount(amount, currency)}** to @${target.username}.`);
  });
  const fresh = getUser(user.id);
  return {
    kind: 'receipt',
    command: 'send',
    title: 'TRANSFER COMPLETE',
    receiptText: `Sent ${formatAmount(amount, currency)} to @${target.username}.`,
    rows: [
      { label: 'RECIPIENT', value: `@${target.username}` },
      { label: 'SENT', value: `-${formatAmount(amount, currency)}`, tone: 'bad' },
      { label: 'YOUR BALANCE', value: formatAmount(fresh[currency] || 0, currency) }
    ],
    chatMessage: message,
    user: publicUser(fresh)
  };
}

// A chat-visible receipt row (transfer/gift). System rows are immutable and are
// rendered with their own tag instead of the normal author tools.
function postSystemMessage(userId, body, kindCode = 1) {
  const result = db.prepare(
    'INSERT INTO chat_messages (user_id, body, created_at, is_system) VALUES (?, ?, ?, ?)'
  ).run(userId || null, body, now(), Number(kindCode) === 2 ? 2 : 1);
  const row = db.prepare(`${MESSAGE_SELECT} WHERE m.id = ?`).get(Number(result.lastInsertRowid));
  return shapeMessage(row, userId);
}

function publicUser(row) {
  return auth.publicUser(row);
}

function commandGive(user, rest) {
  const text = String(rest || '').trim();
  const split = /^(@[A-Za-z0-9_]{2,20})\s+([\s\S]+)$/.exec(text);
  if (!split) throw codedError('Usage: /give @player [character name] — e.g. /give @alice Frieren.');
  const target = resolvePlayer(split[1]);
  if (target.id === user.id) throw codedError('You cannot give a character to yourself.');
  const wanted = split[2].trim();
  if (wanted.length < 2) throw codedError('Type at least 2 characters of the character name.');

  const exact = db.prepare(`
    SELECT r.*, c.name_full, c.rarity FROM roster r
    JOIN characters c ON c.id = r.character_id
    WHERE r.user_id = ? AND r.status = 'active' AND lower(c.name_full) = lower(?)
  `).all(user.id, wanted);
  let matches = exact;
  if (!matches.length) {
    const like = `%${wanted.replace(/[%_\\]/g, '\\$&')}%`;
    matches = db.prepare(`
      SELECT r.*, c.name_full, c.rarity FROM roster r
      JOIN characters c ON c.id = r.character_id
      WHERE r.user_id = ? AND r.status = 'active' AND c.name_full LIKE ? ESCAPE '\\'
      LIMIT 6
    `).all(user.id, like);
  }
  if (!matches.length) throw codedError(`You do not own a character matching “${wanted}”.`, 'NOT_FOUND');
  if (matches.length > 1) {
    const names = [...new Set(matches.map((row) => row.name_full))].slice(0, 4);
    throw codedError(`That matches ${matches.length} of your characters: ${names.join(', ')}. Use the full name.`);
  }
  const row = matches[0];
  const quest = db.prepare("SELECT id FROM quests WHERE roster_id = ? AND status = 'active'").get(row.id);
  const idle = db.prepare("SELECT id FROM idle_work WHERE roster_id = ? AND status = 'active'").get(row.id);
  if (quest || idle) throw codedError(`${row.name_full} is deployed on work. Recall them first.`, 'INVALID');

  const recipient = getUser(target.id);
  if (game.rosterCount(target.id) >= (recipient.roster_slots || 30)) {
    throw codedError(`@${target.username}'s roster is full.`, 'ROSTER_FULL');
  }

  let message;
  tx(() => {
    db.prepare("UPDATE roster SET user_id = ?, source = 'gift', acquired_at = ? WHERE id = ?")
      .run(target.id, now(), row.id);
    db.prepare('DELETE FROM wishlist WHERE user_id = ? AND character_id = ?').run(target.id, row.character_id);
    addActivity(user.id, 'gift', `Gifted ${row.name_full} to @${target.username}.`, { to: target.id, rosterId: row.id });
    addActivity(target.id, 'gift', `Received ${row.name_full} from @${user.username}.`, { from: user.id, rosterId: row.id });
    notify(target.id, `${displayName(user)} gifted you ${row.name_full}.`, 'success');
    // Posted as a real chat message so the whole channel sees the gift.
    message = postSystemMessage(user.id, `**Character transferred.** **${row.name_full}** (LV.${row.level} ${row.rarity}) now belongs to @${target.username}.`);
  });
  return {
    kind: 'receipt',
    command: 'give',
    title: 'CHARACTER TRANSFERRED',
    receiptText: `Gifted ${row.name_full} to @${target.username}.`,
    rows: [
      { label: 'CHARACTER', value: row.name_full },
      { label: 'RARITY', value: row.rarity || 'Common' },
      { label: 'LEVEL', value: `LV.${row.level}` },
      { label: 'RECIPIENT', value: `@${target.username}` }
    ],
    chatMessage: message,
    user: publicUser(getUser(user.id)),
    rosterChanged: true
  };
}

function runCommand(user, rawText) {
  const text = String(rawText || '').trim();
  const match = /^\/([A-Za-z]+)\b\s*([\s\S]*)$/.exec(text);
  if (!match) throw codedError('Commands start with a slash, e.g. /help.');
  const name = match[1].toLowerCase();
  if (name === 'help') return helpPayload();
  assertNotMuted(user);
  if (name === 'send') return commandSend(user, match[2]);
  if (name === 'give') return commandGive(user, match[2]);
  throw codedError(`Unknown command /${name}. Type /help to see what exists.`);
}

module.exports = {
  PAGE_SIZE,
  BODY_MAX,
  listMessages,
  unreadCount,
  markRead,
  createMessage,
  editMessage,
  deleteMessage,
  searchMessages,
  findPeople,
  findGiftables,
  runCommand,
  postSystemMessage,
  parseAmount,
  onlineCount,
  markTyping,
  typingNames
};
