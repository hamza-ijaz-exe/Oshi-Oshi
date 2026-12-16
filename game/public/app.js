'use strict';

const state = {
  token: null,
  user: null,
  bootstrap: null,
  view: 'dashboard',
  navKey: 'dashboard',
  loginMode: 'login',
  clockOffset: 0,
  spotlight: null,
  dashboard: null,
  summon: null,
  summonKind: 'ken',
  summonBannerId: null,
  search: { q: '', page: 1, rarity: '', result: null },
  import: { q: '', page: 1, pages: 1, rows: [], total: 0 },
  importJob: null,
  importProgress: null,
  importPreview: null,
  importPoll: null,
  roster: { filter: 'all', data: null, selecting: false, selected: new Set() },
  needs: { filter: 'all', rarity: '', q: '' },
  collections: { list: [], openId: null, edit: null, draftColor: '#4cd7f6' },
  auctions: { data: null, slot: 1 },
  market: { data: null, tab: 'browse', q: '', rarity: '', sort: 'ending', sell: { ids: new Set(), q: '', hours: 24, ask: { yen: '', en: '', ken: '' } } },
  work: null,
  drops: null,
  dropsOlder: [],
  dropsHasMore: false,
  dropsScrollInit: false,
  dropsTimer: null,
  dropsSig: '',
  dropsSeen: new Set(),
  guess: null,
  guessResult: null,
  viewRequest: 0,
  modalTimers: [],
  modalTimeouts: [],
  guessUnlockTimer: null,
  guessUnlockAt: 0,
  announceUnread: 0,
  chatUnread: 0,
  upkeepShownDay: 0,
  socialPoll: null,
  pingTimer: null,
  pingBound: false,
  announcements: { list: [], unread: 0, filter: 'all', latestId: 0 },
  chat: {
    messages: [], system: [], latestId: 0, hasMore: false, online: 0,
    replyTo: null, editing: null, draft: '', poll: null, pollBusy: false, since: 0,
    olderBusy: false, newCount: 0, busy: false,
    typing: [], typingOn: false, typingSentAt: 0, typingTimer: null,
    search: { open: false, q: '', messages: [], busy: false },
    suggestions: { open: false, items: [], index: 0, label: '', key: '', loading: false },
    suggestTimer: null
  }
};

const PLACEHOLDER = "data:image/svg+xml;charset=UTF-8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 400'%3E%3Cdefs%3E%3ClinearGradient id='g' x1='0' y1='0' x2='1' y2='1'%3E%3Cstop stop-color='%23202838'/%3E%3Cstop offset='1' stop-color='%2310141b'/%3E%3C/linearGradient%3E%3C/defs%3E%3Crect width='300' height='400' fill='url(%23g)'/%3E%3Cpath d='M0 100h300M0 200h300M0 300h300M100 0v400M200 0v400' stroke='%234cd7f6' stroke-opacity='.08'/%3E%3Ccircle cx='150' cy='160' r='55' fill='%23384a5e'/%3E%3Cpath d='M62 360c16-72 56-106 88-106s72 34 88 106' fill='%232f4053'/%3E%3Ctext x='150' y='386' text-anchor='middle' fill='%236b7a8f' font-family='monospace' font-size='13' letter-spacing='3'%3ESIGNAL%20LOST%3C/text%3E%3C/svg%3E";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
const number = new Intl.NumberFormat('en-US');
const compactNumber = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}

function attr(value) {
  return esc(value);
}

function safeImage(url) {
  if (!url) return PLACEHOLDER;
  return /^https?:\/\//i.test(url) || url.startsWith('data:image/') ? url : PLACEHOLDER;
}

function icon(name, className = '') {
  return `<svg class="icon ${className}" aria-hidden="true"><use href="#icon-${attr(name)}"></use></svg>`;
}

function hydrateIcons(root = document) {
  $$('[data-icon]', root).forEach((element) => {
    element.innerHTML = icon(element.dataset.icon);
  });
}

function serverNow() {
  return Date.now() + state.clockOffset;
}

function syncClock(serverTime) {
  if (Number.isFinite(Number(serverTime))) state.clockOffset = Number(serverTime) - Date.now();
}

function num(value) {
  return number.format(Math.round(Number(value) || 0));
}

function compact(value) {
  return compactNumber.format(Number(value) || 0);
}

function currency(value, type) {
  const symbol = type === 'ken' ? '券' : type === 'en' ? '◈' : '¥';
  return `${symbol}${compact(value)}`;
}

function currencyExact(value, type) {
  const symbol = type === 'ken' ? '券' : type === 'en' ? '◈' : '¥';
  return `${symbol}${num(value)}`;
}

function currencyName(type) {
  if (type === 'en') return 'En';
  return type === 'ken' ? 'Ken' : 'Yen';
}

function clock(ms) {
  if (!ms || ms <= 0) return 'READY';
  const total = Math.ceil(ms / 1000);
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${String(hours).padStart(2, '0')}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${String(minutes).padStart(2, '0')}m ${String(seconds).padStart(2, '0')}s`;
}

function timeAgo(stamp) {
  const diff = Math.max(0, serverNow() - Number(stamp || 0));
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return `${Math.floor(diff / 86400000)}d ago`;
}

function percent(value, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, Math.round((Number(value) / Number(total)) * 100)));
}

function initials(value) {
  const text = String(value || 'K').trim();
  const pieces = text.split(/[\s_-]+/).filter(Boolean);
  return (pieces.length > 1 ? pieces[0][0] + pieces[1][0] : text.slice(0, 2)).toUpperCase();
}

function rarityClass(rarity) {
  return `rarity-${String(rarity || 'Common')}`;
}

// ===== Lightweight markdown (announcements + chat) =====
// Deliberately not a full parser: headings, bold, italic, strike, inline code,
// fenced code, lists, quotes, rules and safe links. Everything is escaped before
// formatting, so nothing in a message can inject markup.
function mdInline(text) {
  const codes = [];
  let out = esc(text).replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0001${codes.length - 1}\u0001`;
  });
  out = out
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+)~~/g, '<del>$1</del>')
    .replace(/(^|[^\w*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/(^|[^\w_])_([^_\n]+)_/g, '$1<em>$2</em>')
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) =>
      `<a class="md-link" href="${attr(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  return out.replace(/\u0001(\d+)\u0001/g, (_, index) => `<code class="md-code">${codes[Number(index)]}</code>`);
}

function renderMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let para = [];
  let list = '';
  let listItems = [];
  let quote = [];
  let fenced = false;
  let code = [];

  const flushPara = () => {
    if (!para.length) return;
    out.push(`<p>${mdInline(para.join('\n')).replace(/\n/g, '<br>')}</p>`);
    para = [];
  };
  const flushList = () => {
    if (!list) return;
    out.push(`<${list} class="md-list">${listItems.map((item) => `<li>${mdInline(item)}</li>`).join('')}</${list}>`);
    list = '';
    listItems = [];
  };
  const flushQuote = () => {
    if (!quote.length) return;
    out.push(`<blockquote class="md-quote">${quote.map((line) => mdInline(line)).join('<br>')}</blockquote>`);
    quote = [];
  };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*```/.test(line)) {
      if (fenced) {
        out.push(`<pre class="md-pre"><code>${esc(code.join('\n'))}</code></pre>`);
        code = [];
        fenced = false;
      } else {
        flushAll();
        fenced = true;
      }
      continue;
    }
    if (fenced) { code.push(raw); continue; }
    if (!line.trim()) { flushAll(); continue; }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) {
      flushAll();
      const depth = heading[1].length;
      out.push(`<h${depth + 2} class="md-h md-h${depth}">${mdInline(heading[2])}</h${depth + 2}>`);
      continue;
    }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line.trim())) { flushAll(); out.push('<hr class="md-hr">'); continue; }
    const quoted = /^>\s?(.*)$/.exec(line);
    if (quoted) { flushPara(); flushList(); quote.push(quoted[1]); continue; }
    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (bullet) {
      flushPara(); flushQuote();
      if (list !== 'ul') { flushList(); list = 'ul'; }
      listItems.push(bullet[1]);
      continue;
    }
    const numbered = /^\d+\.\s+(.+)$/.exec(line);
    if (numbered) {
      flushPara(); flushQuote();
      if (list !== 'ol') { flushList(); list = 'ol'; }
      listItems.push(numbered[1]);
      continue;
    }
    if (list || quote.length) flushAll();
    para.push(line);
  }
  if (fenced && code.length) out.push(`<pre class="md-pre"><code>${esc(code.join('\n'))}</code></pre>`);
  flushAll();
  return out.join('') || '<p class="md-empty">Nothing here yet.</p>';
}

function stripMarkdown(text) {
  return String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' code ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[-*]\s+/gm, '')
    .replace(/^\d+\.\s+/gm, '')
    .replace(/[*_~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ===== Announcements =====
const ANNOUNCE_KINDS = [
  { id: 'update', label: 'UPDATES', icon: 'refresh' },
  { id: 'event', label: 'EVENTS', icon: 'flame' },
  { id: 'alert', label: 'ALERTS', icon: 'alert' },
  { id: 'info', label: 'INTEL', icon: 'layers' }
];

function announceKind(kind) {
  return ANNOUNCE_KINDS.find((entry) => entry.id === kind) || ANNOUNCE_KINDS[3];
}

function paintSocialChrome() {
  const unread = Math.max(0, Number(state.announceUnread) || 0);
  $$('[data-announce-badge]').forEach((element) => {
    element.textContent = unread > 99 ? '99+' : String(unread);
    element.classList.toggle('hidden', unread === 0);
  });
  $$('[data-announce-dot]').forEach((element) => {
    element.classList.toggle('hidden', unread === 0);
  });
}

// Sidebar/topbar marker for unread Global Chat messages.
function paintChatChrome() {
  const unread = Math.max(0, Number(state.chatUnread) || 0);
  $$('[data-chat-badge]').forEach((element) => {
    element.textContent = unread > 99 ? '99+' : String(unread);
    element.classList.toggle('hidden', unread === 0);
  });
  $$('[data-chat-dot]').forEach((element) => {
    element.classList.toggle('hidden', unread === 0);
  });
}

function startSocialPoll() {
  if (state.socialPoll) clearInterval(state.socialPoll);
  state.socialPoll = setInterval(pollSocial, 30000);
}

function stopSocialPoll() {
  if (!state.socialPoll) return;
  clearInterval(state.socialPoll);
  state.socialPoll = null;
}

async function pollSocial() {
  if (!state.token || document.hidden) return;
  try {
    const [data, chatData] = await Promise.all([
      api('/announcements/unread'),
      // The chat dot only needs polling while the channel is closed.
      state.view === 'chat' ? Promise.resolve(null) : api('/chat/unread').catch(() => null)
    ]);
    state.announceUnread = Number(data.unread) || 0;
    paintSocialChrome();
    if (chatData) {
      state.chatUnread = Number(chatData.unread) || 0;
      paintChatChrome();
    }
    if (state.view === 'announcements' && Number(data.latestId) > state.announcements.latestId) {
      await loadAnnouncements();
    }
  } catch (_) {
    // A failed background poll must never interrupt the player.
  }
}

function renderAnnouncements() {
  const feed = state.announcements;
  const list = feed.list;
  const filter = feed.filter;
  const unread = Number(feed.unread) || 0;
  const counts = {};
  for (const item of list) counts[item.kind] = (counts[item.kind] || 0) + 1;
  const visible = filter === 'all' ? list : list.filter((item) => item.kind === filter);
  const filters = [{ id: 'all', label: 'ALL', count: list.length, icon: 'grid' }].concat(
    ANNOUNCE_KINDS.map((kind) => ({ ...kind, count: counts[kind.id] || 0 }))
  );
  const main = $('#main');
  main.innerHTML = `
    <section class="social-hero announce-hero">
      <div class="social-hero-orb" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="social-hero-main">
        <span class="social-glyph announce-glyph">${icon('megaphone')}</span>
        <div>
          <p class="eyebrow accent">BROADCAST UPLINK // READ ONLY</p>
          <h2>Dispatches from command</h2>
          <p class="social-copy">Patch notes, network events and live alerts. A new dispatch lights a red pulse on the rail until you open this channel.</p>
        </div>
      </div>
      <div class="social-stats">
        <div><span>LOGGED</span><strong>${num(list.length)}</strong></div>
        <div><span>UNREAD</span><strong id="announce-unread-count" class="${unread ? 'is-hot' : ''}">${num(unread)}</strong></div>
        <div><span>FEED</span><strong class="is-live">LIVE</strong></div>
      </div>
    </section>
    <div class="announce-toolbar">
      <div class="segmented announce-filters" role="tablist" aria-label="Announcement filters">
        ${filters.map((entry) => `<button type="button" class="announce-filter ${filter === entry.id ? 'active' : ''}" data-action="announce-filter" data-filter="${attr(entry.id)}" role="tab" aria-selected="${filter === entry.id}">${icon(entry.icon)}<span>${esc(entry.label)}</span><b>${num(entry.count)}</b></button>`).join('')}
      </div>
      <button class="btn btn-ghost btn-sm" data-action="announce-refresh">${icon('refresh')} REFRESH FEED</button>
    </div>
    <div class="announce-feed">
      ${visible.length ? visible.map(announcementCard).join('') : `<div class="empty announce-empty">${icon('megaphone')}<strong>No dispatches in this channel.</strong>Command has not logged anything here yet.</div>`}
    </div>`;
  hydrateIcons(main);
}

function announcementCard(item) {
  const kind = announceKind(item.kind);
  const created = Number(item.createdAt) || Date.now();
  return `
    <article class="announce-card kind-${attr(kind.id)} ${item.read ? '' : 'is-unread'}">
      <header class="announce-head">
        <span class="announce-kind">${icon(kind.icon)} ${esc(kind.label)}</span>
        ${item.pinned ? `<span class="announce-pin">${icon('pin')} PINNED</span>` : ''}
        ${item.edited ? `<span class="announce-edited">${icon('edit')} EDITED</span>` : ''}
        ${item.read ? '' : '<span class="announce-new">NEW</span>'}
        <time class="announce-time" title="${attr(new Date(created).toLocaleString())}">${timeAgo(created)}</time>
      </header>
      <h3 class="announce-title">${esc(item.title)}</h3>
      <div class="announce-body md">${renderMarkdown(item.body)}</div>
      <footer class="announce-foot">
        <span>${icon('shield')} ${esc(item.author || 'COMMAND')}</span>
        <span>${esc(new Date(created).toLocaleString([], { month: 'short', day: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }))}</span>
      </footer>
    </article>`;
}

async function loadAnnouncements(options = {}) {
  if (!state.token) return;
  const data = await api('/announcements');
  // Guard against a slow response landing after the player switched channels.
  if (options.request !== undefined && options.request !== state.viewRequest) return;
  if (!options.request && state.view !== 'announcements') return;
  state.announcements.list = data.announcements || [];
  state.announcements.unread = Number(data.unread) || 0;
  state.announcements.latestId = state.announcements.list.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0);
  renderAnnouncements();
  markAnnouncementsRead();
}

async function markAnnouncementsRead() {
  if (!state.announcements.unread) { paintSocialChrome(); return; }
  try {
    await api('/announcements/read-all', { method: 'POST' });
    state.announcements.unread = 0;
    state.announcements.list.forEach((item) => { item.read = true; });
    state.announceUnread = 0;
    if (state.bootstrap) state.bootstrap.announcementsUnread = 0;
    const counter = $('#announce-unread-count');
    if (counter) { counter.textContent = '0'; counter.classList.remove('is-hot'); }
    $$('.announce-card.is-unread').forEach((card) => {
      card.classList.remove('is-unread');
      card.querySelector('.announce-new')?.remove();
    });
    paintSocialChrome();
  } catch (_) {
    // Silent: the badge retries on the next poll.
  }
}

// ===== Global chat =====
const CHAT_MAX = 2000;
const CHAT_COMMANDS = [
  { label: '/send', meta: 'Send Yen or Ken to a player for free', insert: '/send ', glyph: '¥' },
  { label: '/give', meta: 'Hand one of your characters to a player', insert: '/give ', glyph: '★' },
  { label: '/help', meta: 'Show the command reference', insert: '/help', glyph: '?' }
];

function chatTime(stamp) {
  try {
    return new Date(Number(stamp)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch (_) {
    return '';
  }
}

function chatNearBottom() {
  const log = $('#chat-log');
  if (!log) return true;
  return log.scrollHeight - log.scrollTop - log.clientHeight < 140;
}

function scrollChatToBottom() {
  const log = $('#chat-log');
  if (log) log.scrollTop = log.scrollHeight;
  state.chat.newCount = 0;
  $('#chat-jump')?.classList.add('hidden');
}

function chatMessageHtml(message) {
  const author = message.author || {};
  const name = author.displayName || author.username || 'Player';
  const mine = Boolean(message.mine);
  const deleted = Boolean(message.deleted);
  const reply = message.replyTo;

  // System rows: transfer/gift receipts and moderation broadcasts.
  if (message.system) {
    const kind = message.systemKind || (/character transferred/i.test(message.body || '') ? 'receipt' : 'receipt');
    const broadcast = kind === 'broadcast';
    const label = broadcast ? 'COMMAND' : /character transferred/i.test(message.body || '') ? 'GIFT' : 'TRANSFER';
    const glyph = broadcast ? 'shield' : label === 'GIFT' ? 'star' : 'bolt';
    return `
      <article class="chat-msg is-system ${broadcast ? 'is-broadcast' : ''}" data-message-id="${attr(message.id)}">
        <span class="chat-avatar is-system" aria-hidden="true">${icon(glyph)}</span>
        <div class="chat-msg-main">
          <header class="chat-msg-head">
            <strong>${esc(name)}</strong>
            <span class="chat-handle">@${esc(author.username || 'player')}</span>
            <span class="chat-system-label">${label}</span>
            <time title="${attr(new Date(Number(message.createdAt)).toLocaleString())}">${chatTime(message.createdAt)}</time>
          </header>
          <div class="chat-text">${chatBodyHtml(message.body)}</div>
        </div>
      </article>`;
  }

  return `
    <article class="chat-msg ${mine ? 'is-mine' : ''} ${deleted ? 'is-deleted' : ''}" data-message-id="${attr(message.id)}">
      <span class="chat-avatar${mine ? ' is-mine' : ''}">${esc(initials(name))}<small>${esc(author.level || 1)}</small></span>
      <div class="chat-msg-main">
        <header class="chat-msg-head">
          <strong>${esc(name)}</strong>
          <span class="chat-handle">@${esc(author.username || 'player')}</span>
          <time title="${attr(new Date(Number(message.createdAt)).toLocaleString())}">${chatTime(message.createdAt)}</time>
          ${message.editedAt && !deleted ? '<span class="chat-edited">EDITED</span>' : ''}
        </header>
        ${reply && !deleted ? `<button type="button" class="chat-reply-quote" data-action="chat-jump" data-id="${attr(reply.id)}"><span>${icon('reply')} @${esc(reply.username || 'player')}</span><em>${esc(stripMarkdown(reply.body || (reply.deleted ? 'deleted message' : '')).slice(0, 96))}</em></button>` : ''}
        <div class="chat-text">${deleted ? '<em class="chat-deleted">This message was deleted</em>' : chatBodyHtml(message.body)}</div>
        ${deleted ? '' : `<div class="chat-msg-tools">
          <button type="button" data-action="chat-reply" data-id="${attr(message.id)}">${icon('reply')} REPLY</button>
          ${mine ? `<button type="button" data-action="chat-edit" data-id="${attr(message.id)}">${icon('edit')} EDIT</button>
          <button type="button" class="is-danger" data-action="chat-delete" data-id="${attr(message.id)}">${icon('trash')} DELETE</button>` : ''}
        </div>`}
      </div>
    </article>`;
}

function chatBodyHtml(body) {
  let html = mdInline(body).replace(/\n/g, '<br>');
  html = html.replace(/(^|[\s(])@([A-Za-z0-9_]{3,20})/g, (_, lead, name) => `${lead}<span class="chat-mention">@${name}</span>`);
  return html;
}

function chatOlderHtml() {
  return state.chat.hasMore
    ? `<button class="btn btn-ghost btn-sm chat-older-btn" data-action="chat-older">${icon('chevron-up')} LOAD OLDER MESSAGES</button>`
    : '<span class="chat-start">START OF TRANSMISSION</span>';
}

function paintChatOlder() {
  const holder = $('#chat-older');
  if (holder) holder.innerHTML = chatOlderHtml();
}

function chatSystemHtml(data, rawText) {
  const command = String(rawText || '').trim().split(/\s+/)[0] || '/command';
  const text = data.system || data.message || '';
  const source = Array.isArray(text) ? text.join('\n') : text;
  return `<div class="chat-system">
    <header><span class="chat-system-tag">${icon('lock')} ONLY YOU</span><span class="chat-system-cmd">${esc(command)}</span><span class="chat-system-time">${chatTime(Date.now())}</span></header>
    <div class="chat-system-body md">${renderMarkdown(source)}</div>
  </div>`;
}

function paintChatSystems() {
  // Cards live inside the stream, so they sit where they were posted and newer
  // messages flow underneath them like any other message.
  const stream = $('#chat-stream');
  const entry = state.chat.system[state.chat.system.length - 1];
  if (stream && entry) stream.insertAdjacentHTML('beforeend', entry.html);
}

function chatStreamHtml() {
  return state.chat.messages.map(chatMessageHtml).join('') + state.chat.system.map((entry) => entry.html).join('');
}

function fillChat() {
  paintChatOlder();
  const stream = $('#chat-stream');
  if (stream) stream.innerHTML = chatStreamHtml();
}

function paintChatTyping() {
  const holder = $('#chat-typing');
  if (!holder) return;
  const names = Array.isArray(state.chat.typing) ? state.chat.typing : [];
  if (!names.length) {
    holder.classList.add('hidden');
    holder.innerHTML = '';
    return;
  }
  let text;
  if (names.length === 1) text = `${names[0]} is typing`;
  else if (names.length === 2) text = `${names[0]} and ${names[1]} are typing`;
  else text = `${names[0]}, ${names[1]} and ${names.length - 2} more are typing`;
  holder.classList.remove('hidden');
  holder.innerHTML = `<i class="chat-typing-dots" aria-hidden="true"><b></b><b></b><b></b></i><span>${esc(text)}</span>`;
}

// Tell the channel this player is typing (throttled) or stopped (send/empty/leave).
function signalChatTyping(active) {
  const chat = state.chat;
  if (!active) {
    clearTimeout(chat.typingTimer);
    chat.typingTimer = null;
    if (!chat.typingOn) return;
    chat.typingOn = false;
    chat.typingSentAt = 0;
    if (state.token) api('/chat/typing', { method: 'POST', body: { typing: false } }).catch(() => {});
    return;
  }
  if (state.view !== 'chat' || !state.token) return;
  const stamp = Date.now();
  if (chat.typingOn && stamp - chat.typingSentAt < 2000) return;
  chat.typingOn = true;
  chat.typingSentAt = stamp;
  api('/chat/typing', { method: 'POST', body: { typing: true } }).catch(() => {});
}

function renderChat() {
  const chat = state.chat;
  const main = $('#main');
  main.innerHTML = `
    <section class="chat-shell">
      <header class="chat-head">
        <div class="chat-head-main">
          <span class="chat-glyph">${icon('chat')}</span>
          <div>
            <p class="eyebrow accent">OPEN FREQUENCY // ALL PLAYERS</p>
            <h2>Global Chat</h2>
            <p class="chat-sub">Talk, ping, trade. Markdown supported — commands stay private.</p>
          </div>
        </div>
        <div class="chat-head-actions">
          <button class="icon-btn" data-action="chat-search-toggle" aria-label="Search messages" title="Search messages">${icon('search')}</button>
          <button class="icon-btn" data-action="chat-reload" aria-label="Refresh chat" title="Refresh chat">${icon('refresh')}</button>
        </div>
      </header>
      <div class="chat-search-panel hidden" id="chat-search-panel"></div>
      <div class="chat-stage">
        <div class="chat-log" id="chat-log" role="log" aria-live="polite">
          <div class="chat-older" id="chat-older">${chatOlderHtml()}</div>
          <div class="chat-stream" id="chat-stream">${chat.messages.map(chatMessageHtml).join('')}${chat.system.map((entry) => entry.html).join('')}</div>
        </div>
        <button type="button" class="chat-jump hidden" id="chat-jump" data-action="chat-jump-latest">${icon('chevron-down')} <span>NEW MESSAGES</span></button>
      </div>
      <div class="chat-compose">
        <div class="chat-context hidden" id="chat-context"></div>
        <div class="chat-suggest hidden" id="chat-suggest"></div>
        <form class="chat-form" id="chat-form" autocomplete="off">
          <div class="chat-format">
            <button type="button" class="chat-format-btn" data-action="chat-format" data-mark="bold" title="Bold (Ctrl+B)"><b>B</b></button>
            <button type="button" class="chat-format-btn" data-action="chat-format" data-mark="italic" title="Italic (Ctrl+I)"><i>I</i></button>
            <button type="button" class="chat-format-btn" data-action="chat-format" data-mark="strike" title="Strikethrough"><s>S</s></button>
            <button type="button" class="chat-format-btn" data-action="chat-format" data-mark="code" title="Inline code"><span class="chat-format-code">&lt;/&gt;</span></button>
            <span class="chat-format-hint">MARKDOWN · / COMMANDS · @ PINGS</span>
            <span class="chat-count" id="chat-count">0/${CHAT_MAX}</span>
          </div>
          <div class="chat-input-row">
            <textarea id="chat-input" class="chat-input" rows="1" maxlength="${CHAT_MAX}" placeholder="Message #global — type / for commands, @ to ping"></textarea>
            <button class="btn btn-primary chat-send" id="chat-send" type="submit">${icon('send')} <span id="chat-send-label">SEND</span></button>
          </div>
        </form>
        <p class="chat-typing hidden" id="chat-typing" aria-live="polite"></p>
        <p class="chat-meta">ENTER SENDS · SHIFT+ENTER NEW LINE · ESC CANCELS · ARROWS + TAB PICK SUGGESTIONS</p>
      </div>
    </section>`;
  hydrateIcons(main);
  const input = $('#chat-input');
  if (input) {
    input.value = chat.draft || '';
    input.addEventListener('input', onChatInput);
    input.addEventListener('keydown', onChatKeydown);
  }
  $('#chat-log')?.addEventListener('scroll', onChatScroll, { passive: true });
  paintChatContext();
  paintChatTyping();
  updateChatSendState();
  scrollChatToBottom();
}

function onChatScroll() {
  const log = $('#chat-log');
  if (!log) return;
  if (chatNearBottom()) {
    state.chat.newCount = 0;
    $('#chat-jump')?.classList.add('hidden');
  }
  if (log.scrollTop < 90 && state.chat.hasMore && !state.chat.olderBusy) loadOlderChat();
}

function onChatInput(event) {
  const chat = state.chat;
  chat.draft = event.target.value;
  updateChatSendState();
  updateChatSuggestions();
  signalChatTyping(chat.draft.trim().length > 0);
}

function onChatKeydown(event) {
  const chat = state.chat;
  const suggestions = chat.suggestions;
  if (suggestions.open && suggestions.items.length) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      suggestions.index = (suggestions.index + step + suggestions.items.length) % suggestions.items.length;
      renderChatSuggestions();
      return;
    }
    if (event.key === 'Tab' || (event.key === 'Enter' && !event.shiftKey)) {
      event.preventDefault();
      acceptChatSuggestion(suggestions.index);
      return;
    }
  }
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    if (suggestions.open) closeChatSuggestions();
    else if (chat.editing || chat.replyTo) cancelChatContext();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    submitChat();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && ['b', 'i'].includes(event.key.toLowerCase())) {
    event.preventDefault();
    applyChatFormat(event.key.toLowerCase() === 'b' ? 'bold' : 'italic');
  }
}

function updateChatSendState() {
  const chat = state.chat;
  const input = $('#chat-input');
  if (!input) return;
  const length = input.value.length;
  const counter = $('#chat-count');
  if (counter) {
    counter.textContent = `${length}/${CHAT_MAX}`;
    counter.classList.toggle('is-warn', length > CHAT_MAX - 200);
  }
  input.style.height = 'auto';
  input.style.height = `${Math.min(184, Math.max(46, input.scrollHeight))}px`;
  const button = $('#chat-send');
  if (button) button.disabled = chat.busy || (!input.value.trim() && !chat.editing);
  const label = $('#chat-send-label');
  if (label) label.textContent = chat.editing ? 'SAVE' : 'SEND';
}

function paintChatContext() {
  const holder = $('#chat-context');
  if (!holder) return;
  const chat = state.chat;
  if (chat.editing) {
    holder.classList.remove('hidden');
    holder.innerHTML = `
      <span class="chat-context-tag is-edit">${icon('edit')} EDITING</span>
      <span class="chat-context-copy">${esc(String(chat.editing.body || '').slice(0, 120))}</span>
      <button type="button" class="chat-context-cancel" data-action="chat-cancel-context">${icon('x')} CANCEL</button>`;
    hydrateIcons(holder);
    return;
  }
  if (chat.replyTo) {
    holder.classList.remove('hidden');
    holder.innerHTML = `
      <span class="chat-context-tag">${icon('reply')} REPLYING TO @${esc(chat.replyTo.username)}</span>
      <span class="chat-context-copy">${esc(stripMarkdown(chat.replyTo.body || '').slice(0, 120))}</span>
      <button type="button" class="chat-context-cancel" data-action="chat-cancel-context">${icon('x')} CANCEL</button>`;
    hydrateIcons(holder);
    return;
  }
  holder.classList.add('hidden');
  holder.innerHTML = '';
}

function cancelChatContext() {
  state.chat.editing = null;
  state.chat.replyTo = null;
  const input = $('#chat-input');
  if (input) input.value = state.chat.draft || '';
  paintChatContext();
  updateChatSendState();
  closeChatSuggestions();
  input?.focus();
}

function beginChatReply(id) {
  const message = state.chat.messages.find((entry) => entry.id === Number(id));
  if (!message || message.deleted) return;
  state.chat.editing = null;
  state.chat.replyTo = {
    id: message.id,
    username: message.author?.username || 'player',
    body: message.body || ''
  };
  paintChatContext();
  $('#chat-input')?.focus();
}

function beginChatEdit(id) {
  const message = state.chat.messages.find((entry) => entry.id === Number(id));
  if (!message || !message.mine || message.deleted) return;
  state.chat.replyTo = null;
  state.chat.editing = { id: message.id, body: message.body || '' };
  const input = $('#chat-input');
  if (input) {
    input.value = message.body || '';
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
    state.chat.draft = input.value;
  }
  paintChatContext();
  updateChatSendState();
}

async function deleteChatMessage(id) {
  const message = state.chat.messages.find((entry) => entry.id === Number(id));
  if (!message || !message.mine || message.deleted) return;
  const ok = await confirmDialog('Delete this message?', {
    title: 'Delete message',
    detail: 'EVERYONE WILL SEE “THIS MESSAGE WAS DELETED”',
    danger: true,
    confirmLabel: 'DELETE',
    icon: 'trash'
  });
  if (!ok) return;
  try {
    const data = await api(`/chat/messages/${message.id}`, { method: 'DELETE' });
    applyChatMessage(data.message);
    if (state.chat.editing?.id === message.id) cancelChatContext();
  } catch (error) {
    showChatError(error.message);
  }
}

function applyChatMessage(message) {
  const chat = state.chat;
  const index = chat.messages.findIndex((entry) => entry.id === message.id);
  if (index >= 0) chat.messages[index] = message;
  const element = document.querySelector(`[data-message-id="${message.id}"]`);
  if (element) element.outerHTML = chatMessageHtml(message);
}

function appendChatMessages(messages, forceScroll = false) {
  const chat = state.chat;
  const stream = $('#chat-stream');
  const nearBottom = chatNearBottom();
  let added = 0;
  for (const message of messages || []) {
    if (!message || chat.messages.some((entry) => entry.id === message.id)) continue;
    chat.messages.push(message);
    chat.latestId = Math.max(chat.latestId, Number(message.id) || 0);
    if (stream) stream.insertAdjacentHTML('beforeend', chatMessageHtml(message));
    added += 1;
  }
  if (!added) return;
  if (forceScroll || nearBottom) scrollChatToBottom();
  else {
    chat.newCount += added;
    const jump = $('#chat-jump');
    if (jump) {
      jump.classList.remove('hidden');
      const label = jump.querySelector('span');
      if (label) label.textContent = `${chat.newCount} NEW MESSAGE${chat.newCount === 1 ? '' : 'S'}`;
    }
  }
}

async function loadChat(options = {}) {
  const data = await api('/chat/messages');
  if (options.request !== undefined && options.request !== state.viewRequest) return;
  if (options.request === undefined && state.view !== 'chat') return;
  const chat = state.chat;
  chat.messages = data.messages || [];
  chat.hasMore = Boolean(data.hasMore);
  chat.latestId = Number(data.latestId) || chat.messages.reduce((max, item) => Math.max(max, item.id), 0);
  chat.online = Number(data.online) || 0;
  chat.typing = Array.isArray(data.typing) ? data.typing : [];
  chat.since = Number(data.serverTime) || Date.now();
  chat.system = [];
  chat.replyTo = null;
  chat.editing = null;
  chat.newCount = 0;
  chat.search.open = false;
  // Opening the channel is reading it: drop the sidebar dot immediately.
  state.chatUnread = 0;
  paintChatChrome();
  api('/chat/read', { method: 'POST' }).catch(() => {});
  renderChat();
  startChatPoll();
}

function startChatPoll() {
  stopChatPoll();
  state.chat.poll = setInterval(pollChat, 3000);
}

function stopChatPoll() {
  signalChatTyping(false);
  if (!state.chat.poll) return;
  clearInterval(state.chat.poll);
  state.chat.poll = null;
}

async function pollChat() {
  const chat = state.chat;
  if (!state.token || state.view !== 'chat' || chat.pollBusy || document.hidden) return;
  chat.pollBusy = true;
  try {
    // One request per tick: new messages plus anything edited or deleted since
    // the last sync, so another player's edit/delete lands within ~3 seconds.
    const data = await api(`/chat/messages?after=${chat.latestId || 0}&since=${chat.since || 0}`);
    chat.online = Number(data.online) || 0;
    chat.typing = Array.isArray(data.typing) ? data.typing : [];
    paintChatTyping();
    if (data.messages?.length) {
      appendChatMessages(data.messages);
      // Staying on the channel keeps it read.
      if (state.chatUnread) { state.chatUnread = 0; paintChatChrome(); }
      api('/chat/read', { method: 'POST' }).catch(() => {});
    }
    for (const changed of data.changes || []) applyChatMessage(changed);
    if (Number(data.serverTime)) chat.since = Number(data.serverTime);
  } catch (_) {
    // Keep the channel usable through a transient network blip.
  } finally {
    chat.pollBusy = false;
  }
}

async function loadOlderChat() {
  const chat = state.chat;
  if (chat.olderBusy || !chat.hasMore || !chat.messages.length) return;
  chat.olderBusy = true;
  const log = $('#chat-log');
  const previousHeight = log ? log.scrollHeight : 0;
  const previousTop = log ? log.scrollTop : 0;
  try {
    const data = await api(`/chat/messages?before=${chat.messages[0].id}`);
    const incoming = (data.messages || []).filter((message) => !chat.messages.some((entry) => entry.id === message.id));
    chat.messages = [...incoming, ...chat.messages];
    chat.hasMore = Boolean(data.hasMore);
    fillChat();
    if (log) log.scrollTop = log.scrollHeight - previousHeight + previousTop;
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    chat.olderBusy = false;
  }
}

async function jumpToChatMessage(id) {
  const targetId = Number(id);
  if (!targetId) return;
  state.chat.search.open = false;
  $('#chat-search-panel')?.classList.add('hidden');
  const existing = document.querySelector(`[data-message-id="${targetId}"]`);
  if (existing) {
    existing.scrollIntoView({ behavior: 'smooth', block: 'center' });
    existing.classList.add('is-flash');
    setTimeout(() => existing.classList.remove('is-flash'), 1600);
    return;
  }
  try {
    const data = await api(`/chat/messages?around=${targetId}&limit=40`);
    state.chat.messages = data.messages || [];
    state.chat.hasMore = Boolean(data.hasMore);
    fillChat();
    const target = document.querySelector(`[data-message-id="${targetId}"]`);
    target?.scrollIntoView({ block: 'center' });
    target?.classList.add('is-flash');
    setTimeout(() => target?.classList.remove('is-flash'), 1600);
  } catch (error) {
    toast(error.message, 'error');
  }
}

// ---- search ----
function openChatSearch(open) {
  const search = state.chat.search;
  search.open = open === undefined ? !search.open : Boolean(open);
  const panel = $('#chat-search-panel');
  if (!panel) return;
  if (!search.open) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');
  panel.innerHTML = `
    <span class="chat-search-glyph">${icon('search')}</span>
    <input class="input chat-search-input" id="chat-search-input" value="${attr(search.q || '')}" placeholder="SEARCH THE TRANSMISSION LOG…" maxlength="80" autocomplete="off">
    <button type="button" class="icon-btn chat-search-close" data-action="chat-search-close" aria-label="Close search">${icon('x')}</button>
    <div class="chat-search-results" id="chat-search-results"></div>`;
  hydrateIcons(panel);
  paintChatSearchResults();
  const input = $('#chat-search-input');
  if (input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

function paintChatSearchResults() {
  const box = $('#chat-search-results');
  if (!box) return;
  const search = state.chat.search;
  if (search.busy) {
    box.innerHTML = `<div class="chat-search-note"><span class="chat-spin"></span> SCANNING LOGS…</div>`;
    return;
  }
  if (!search.q || search.q.trim().length < 2) {
    box.innerHTML = `<div class="chat-search-note">Type at least 2 characters to scan past messages.</div>`;
    return;
  }
  if (!search.messages?.length) {
    box.innerHTML = `<div class="chat-search-note">No messages match “${esc(search.q)}”.</div>`;
    return;
  }
  box.innerHTML = `<div class="chat-search-count">${num(search.messages.length)} MATCH${search.messages.length === 1 ? '' : 'ES'}</div>` +
    search.messages.map((message) => `
      <button type="button" class="chat-search-hit" data-action="chat-jump" data-id="${attr(message.id)}">
        <span class="chat-search-hit-head"><b>${esc(message.author?.displayName || message.author?.username || 'Player')}</b><time>${timeAgo(message.createdAt)}</time></span>
        <span class="chat-search-hit-body">${esc(stripMarkdown(message.body).slice(0, 150))}</span>
      </button>`).join('');
}

async function runChatSearch(rawQuery) {
  const search = state.chat.search;
  const query = String(rawQuery || '').trim();
  search.q = query;
  if (query.length < 2) { search.messages = []; search.busy = false; paintChatSearchResults(); return; }
  search.busy = true;
  paintChatSearchResults();
  try {
    const data = await api(`/chat/search?q=${encodeURIComponent(query)}`);
    if (search.q !== query) return;
    search.messages = data.messages || [];
  } catch (error) {
    search.messages = [];
    if (search.q === query) toast(error.message, 'error');
  }
  search.busy = false;
  paintChatSearchResults();
}

// ---- suggestions (/ commands, @ people, characters, amounts) ----
function closeChatSuggestions() {
  const suggestions = state.chat.suggestions;
  clearTimeout(state.chat.suggestTimer);
  suggestions.open = false;
  suggestions.items = [];
  suggestions.index = 0;
  suggestions.key = '';
  suggestions.loading = false;
  renderChatSuggestions();
}

function showChatSuggestions(label, items) {
  const suggestions = state.chat.suggestions;
  clearTimeout(state.chat.suggestTimer);
  suggestions.open = true;
  suggestions.label = label;
  suggestions.items = items;
  suggestions.loading = false;
  suggestions.key = 'sync';
  if (suggestions.index >= items.length) suggestions.index = 0;
  renderChatSuggestions();
}

function queueChatSuggestions(label, key, loader) {
  const suggestions = state.chat.suggestions;
  clearTimeout(state.chat.suggestTimer);
  suggestions.open = true;
  suggestions.label = label;
  suggestions.key = key;
  suggestions.items = [];
  suggestions.index = 0;
  suggestions.loading = true;
  renderChatSuggestions();
  state.chat.suggestTimer = setTimeout(async () => {
    let items = [];
    try { items = await loader(); } catch (_) { items = []; }
    const current = state.chat.suggestions;
    if (current.key !== key || !current.open) return;
    current.items = items;
    current.loading = false;
    if (current.index >= items.length) current.index = 0;
    renderChatSuggestions();
  }, 170);
}

function renderChatSuggestions() {
  const box = $('#chat-suggest');
  if (!box) return;
  const suggestions = state.chat.suggestions;
  if (!suggestions.open) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  box.classList.remove('hidden');
  const items = suggestions.items || [];
  box.innerHTML = `
    <div class="chat-suggest-head"><span>${esc(suggestions.label || 'SUGGESTIONS')}</span><b>${suggestions.loading ? '…' : `${items.length} MATCH${items.length === 1 ? '' : 'ES'}`}</b></div>
    ${suggestions.loading ? `<div class="chat-suggest-note"><span class="chat-spin"></span> SCANNING NETWORK…</div>` : ''}
    ${!suggestions.loading && !items.length ? '<div class="chat-suggest-note">No matches. Keep typing.</div>' : ''}
    ${items.map((item, index) => `
      <button type="button" class="chat-suggest-item ${index === suggestions.index ? 'is-active' : ''}" data-action="chat-suggest" data-index="${index}">
        <span class="chat-suggest-avatar">${item.image ? `<img src="${attr(safeImage(item.image))}" alt="">` : esc(item.glyph || initials(item.label))}</span>
        <span class="chat-suggest-copy"><strong>${esc(item.label)}</strong><small>${esc(item.meta || '')}</small></span>
        <span class="chat-suggest-key">${index === suggestions.index ? 'ENTER' : 'TAB'}</span>
      </button>`).join('')}`;
  box.querySelector('.chat-suggest-item.is-active')?.scrollIntoView({ block: 'nearest' });
}

function acceptChatSuggestion(index) {
  const suggestions = state.chat.suggestions;
  const item = suggestions.items?.[index];
  const input = $('#chat-input');
  if (!item || !input) return;
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const after = input.value.slice(caret);
  const match = /(\S*)$/.exec(before);
  const start = before.length - (match ? match[1].length : 0);
  input.value = before.slice(0, start) + item.insert + after;
  const position = start + item.insert.length;
  input.setSelectionRange(position, position);
  state.chat.draft = input.value;
  input.focus();
  updateChatSendState();
  // A completion that ends in a space expects another argument; anything else
  // (a command name like /help, an amount, a character name) is final, so close
  // the menu instead of re-suggesting the thing that was just accepted.
  if (String(item.insert).endsWith(' ')) updateChatSuggestions();
  else closeChatSuggestions();
}

function updateChatSuggestions() {
  const input = $('#chat-input');
  if (!input) return;
  const caret = input.selectionStart ?? input.value.length;
  const before = input.value.slice(0, caret);
  const tokenMatch = /(\S*)$/.exec(before);
  const token = tokenMatch ? tokenMatch[1] : '';
  const trailingSpace = /\s$/.test(before);

  if (!before.trimStart().startsWith('/')) {
    if (token.startsWith('@')) {
      const query = token.slice(1);
      queueChatSuggestions('PING A PLAYER', `mention:${query}`, async () => {
        const data = await api(`/chat/people?q=${encodeURIComponent(query)}`);
        return (data.people || []).map((person) => ({
          label: `@${person.username}`,
          meta: `${person.displayName} · LV.${person.level} · ${person.online ? 'ONLINE' : 'AWAY'}`,
          insert: `@${person.username} `
        }));
      });
      return;
    }
    closeChatSuggestions();
    return;
  }

  const body = before.trimStart();
  const parts = body.split(/\s+/).filter(Boolean);
  const command = (parts[0] || '').slice(1).toLowerCase();

  if (parts.length === 1) {
    const items = CHAT_COMMANDS.filter((item) => item.label.startsWith(`/${command}`));
    if (items.length) showChatSuggestions('COMMAND PALETTE', items);
    else closeChatSuggestions();
    return;
  }

  if (command === 'send') {
    const rest = parts.slice(1);
    const first = rest[0] || '';
    if (rest.length === 1 && !trailingSpace) {
      const query = first.startsWith('@') ? first.slice(1) : first;
      queueChatSuggestions('SEND TO…', `send-person:${query}`, async () => {
        const data = await api(`/chat/people?q=${encodeURIComponent(query)}`);
        return (data.people || []).map((person) => ({
          label: `@${person.username}`,
          meta: `${person.displayName} · LV.${person.level} · ${person.online ? 'ONLINE' : 'AWAY'}`,
          insert: `@${person.username} `
        }));
      });
      return;
    }
    const currencies = [
      { label: 'YEN', meta: '¥ — the free market currency', insert: 'yen ', glyph: '¥' },
      { label: 'KEN', meta: '券 — 1 Ken = 100,000 Yen', insert: 'ken ', glyph: '券' }
    ];
    const currencyTyped = (token) => /^(y|ye|yen|¥|k|ke|ken|券)/i.test(token || '');
    if (rest.length === 1 && trailingSpace) {
      // Player picked, no currency typed yet.
      showChatSuggestions('CURRENCY', currencies);
      return;
    }
    if (rest.length === 2) {
      // Amount entry deliberately has no menu: type it and hit Enter.
      if (trailingSpace && currencyTyped(rest[1])) {
        closeChatSuggestions();
        return;
      }
      const query = trailingSpace ? '' : (rest[1] || '').toLowerCase();
      const matches = currencies.filter((item) => item.label.toLowerCase().startsWith(query));
      showChatSuggestions('CURRENCY', matches.length ? matches : currencies);
      return;
    }
    closeChatSuggestions();
    return;
  }

  if (command === 'give') {
    const rest = parts.slice(1);
    if (rest.length === 1 && !trailingSpace) {
      const query = (rest[0] || '').startsWith('@') ? rest[0].slice(1) : rest[0] || '';
      queueChatSuggestions('GIVE TO…', `give-person:${query}`, async () => {
        const data = await api(`/chat/people?q=${encodeURIComponent(query)}`);
        return (data.people || []).map((person) => ({
          label: `@${person.username}`,
          meta: `${person.displayName} · LV.${person.level} · ${person.online ? 'ONLINE' : 'AWAY'}`,
          insert: `@${person.username} `
        }));
      });
      return;
    }
    const last = parts[parts.length - 1] || '';
    const query = (rest.length === 1 ? '' : trailingSpace ? '' : last).trim();
    queueChatSuggestions('YOUR CHARACTERS', `give-character:${query}`, async () => {
      const data = await api(`/chat/giftables?q=${encodeURIComponent(query)}`);
      return (data.characters || []).map((character) => ({
        label: character.name,
        meta: `${character.rarity} · LV.${character.level}`,
        insert: character.name,
        image: character.image
      }));
    });
    return;
  }

  closeChatSuggestions();
}

function applyChatFormat(mark) {
  const input = $('#chat-input');
  if (!input) return;
  const pairs = { bold: ['**', '**'], italic: ['*', '*'], strike: ['~~', '~~'], code: ['`', '`'] };
  const [open, close] = pairs[mark] || pairs.bold;
  const start = input.selectionStart ?? 0;
  const end = input.selectionEnd ?? start;
  const selected = input.value.slice(start, end) || (mark === 'code' ? 'code' : 'text');
  input.value = input.value.slice(0, start) + open + selected + close + input.value.slice(end);
  const position = start + open.length + selected.length + close.length;
  input.setSelectionRange(position, position);
  input.focus();
  state.chat.draft = input.value;
  updateChatSendState();
  updateChatSuggestions();
}

async function submitChat() {
  const chat = state.chat;
  if (chat.busy) return;
  const input = $('#chat-input');
  const text = (input?.value || '').trim();
  if (!text) return;
  chat.busy = true;
  updateChatSendState();
  try {
    if (chat.editing) {
      const data = await api(`/chat/messages/${chat.editing.id}`, { method: 'PATCH', body: { body: text } });
      applyChatMessage(data.message);
      chat.editing = null;
      toast('Message updated.', 'success');
    } else if (text.startsWith('/')) {
      const data = await api('/chat/command', { method: 'POST', body: { text } });
      if (data.chatMessage) {
        // /send and /give land as a receipt the whole channel can see —
        // no popup, no private card.
        appendChatMessages([data.chatMessage], true);
      } else if (data.kind === 'help') {
        // /help stays private and quiet: an in-log card only, no popup.
        chat.system.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, html: chatSystemHtml(data, text) });
        paintChatSystems();
      }
      if (data.rosterChanged) state.roster.data = null;
      loadBootstrap().catch(() => {});
    } else {
      const data = await api('/chat/messages', {
        method: 'POST',
        body: { body: text, replyTo: chat.replyTo?.id || null }
      });
      appendChatMessages([data.message], true);
      chat.replyTo = null;
    }
    if (input) { input.value = ''; input.style.height = ''; }
    chat.draft = '';
    chat.editing = null;
    chat.replyTo = null;
    signalChatTyping(false);
    closeChatSuggestions();
    paintChatContext();
  } catch (error) {
    showChatError(error.message);
  } finally {
    chat.busy = false;
    updateChatSendState();
  }
}

function showChatError(message) {
  showActionPopup({
    eyebrow: 'COMMAND REJECTED',
    title: 'That did not go through',
    icon: 'alert',
    tone: 'is-error',
    message: message || 'The command failed.',
    okLabel: 'FIX IT'
  });
}

function viewTitle(key) {
  const titles = {
    dashboard: ['TACTICAL HUD', 'Dashboard'],
    announcements: ['BROADCAST UPLINK', 'Announcements'],
    chat: ['OPEN FREQUENCY', 'Global Chat'],
    summon: ['SUMMON CHAMBER', 'Summon'],
    standard: ['STANDARD PULLS', 'Standard Pulls'],
    search: ['CHARACTER INDEX', 'Index'],
    roster: ['TACTICAL BARRACKS', 'My Characters'],
    needs: ['MAINTENANCE BAY', 'Character Needs'],
    collections: ['CURATED VAULT', 'Collections'],
    wishlist: ['SAVED TARGETS', 'Wishlist'],
    work: ['OPERATIONS', 'Work & Quests'],
    auctions: ['AUCTION HOUSE', 'Auctions'],
    market: ['PLAYER EXCHANGE', 'Market'],
    arcade: ['ARCADE & MINI-GAMES', 'Arcade'],
    guess: ['DAILY SIGNAL INTERCEPT', 'Guess the Character']
  };
  return titles[key] || titles.dashboard;
}

async function api(path, options = {}) {
  const method = options.method || 'GET';
  const auth = options.auth !== false;
  const headers = {};
  if (auth && state.token) headers.Authorization = `Bearer ${state.token}`;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body)
    });
  } catch (_) {
    throw new Error('Network unavailable. Check your connection.');
  }
  let data = null;
  const text = await response.text();
  if (text) {
    try { data = JSON.parse(text); } catch (_) { data = null; }
  }
  if (response.status === 401 && auth) {
    // Surface the server's own reason (expired session, forced logout, ban...)
    // instead of a generic one that hides what actually happened.
    loseSession(data?.error || 'Session ended. Sign in again.');
    const error = new Error(data?.error || 'Session ended. Sign in again.');
    error.status = 401;
    throw error;
  }
  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (${response.status}).`);
    error.status = response.status;
    error.code = data?.code;
    error.remaining = data?.remaining;
    throw error;
  }
  if (data?.user) updateUser(data.user);
  if (data?.serverTime) syncClock(data.serverTime);
  return data;
}

function updateUser(user) {
  if (!user) return;
  state.user = user;
  updateChrome();
}

function updateChrome() {
  const user = state.user;
  if (!user) return;
  const name = user.displayName || user.username || 'Player';
  const initial = initials(name);
  const railName = $('#rail-name');
  const railLevel = $('#rail-level');
  const railAvatar = $('#rail-avatar');
  const topAvatar = $('#top-avatar');
  if (railName) railName.textContent = name;
  if (railLevel) railLevel.textContent = `LVL ${user.level || 1} // ${user.rosterSlots || 30} SLOTS`;
  for (const element of [railAvatar, topAvatar]) {
    if (element) element.textContent = initial;
  }
  const bar = $('#currency-bar');
  if (bar) {
    bar.innerHTML = `
      <span class="currency-chip big yen" title="Yen"><span class="symbol">¥</span><span class="amount">${compact(user.yen)}</span><span class="name">YEN</span></span>
      <span class="currency-chip big ken" title="Ken"><span class="symbol">券</span><span class="amount">${compact(user.ken)}</span><span class="name">KEN</span></span>`;
  }
  const unread = (state.bootstrap?.notifications || []).filter((item) => !item.read).length;
  const badge = $('#bell-badge');
  if (badge) {
    badge.textContent = String(unread);
    badge.classList.toggle('hidden', unread === 0);
  }
  paintChatChrome();
  document.title = `${name} // OSHI OSHI`;
  paintSocialChrome();
}

function setLoginError(message) {
  const element = $('#auth-error');
  if (element) element.textContent = message || '';
}

// Mobile drawer: the whole desktop rail, slid in from the left.
function setNavOpen(open) {
  const isOpen = Boolean(open);
  document.body.classList.toggle('nav-open', isOpen);
  const trigger = $('.mobile-menu-btn');
  if (trigger) trigger.setAttribute('aria-expanded', String(isOpen));
}

function showLogin(message = '') {
  setNavOpen(false);
  $('#app')?.classList.add('hidden');
  const login = $('#login-screen');
  if (login) login.classList.remove('hidden');
  setLoginError(message);
  updateAuthMode();
}

function enterApp(payload) {
  state.token = payload.token;
  state.user = payload.user;
  state.bootstrap = null;
  state.dashboard = null;
  state.summon = null;
  state.search = { q: '', page: 1, rarity: '', result: null };
  state.roster = { filter: 'all', data: null, selecting: false, selected: new Set() };
  state.needs = { filter: 'all', rarity: '', q: '' };
  state.collections = { list: [], openId: null, edit: null, draftColor: '#4cd7f6' };
  state.wishlist = { data: null };
  state.auctions = { data: null, slot: 1 };
  state.market = { data: null, tab: 'browse', q: '', rarity: '', sort: 'ending', sell: { ids: new Set(), q: '', hours: 24, ask: { yen: '', en: '', ken: '' } } };
  state.work = null;
  state.guess = null;
  state.guessResult = null;
  state.announcements = { list: [], unread: 0, filter: 'all', latestId: 0 };
  state.announceUnread = 0;
  state.chatUnread = 0;
  state.chat.messages = [];
  state.chat.system = [];
  state.chat.replyTo = null;
  state.chat.editing = null;
  state.chat.draft = '';
  state.chat.latestId = 0;
  state.chat.since = 0;
  state.chat.hasMore = false;
  stopChatPoll();
  if (payload.user) syncClock(Date.now());
  $('#login-screen')?.classList.add('hidden');
  $('#app')?.classList.remove('hidden');
  updateChrome();
  loadBootstrap().catch(() => {});
  startSocialPoll();
  startPresencePing();
  setView('dashboard', { navKey: 'dashboard' });
}

function loseSession(message = 'Session ended. Sign in again.') {
  state.token = null;
  state.user = null;
  state.bootstrap = null;
  state.viewRequest += 1;
  stopChatPoll();
  stopSocialPoll();
  stopPresencePing();
  closeModal();
  showLogin(message);
}

async function loadBootstrap() {
  const data = await api('/bootstrap');
  state.bootstrap = data;
  state.announceUnread = Number(data.announcementsUnread) || 0;
  state.chatUnread = Number(data.chatUnread) || 0;
  syncClock(data.serverTime);
  updateUser(data.user);
  if (data.upkeepReceipt) showUpkeepReceipt(data.upkeepReceipt);
  return data;
}

// One-shot daily upkeep receipt popup (paid bill or trust lost on a shortfall).
function showUpkeepReceipt(receipt) {
  if (!receipt || !receipt.day || state.upkeepShownDay === receipt.day) return;
  state.upkeepShownDay = receipt.day;
  const shortfall = Math.max(0, Number(receipt.shortfall) || 0);
  const paid = Math.max(0, Number(receipt.paid) || 0);
  const bill = Math.max(0, Number(receipt.bill) || 0);
  const days = Math.max(1, Number(receipt.days) || 1);
  const characters = Math.max(0, Number(receipt.characters) || 0);
  const trustLoss = Math.max(0, Number(receipt.trustLoss) || 0);
  const runaways = Array.isArray(receipt.runaways) ? receipt.runaways.filter(Boolean) : [];
  const rows = [
    { label: 'Characters billed', value: `${num(characters)}${characters === 1 ? '' : ''}${days > 1 ? ` x ${days} days` : ''}` },
    { label: 'Upkeep bill', value: currencyExact(bill, 'yen') },
    { label: 'Paid from wallet', value: currencyExact(paid, 'yen'), tone: paid > 0 ? 'good' : '' }
  ];
  if (shortfall > 0) {
    rows.push({ label: 'Unpaid shortfall', value: currencyExact(shortfall, 'yen'), tone: 'bad' });
    rows.push({ label: 'Trust lost per character', value: `-${num(trustLoss)}`, tone: 'bad' });
    rows.push({ label: 'Total trust lost', value: `-${num(trustLoss * characters)}`, tone: 'bad' });
    if (runaways.length) rows.push({ label: 'Ran away', value: runaways.join(', '), tone: 'bad' });
  }
  const title = shortfall > 0 ? 'Upkeep could not be fully paid' : 'Daily upkeep paid';
  const message = shortfall > 0
    ? `Your ${num(characters)} active character${characters === 1 ? '' : 's'} each lost ${num(trustLoss)} trust${runaways.length ? ` and ${runaways.length} ran away` : ''}. Keep enough Yen before the next UTC midnight upkeep.`
    : `While you were away, upkeep was paid automatically for your active roster${days > 1 ? ` (${days} days settled)` : ''}.`;
  showActionPopup({
    eyebrow: 'DAILY UPKEEP',
    title,
    icon: shortfall > 0 ? 'alert' : 'check',
    tone: shortfall > 0 ? 'is-error' : '',
    message,
    rows,
    okLabel: 'GOT IT',
    onClose: () => api('/upkeep/receipt/ack', { method: 'POST' }).catch(() => {})
  });
}

function updateAuthMode() {
  const register = state.loginMode === 'register';
  $('#display-name-field')?.classList.toggle('hidden', !register);
  $$('.segment-btn[data-auth-mode]').forEach((button) => {
    button.classList.toggle('active', button.dataset.authMode === state.loginMode);
  });
  const label = $('[data-auth-label]');
  if (label) label.textContent = register ? 'CREATE ACCOUNT' : 'ENTER THE GAME';
  const submit = $('#auth-submit');
  if (submit) submit.disabled = false;
  const password = $('#auth-password');
  if (password) password.autocomplete = register ? 'new-password' : 'current-password';
}

async function loadSpotlight() {
  try {
    const response = await fetch('/api/public/spotlight');
    if (!response.ok) throw new Error('offline');
    const data = await response.json();
    state.spotlight = data;
    syncClock(data.serverTime);
    const stats = $('#login-stats');
    if (stats) {
      stats.innerHTML = `
        <span><b>${num(data.stats.characters)}</b>Characters indexed</span>
        <span><b>${num(data.stats.anime)}</b>Anime archives</span>
        <span><b>${num(data.stats.users)}</b>Players</span>`;
    }
    const art = $('#login-art');
    if (art && data.characters?.length) {
      art.innerHTML = `<div class="art-stack">${data.characters.slice(0, 4).map((character, index) => `
        <div class="art-card"><img src="${attr(safeImage(character.image_large))}" alt="" ${index === 0 ? '' : 'loading="lazy"'}></div>
      `).join('')}</div>`;
    }
    const status = $('#server-status');
    if (status) status.textContent = 'SERVER // LINK STABLE';
  } catch (_) {
    const stats = $('#login-stats');
    if (stats) stats.innerHTML = '<span>Network handshake unavailable.</span>';
    const status = $('#server-status');
    if (status) status.textContent = 'SERVER // OFFLINE';
  }
}

function showLoading(text = 'LOADING COLLECTION') {
  $('#main').innerHTML = `<div class="loading">${esc(text)}</div>`;
}

function updateNav() {
  $$('[data-nav]').forEach((button) => {
    button.classList.toggle('active', button.dataset.nav === state.navKey);
  });
  const [eyebrow, title] = viewTitle(state.navKey);
  const e = $('#view-eyebrow');
  const t = $('#view-title');
  if (e) e.textContent = eyebrow;
  if (t) t.textContent = title;
}

async function setView(view, options = {}) {
  if (view !== 'roster' && state.roster.selecting) {
    state.roster.selecting = false;
    state.roster.selected.clear();
  }
  state.view = view;
  state.navKey = options.navKey || view;
  document.body.classList.toggle('view-chat', view === 'chat');
  document.body.classList.toggle('view-drops', view === 'drops');
  if (view !== 'chat') stopChatPoll();
  if (view !== 'drops') stopDropsPoll();
  if (options.filter) state.roster.filter = options.filter;
  updateNav();
  const request = ++state.viewRequest;
  showLoading();
  try {
    await renderView(view, request);
  } catch (error) {
    if (request !== state.viewRequest) return;
    $('#main').innerHTML = `<div class="empty"><strong>Unable to load this channel.</strong>${esc(error.message)}</div>`;
    toast(error.message, 'error');
  }
  if (options.scroll) {
    setTimeout(() => {
      const target = document.querySelector(`[data-section="${options.scroll}"]`);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  } else {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

async function refreshCurrent() {
  if (!state.token) return;
  const scroll = window.scrollY;
  await setView(state.view, { navKey: state.navKey });
  window.scrollTo({ top: scroll });
}

async function renderView(view, request) {
  if (view === 'announcements') {
    await loadAnnouncements({ request });
  } else if (view === 'chat') {
    await loadChat({ request });
  } else if (view === 'dashboard') {
    const [dashboard, earnData, activity, roster, history] = await Promise.all([
      api('/dashboard'), api('/earn'), api('/activity'), api('/roster'),
      api('/history').catch(() => null)
    ]);
    if (request !== state.viewRequest) return;
    state.dashboard = dashboard;
    state.work = earnData;
    state.activity = activity;
    state.roster.data = roster;
    state.history = history;
    renderDashboard();
  } else if (view === 'summon' || view === 'standard') {
    const summon = await api('/summon');
    if (request !== state.viewRequest) return;
    state.summon = summon;
    // Both live banners are `ken` now, so selection must be by banner id —
    // picking by kind always resolved to the first one and rendered it twice.
    if (!summon.banners?.some((banner) => banner.id === state.summonBannerId)) {
      state.summonBannerId = summon.banners?.[0]?.id ?? null;
      state.summonKind = summon.banners?.[0]?.kind || 'ken';
    }
    if (view === 'standard') renderStandard();
    else renderSummon();
  } else if (view === 'search') {
    state.search.q = '';
    state.search.rarity = '';
    state.search.page = 1;
    await loadSearch();
    if (request !== state.viewRequest) return;
  } else if (view === 'roster') {
    const data = await api('/roster');
    if (request !== state.viewRequest) return;
    state.roster.data = data;
    renderRoster();
  } else if (view === 'needs') {
    state.needs.q = '';
    const data = await api('/roster');
    if (request !== state.viewRequest) return;
    state.roster.data = data;
    renderNeeds();
  } else if (view === 'collections') {
    const [data, collections] = await Promise.all([api('/roster'), api('/collections')]);
    if (request !== state.viewRequest) return;
    state.roster.data = data;
    state.collections.list = collections.collections || [];
    renderCollections();
  } else if (view === 'wishlist') {
    const data = await api('/wishlist');
    if (request !== state.viewRequest) return;
    state.wishlist = { data };
    renderWishlist();
  } else if (view === 'work') {
    const [earnData, roster] = await Promise.all([api('/earn'), api('/roster')]);
    if (request !== state.viewRequest) return;
    state.work = earnData;
    state.roster.data = roster;
    renderWork();
  } else if (view === 'auctions') {
    const [auctions, earnData] = await Promise.all([api('/auctions'), api('/earn')]);
    if (request !== state.viewRequest) return;
    state.auctions.data = auctions;
    state.work = earnData;
    renderAuctions();
  } else if (view === 'market') {
    const [market, earnData, roster] = await Promise.all([api('/market'), api('/earn'), api('/roster')]);
    if (request !== state.viewRequest) return;
    state.market.data = market;
    state.work = earnData;
    state.roster.data = roster;
    renderMarket();
  } else if (view === 'arcade') {
    const earnData = await api('/earn');
    if (request !== state.viewRequest) return;
    state.work = earnData;
    renderArcade();
  } else if (view === 'drops') {
    const data = await api('/drops/state');
    if (request !== state.viewRequest) return;
    state.drops = data;
    state.dropsOlder = [];
    state.dropsHasMore = Boolean(data.hasMore);
    state.dropsScrollInit = false;
    state.dropsSig = dropsSignature(mergedDropList());
    renderDrops();
    startDropsPoll();
  } else if (view === 'guess') {
    const earnData = await api('/earn');
    if (request !== state.viewRequest) return;
    state.work = earnData;
    renderGuess();
  }
}

function toast(message, type = '') {
  const root = $('#toast-root');
  if (!root) return;
  const element = document.createElement('div');
  element.className = `toast ${type}`;
  element.textContent = message;
  root.appendChild(element);
  setTimeout(() => element.remove(), 4200);
}

function panel(title, body, action = '') {
  return `<section class="panel"><div class="panel-head"><h3>${title}</h3>${action}</div><div class="panel-body">${body}</div></section>`;
}

function charCard(character, options = {}) {
  const index = Number(options.index) || 0;
  return `<div class="char-card" role="button" tabindex="0" data-action="character" data-id="${attr(character.id)}" aria-label="${attr(character.name)}" style="--i:${index}">
    <div class="char-art">
      <img src="${attr(safeImage(character.image))}" alt="${attr(character.name)}" loading="lazy">
      <div class="char-top"><span class="rarity-tag ${rarityClass(character.rarity)}">${esc(character.rarity)}</span>${options.owned ? `<span class="chip cyan">x${options.owned}</span>` : ''}</div>
      <button class="char-fav${character.wishlisted ? ' on' : ''}" data-action="wishlist-toggle" data-id="${attr(character.id)}" aria-label="Toggle wishlist" aria-pressed="${character.wishlisted ? 'true' : 'false'}">${icon('heart')}</button>
      <div class="char-bottom">
        <strong>${esc(character.name)}</strong>
        <span>${esc(character.animeTitle || character.roleLabel || 'Unregistered archive')}</span>
        <div class="char-meta"><span>${icon('star')} ${compact(character.favourites)}</span><span>#${esc(character.id)}</span></div>
      </div>
    </div>
  </div>`;
}

function activityIcon(kind) {
  const map = { summon: 'summon', bid: 'store', auction: 'store', level: 'bolt', daily: 'ticket', weekly: 'ticket', sunday: 'ticket', care: 'heart', quest: 'clock', idle: 'clock', raffle: 'ticket', trivia: 'search', guess: 'search', reflex: 'bolt', chest: 'chest', exchange: 'refresh', wishlist: 'heart', upkeep: 'yen', market_list: 'store', market_offer: 'store', market_sale: 'yen', market_buy: 'store', market_reject: 'x', market_withdraw: 'refresh', market_cancel: 'x', market_expire: 'clock' };
  return map[kind] || 'spark';
}

const DB_METRICS = [
  { key: 'yen', label: 'Yen', kind: 'currency', color: '#ffd166' },
  { key: 'ken', label: 'Ken', kind: 'currency', color: '#4cd7f6' },
  { key: 'legendary', label: 'Legendary', kind: 'count', color: '#ffb95f' },
  { key: 'epic', label: 'Epic', kind: 'count', color: '#c084fc' },
  { key: 'rare', label: 'Rare', kind: 'count', color: '#60a5fa' },
  { key: 'common', label: 'Common', kind: 'count', color: '#94a3b8' },
  { key: 'total', label: 'Collection', kind: 'count', color: '#34d399' },
  { key: 'summons', label: 'Summons', kind: 'count', color: '#f472b6' },
  { key: 'quests', label: 'Quests', kind: 'count', color: '#a3e635' }
];

function dbChartPoints(values, width, height) {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = (max - min) || 1;
  const padTop = 26;
  const padBottom = 34;
  const padX = 8;
  const last = values.length - 1;
  return values.map((value, index) => ({
    x: padX + (index / last) * (width - padX * 2),
    y: padTop + (1 - (value - min) / span) * (height - padTop - padBottom),
    value
  }));
}

function dbSmoothPath(points) {
  if (points.length < 2) return '';
  let path = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    path += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return path;
}

function bindDashChartHover(host) {
  if (host._hoverBound) return;
  host._hoverBound = true;
  const move = (event) => {
    const chart = host._chart;
    const plot = host.querySelector('.db-chart-plot');
    if (!chart || !plot) return;
    const rect = plot.getBoundingClientRect();
    if (!rect.width) return;
    const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const index = Math.round(ratio * (chart.values.length - 1));
    const point = chart.pts[index];
    const xPct = (point.x / chart.width) * 100;
    const yPct = (point.y / chart.height) * 100;
    const guide = host.querySelector('.db-guide');
    const dot = host.querySelector('.db-dot');
    const tip = host.querySelector('.db-tip');
    if (guide) { guide.hidden = false; guide.style.left = `${xPct}%`; }
    if (dot) { dot.hidden = false; dot.style.left = `${xPct}%`; dot.style.top = `${yPct}%`; dot.style.background = chart.metric.color; }
    if (tip) {
      tip.hidden = false;
      tip.style.left = `${xPct}%`;
      tip.style.top = `${yPct}%`;
      tip.textContent = `${new Date(chart.days[index]).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} // ${chart.fmt(point.value)}`;
      tip.classList.toggle('flip', xPct > 62);
    }
  };
  const leave = () => {
    ['.db-guide', '.db-dot', '.db-tip'].forEach((sel) => {
      const el = host.querySelector(sel);
      if (el) el.hidden = true;
    });
  };
  host.addEventListener('pointermove', move);
  host.addEventListener('pointerleave', leave);
}

function renderDashChart() {
  const host = $('#db-chart');
  if (!host) return;
  const history = state.history;
  const metric = DB_METRICS.find((item) => item.key === (state.dashMetric || 'yen')) || DB_METRICS[0];
  const values = history?.series?.[metric.key];
  if (!values || !values.length) {
    host.innerHTML = `<div class="db-chart-empty">${icon('grid')} NO TELEMETRY YET</div>`;
    hydrateIcons(host);
    return;
  }
  const days = history.days || [];
  const width = 800;
  const height = 300;
  const points = dbChartPoints(values, width, height);
  const line = dbSmoothPath(points);
  const area = `${line} L ${points[points.length - 1].x.toFixed(1)} ${height} L ${points[0].x.toFixed(1)} ${height} Z`;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const last = values[values.length - 1];
  const delta = last - values[0];
  const fmt = (value) => (metric.kind === 'currency' ? currency(value, metric.key) : num(value));
  const fmtExact = (value) => (metric.kind === 'currency' ? currencyExact(value, metric.key) : num(value));
  const dateLabel = (stamp) => new Date(stamp).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const gridLines = [0.25, 0.5, 0.75].map((fraction) => {
    const y = 26 + fraction * (height - 60);
    return `<line class="db-grid-line" x1="0" y1="${y.toFixed(1)}" x2="${width}" y2="${y.toFixed(1)}" vector-effect="non-scaling-stroke"/>`;
  }).join('');

  host.innerHTML = `
    <div class="db-chart-head">
      <div class="db-chart-now"><span class="db-chart-label">${esc(metric.label.toUpperCase())}</span><strong>${fmtExact(last)}</strong></div>
      <span class="db-chart-delta ${delta >= 0 ? 'up' : 'down'}">${delta >= 0 ? '▲' : '▼'} ${fmt(Math.abs(delta))} // 30D</span>
      <div class="db-chart-range"><span>LOW ${fmt(min)}</span><span>HIGH ${fmt(max)}</span></div>
    </div>
    <div class="db-chart-plot">
      <svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id="dbFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stop-color="${metric.color}" stop-opacity=".38"/>
            <stop offset="1" stop-color="${metric.color}" stop-opacity="0"/>
          </linearGradient>
        </defs>
        ${gridLines}
        <path class="db-area" d="${area}" fill="url(#dbFill)"/>
        <path class="db-line" d="${line}" stroke="${metric.color}" pathLength="1" vector-effect="non-scaling-stroke"/>
      </svg>
      <div class="db-guide" hidden></div>
      <div class="db-dot" hidden></div>
      <div class="db-tip" hidden></div>
      <div class="db-x"><span>${dateLabel(days[0])}</span><span>${dateLabel(days[Math.floor(days.length / 2)])}</span><span>${dateLabel(days[days.length - 1])}</span></div>
      <div class="db-y"><span>${fmt(max)}</span><span>${fmt(min)}</span></div>
    </div>`;
  host._chart = { values, days, pts: points, width, height, metric, fmt: fmtExact };
  bindDashChartHover(host);
}

function renderDashboard() {
  if (!state.dashboard) return;
  const dash = state.dashboard;
  updateUser(dash.user);
  const roster = state.roster.data || { roster: [], summary: dash.roster };
  const summary = dash.roster || roster.summary;
  const earnData = state.work || {};
  const daily = dash.daily;
  const pity = state.bootstrap?.banners?.[0]?.pity || { legendaryPity: 0, hardPity: 90, guaranteePending: false };
  const deployments = [
    ...(earnData.quests || []).filter((row) => row.status === 'active').map((row) => ({ ...row, type: 'Quest' })),
    ...(earnData.idleWork || []).filter((row) => row.status === 'active').map((row) => ({ ...row, type: 'Idle shift' }))
  ];
  const pityPct = percent(pity.legendaryPity || 0, pity.hardPity || 90);
  const login = daily.login;
  const streakDays = (login.days || []).map((reward) => {
    const done = login.claimedToday ? reward.day <= login.cycleDay : reward.day < login.cycleDay;
    const current = !login.claimedToday && reward.day === login.cycleDay;
    const tokens = [
      reward.yen ? `<span class="reward-token yen">${currencyExact(reward.yen, 'yen')}</span>` : '',
      reward.ken ? `<span class="reward-token ken">${currencyExact(reward.ken, 'ken')}</span>` : ''
    ].filter(Boolean).join('');
    return `<div class="streak-day ${done ? 'done' : ''} ${current ? 'current' : ''}">
      <div class="streak-day-top"><span>Day ${reward.day}</span><i class="streak-state">${done ? icon('check') : current ? icon('ticket') : icon('lock')}</i></div>
      <div class="streak-day-rewards">${tokens || '<span class="reward-token empty">—</span>'}</div>
    </div>`;
  }).join('');
  const activity = state.activity?.activity || [];
  const weekly = daily.weekly;
  const weeklyReward = weekly?.reward || { yen: 50000, ken: 1 };
  const weeklyReset = weekly?.resetAt || serverNow() + 7 * 24 * 60 * 60 * 1000;
  const weeklyAvailable = Boolean(weekly?.available);

  $('#main').innerHTML = `
    <div class="stack">
      <div class="dash-head dashboard-head db-hero">
        <div class="dash-hero-copy">
          <h2>Welcome Back! <span class="db-grad">${esc(state.user?.displayName || 'Player')}</span>.<br><span class="db-grad">Ready to collect Characters?</span></h2>
        </div>
        <div class="dash-hero-visual">
          <img class="dash-hero-rem" src="/assets/rem-sticker.png" alt="Rem" draggable="false">
        </div>
        <div class="dash-meta">
          <span class="chip cyan">${icon('clock')} SESSION ${new Date(serverNow()).toISOString().slice(11, 19)} UTC</span>
          <span class="chip">${icon('refresh')} DATA-SYNC ${timeAgo(dash.serverTime)}</span>
        </div>
      </div>

      <div class="metric-grid db-stats">
        <article class="metric db-anim" style="--i:0"><div class="metric-label"><span>Characters Capacity</span><span class="metric-icon">${icon('users')}</span></div><div class="metric-value">${summary.count}<small>/ ${summary.slots}</small></div><div class="metric-foot">ACTIVE LOAD ${percent(summary.count, summary.slots)}%<div class="progress"><span style="width:${percent(summary.count, summary.slots)}%"></span></div></div></article>
        <article class="metric db-anim" style="--i:1"><div class="metric-label"><span>Total Rating</span><span class="metric-icon">${icon('shield')}</span></div><div class="metric-value">${num(summary.power)}</div><div class="metric-foot">SUMMED ACROSS ALL OWNED CHARACTERS</div></article>
        <article class="metric db-anim" style="--i:2"><div class="metric-label"><span>Daily upkeep</span><span class="metric-icon">${icon('yen')}</span></div><div class="metric-value">${currency(summary.upkeep, 'yen')}</div><div class="metric-foot">CHARGED DAILY 00:00 UTC // UNPAID BILL COSTS TRUST</div></article>
        <article class="metric db-anim" style="--i:3"><div class="metric-label"><span>Soft pity telemetry</span><span class="metric-icon">${icon('summon')}</span></div><div class="metric-value">${pity.legendaryPity || 0}<small>/ ${pity.hardPity || 90}</small></div><div class="metric-foot">${pity.guaranteePending ? 'FEATURED GUARANTEE CHARGING' : '50/50 AT 90 PULLS'}<div class="progress gold"><span style="width:${pityPct}%"></span></div></div></article>
      </div>

      <div class="dash-rewards">
        <section class="panel reward-panel daily-panel">
          <div class="panel-head">
            <div><p class="eyebrow">DAILY PROTOCOL</p><h3>Daily supply drop</h3></div>
            <span class="chip ${login.claimedToday ? '' : 'cyan'}">DAY ${login.cycleDay}/${(login.days || []).length || 7}</span>
          </div>
          <div class="panel-body reward-card">
            <div class="daily-status">
              <div>
                <p class="eyebrow">STREAK // ${login.streak || 0} DAY${login.streak === 1 ? '' : 'S'}</p>
                <h4>${login.claimedToday ? "Today's drop is secured." : 'Your daily drop is ready.'}</h4>
                <p>${login.claimedToday ? 'Return tomorrow to extend the cycle and keep the streak alive.' : 'Claim today, then return tomorrow to extend the cycle.'}</p>
              </div>
              <span class="reward-day"><span>Day</span><strong>${login.cycleDay}</strong></span>
            </div>
            <div class="streak-row">${streakDays}</div>
            <div class="reward-actions">
              <button class="btn ${login.available ? 'btn-primary' : 'btn-ghost'} btn-block" data-action="claim-daily" ${login.available ? '' : 'disabled'}>${login.available ? 'CLAIM DAILY PROTOCOL' : 'DAILY CLAIMED'}</button>
            </div>
          </div>
        </section>

        <section class="panel weekly-panel reward-panel">
          <div class="panel-head"><div><p class="eyebrow purple">WEEKLY PROTOCOL</p><h3>Weekly supply drop</h3></div><span class="chip ${weeklyAvailable ? 'purple' : ''}">${weeklyAvailable ? 'READY' : `NEXT IN ${clock(weeklyReset - serverNow())}`}</span></div>
          <div class="panel-body">
            <p class="reward-copy">Fixed supply, direct pickup. No draw and no streak requirements.</p>
            <div class="weekly-prize-grid">
              <div class="weekly-prize-tile yen"><span>YEN</span><strong>${currencyExact(weeklyReward.yen, 'yen')}</strong></div>
              <div class="weekly-prize-tile ken"><span>KEN</span><strong>${currencyExact(weeklyReward.ken, 'ken')}</strong></div>
            </div>
            <div class="split-line"><span>WEEKLY RESET</span><strong>${new Date(weeklyReset).toISOString().slice(0, 10)} // 00:00 UTC</strong></div>
            <button class="btn ${weeklyAvailable ? 'btn-gold' : 'btn-ghost'} btn-block" data-action="claim-weekly" ${weeklyAvailable ? '' : 'disabled'}>${weeklyAvailable ? 'CLAIM WEEKLY SUPPLY' : 'WEEKLY SUPPLY CLAIMED'}</button>
          </div>
        </section>
      </div>

      <section class="panel db-graph db-anim" style="--i:4">
        <div class="panel-head">
          <div><p class="eyebrow">GROWTH TELEMETRY</p><h3>30-day trends</h3></div>
          <span class="chip cyan">${icon('bolt')} LIVE DATA</span>
        </div>
        <div class="panel-body">
          <div class="db-metrics" role="tablist" aria-label="Chart metric">
            ${DB_METRICS.map((item) => `<button type="button" class="db-metric ${item.key === (state.dashMetric || 'yen') ? 'active' : ''}" data-action="dash-metric" data-metric="${item.key}" style="--mc:${item.color}"><i></i>${item.label}</button>`).join('')}
          </div>
          <div class="db-chart" id="db-chart"></div>
        </div>
      </section>

      <div class="dash-lower">
        <div class="stack">
          <section class="panel">
            <div class="panel-head"><h3>Active Deployments</h3><span class="chip">${deployments.length} RUNNING</span></div>
            <div class="panel-body">
              ${deployments.length ? deployments.map((row) => {
                const progress = percent(serverNow() - row.startedAt, row.endsAt - row.startedAt);
                const ready = row.endsAt <= serverNow();
                return `<div class="deployment">
                  <div class="deployment-top"><strong>${esc(row.name || row.type)} <span class="muted">// ${esc(row.characterName || '')}</span></strong><span data-ends="${attr(row.endsAt)}">${clock(row.endsAt - serverNow())}</span></div>
                  <div class="progress ${row.type === 'Idle shift' ? 'gold' : ''}"><span data-progress-start="${attr(row.startedAt)}" data-progress-end="${attr(row.endsAt)}" style="width:${progress}%"></span></div>
                  <div class="deployment-meta"><span>${esc(row.type)} // ${esc(row.difficulty || row.duration || '')}</span><span>${ready ? `<button class="btn btn-xs btn-primary" data-action="${row.type === 'Idle shift' ? 'claim-idle' : 'claim-quest'}" data-id="${attr(row.id)}">CLAIM</button>` : `REWARD ${currency(row.rewardYen || row.reward_yen || 0, 'yen')}`}</span></div>
                </div>`;
              }).join('') : `<div class="empty"><strong>No active deployments.</strong>Deploy characters from Work & Quests or the roster.</div>`}
            </div>
          </section>

          <section class="panel">
            <div class="panel-head"><h3>Recent System Activity</h3><span class="chip">LIVE TELEMETRY</span></div>
            <div class="panel-body activity-list">
              ${activity.length ? activity.slice(0, 6).map((item) => `<div class="activity-row"><span class="activity-icon">${icon(activityIcon(item.kind))}</span><div class="activity-copy"><strong>${esc(item.message)}</strong><span>${timeAgo(item.created_at)}</span></div></div>`).join('') : '<div class="empty">No activity logged yet.</div>'}
            </div>
          </section>
        </div>

        <div class="stack">
          <section class="panel"><div class="panel-head"><h3>Tactical Shortcuts</h3><span class="chip">HUD JUMP</span></div><div class="panel-body"><div class="quick-grid">
            <button class="quick" data-view="announcements" data-nav="announcements">${icon('megaphone')} Announcements</button>
            <button class="quick" data-view="chat" data-nav="chat">${icon('chat')} Global Chat</button>
            <button class="quick" data-view="summon" data-nav="summon">${icon('summon')} Summon</button>
            <button class="quick" data-view="search" data-nav="search">${icon('search')} Index</button>
            <button class="quick" data-view="roster" data-nav="roster">${icon('users')} My Characters</button>
            <button class="quick" data-view="work" data-nav="work">${icon('clock')} Work & Quests</button>
            <button class="quick" data-view="market" data-nav="market">${icon('store')} Market</button>
            <button class="quick" data-view="auctions" data-nav="auctions">${icon('bolt')} Auctions</button>
            <button class="quick" data-view="arcade" data-nav="arcade">${icon('dice')} Arcade</button>
            <button class="quick" data-view="guess" data-nav="guess">${icon('search')} Guess the Character</button>
          </div></div></section>

          <section class="panel"><div class="panel-body">
            <div class="row-between"><div><p class="eyebrow">ACCOUNT</p><h3>${esc(state.user?.displayName || 'Player')}</h3></div><span class="avatar">${esc(initials(state.user?.displayName))}</span></div>
            <div class="kv-grid"><div class="kv"><span>YEN</span><strong>${currency(state.user?.yen, 'yen')}</strong></div><div class="kv"><span>KEN</span><strong>${currency(state.user?.ken, 'ken')}</strong></div></div>
            <button class="btn btn-ghost btn-block" style="margin-top:12px" data-action="account">${icon('user')} ACCOUNT & SESSION</button>
          </div></section>
        </div>
      </div>
    </div>`;
  hydrateIcons($('#main'));
  renderDashChart();
}

const GUESS_RULES = { rounds: 10, correctYen: 600, wrongYen: 250, perfectYen: 1500, cooldown: 30 * 60 * 1000 };
const MP_MODES = { lms: 'LAST ONE STANDING', race: 'FIRST SIGNAL' };

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function mpState() {
  if (!state.mp) {
    state.mp = {
      lobby: null, lobbies: [], lobbiesAt: 0, lobbiesBusy: false,
      animeQ: '', animeResults: [], selected: [],
      mode: 'lms', rounds: 5, ante: 0, pollSeq: 0, polling: false, painted: '', sig: '', seeded: false, lastOutcome: null,
      lobbyWatch: null, lobbiesSig: ''
    };
  }
  return state.mp;
}

function syncMpSelected(st) {
  const mp = mpState();
  if (mp.seeded) return;
  mp.seeded = true;
  if (!st?.lobby?.isHost) return;
  const ids = st.lobby.animeIds || [];
  mp.selected = ids.map((id) => {
    const found = (st.lobby.animeTitles || []).find((item) => Number(item.id) === Number(id));
    return { id: Number(id), title: found?.title || `Anime #${id}` };
  });
}

function modeHead(num, eyebrow, title, tag) {
  return `<header class="gm-mode-head">
    <span class="gm-mode-num">${esc(num)}</span>
    <div class="gm-mode-title"><p class="eyebrow">${esc(eyebrow)}</p><h3>${esc(title)}</h3></div>
    ${tag ? `<span class="gm-mode-tag">${esc(tag)}</span>` : ''}
  </header>`;
}

function renderGuess() {
  const daily = state.work?.daily;
  if (!daily) return;
  mpState();
  syncMpSelected(state.mp.lobby);
  $('#main').innerHTML = `
    <div class="stack guess-page">
      <div class="gs-head">
        <div><p class="eyebrow">TARGET DECRYPTION</p><h2>Guess the Character</h2></div>
        <div class="gs-chips"><span class="chip purple">3 MODES</span><span class="chip">SOLO // GAUNTLET // MULTIPLAYER</span></div>
      </div>
      ${soloPanelHtml()}
      ${gauntletPanelHtml()}
      ${mpPanelHtml()}
    </div>`;
  hydrateIcons($('#main'));

  const cooling = Number(daily.guess?.cooldownRemaining || 0);
  if (cooling > 0 && !state.guess) {
    armGuessUnlock(cooling);
  } else if (state.guessUnlockTimer) {
    clearTimeout(state.guessUnlockTimer);
    state.guessUnlockTimer = null;
    state.guessUnlockAt = 0;
  }
  if (state.marathon === undefined) refreshMarathon();
  if (!state.mp.lobby) {
    refreshLobbies();
    startLobbyWatch();
  }
  if (state.mp.lobby) startMpPoll();
}

// One timer per cooldown instead of one per render. Previously every re-render
// of the guess page scheduled another full setView() for the same deadline,
// which is what made the page keep flashing back to the loading screen.
function armGuessUnlock(cooling) {
  const at = Date.now() + cooling + 400;
  if (state.guessUnlockTimer && Math.abs(state.guessUnlockAt - at) < 1500) return;
  if (state.guessUnlockTimer) clearTimeout(state.guessUnlockTimer);
  state.guessUnlockAt = at;
  state.guessUnlockTimer = setTimeout(async () => {
    state.guessUnlockTimer = null;
    state.guessUnlockAt = 0;
    if (state.view !== 'guess' || state.guess) return;
    try {
      state.work = await api('/earn');
    } catch (_) {
      return;
    }
    if (state.view === 'guess') renderGuess();
  }, cooling + 400);
}

/* ------------------------------------------------------------------ single */

function soloPanelHtml() {
  const guess = state.work?.daily?.guess || {};
  const cooling = Number(guess.cooldownRemaining || 0);
  const active = state.guess;
  const body = active
    ? `<div class="gm-solo-grid">
        <div class="gs-art">
          <img src="${attr(safeImage(active.image))}" alt="Mystery character">
          <span class="gs-scan"></span>
          <div class="gs-art-tags"><span class="chip purple">SIGNAL LOCKED</span><span class="chip">1 OF 4</span></div>
        </div>
        <div class="gm-solo-side">
          <div class="gm-prize">Win <strong>+3,000 YEN</strong></div>
          <div class="gs-question"><p class="eyebrow">TARGET DECRYPTION</p><h3>Who is this character?</h3></div>
          <div class="gs-options">${active.options.map((option, index) => `<button class="gs-option" data-action="guess-answer" data-index="${index}"><b>${String.fromCharCode(65 + index)}</b><span>${esc(option)}</span></button>`).join('')}</div>
        </div>
      </div>`
    : `<div class="gm-idle">
        <span class="gm-idle-glyph">${icon('search')}</span>
        <div class="gm-idle-copy">
          <h4>One encrypted portrait.</h4>
          <p>Four names, one answer. The quickest read in the archive — perfect for a daily warm-up.</p>
          <div class="gm-meta-row"><span>+3,000 YEN</span><span>45 EXP</span><span>6 MIN COOLDOWN</span></div>
        </div>
        <div class="gm-idle-cta">
          <button class="btn btn-primary" data-action="guess-start" ${guess.available ? '' : 'disabled'}>${icon('search')} START SINGLE</button>
          ${guess.available ? '' : `<span class="gm-cool" data-ends="${attr(serverNow() + cooling)}">${clock(cooling)}</span>`}
        </div>
      </div>`;
  return `<section class="gm-mode gm-mode-solo">${modeHead('01', 'WARM-UP', 'Single Guess', '+3,000 YEN')}${body}</section>`;
}

/* ---------------------------------------------------------------- gauntlet */

function gauntletPanelHtml() {
  const info = state.marathonInfo;
  const rules = info?.rules || GUESS_RULES;
  const m = state.marathon;
  const fb = state.marathonFeedback;
  const summary = state.marathonSummary;
  let body;

  if (m) {
    const index = Number(m.index || 0);
    const total = Number(m.total || rules.rounds);
    const dots = Array.from({ length: total }, (_, i) => `<span class="gm-dot ${i < index ? 'is-done' : i === index ? 'is-now' : ''}"></span>`).join('');
    body = `<div class="gm-run-head">
        <div class="gm-run-progress">${dots}</div>
        <div class="gm-run-stats"><span><b>${Number(m.correct || 0)}</b> HITS</span><span><b>${Number(m.wrong || 0)}</b> MISSES</span><span>ROUND <b>${index + 1}</b> / ${total}</span></div>
      </div>
      <div class="gm-solo-grid">
        <div class="gs-art">
          <img src="${attr(safeImage(m.question.image))}" alt="Mystery character">
          <span class="gs-scan"></span>
          <div class="gs-art-tags"><span class="chip purple">GAUNTLET RUN</span><span class="chip">${index + 1} / ${total}</span></div>
        </div>
        <div class="gm-solo-side">
          <div class="gm-prize"><strong>+${num(rules.correctYen)}</strong> / HIT · <strong>−${num(rules.wrongYen)}</strong> / MISS</div>
          <div class="gs-question"><p class="eyebrow">TARGET DECRYPTION</p><h3>Who is this character?</h3></div>
          <div class="gs-options">${m.question.options.map((option, i) => {
            let cls = '';
            if (fb) {
              if (i === fb.answerIndex) cls = 'is-correct';
              else if (i === fb.chosen) cls = 'is-wrong';
            }
            return `<button class="gs-option ${cls}" data-action="marathon-answer" data-index="${i}" ${fb ? 'disabled' : ''}><b>${String.fromCharCode(65 + i)}</b><span>${esc(option)}</span></button>`;
          }).join('')}</div>
          ${fb ? `<div class="gm-flash ${fb.correct ? 'win' : 'lose'}">${fb.correct ? `${icon('check')} CORRECT` : `${icon('x')} ${esc(fb.correctAnswer)}`}</div>` : ''}
        </div>
      </div>`;
  } else if (summary) {
    const stats = summary.stats || {};
    const payout = summary.payout || {};
    const perfect = Number(stats.correct || 0) === Number(stats.total || rules.rounds);
    body = `<div class="gm-summary">
        <div class="gm-summary-ring ${perfect ? 'perfect' : ''}">
          <b>${Number(stats.correct || 0)}</b><span>/ ${Number(stats.total || rules.rounds)}</span>
        </div>
        <div class="gm-summary-copy">
          <p class="eyebrow">RUN COMPLETE</p>
          <h4>${perfect ? 'Flawless decryption.' : stats.correct >= 7 ? 'Strong signal.' : stats.correct >= 4 ? 'Partial read.' : 'Signal too noisy.'}</h4>
          <div class="gm-meta-row">
            <span class="green">+${currencyExact(payout.yen || 0, 'yen')}</span>
            <span>+${num(payout.exp || 0)} EXP</span>
            <span>${Number(stats.wrong || 0)} MISSES</span>
          </div>
          <button class="btn btn-primary" data-action="marathon-start" ${Number(state.marathonInfo?.cooldownRemaining || 0) > 0 ? 'disabled' : ''}>${icon('refresh')} RUN AGAIN</button>
          ${Number(state.marathonInfo?.cooldownRemaining || 0) > 0 ? `<span class="gm-cool">RECHARGING ${clock(state.marathonInfo.cooldownRemaining)}</span>` : ''}
        </div>
      </div>`;
  } else {
    const cooling = Number(info?.cooldownRemaining || 0);
    body = `<div class="gm-idle">
        <span class="gm-idle-glyph">${icon('flame')}</span>
        <div class="gm-idle-copy">
          <h4>Ten targets. One streak.</h4>
          <p>Back-to-back reads with no safety net. Every hit pays, every miss costs, and a clean run pays a perfect-clear bonus.</p>
          <div class="gm-meta-row"><span class="green">+${num(rules.correctYen)} / HIT</span><span class="red">−${num(rules.wrongYen)} / MISS</span><span class="gold">+${num(rules.perfectYen)} PERFECT</span><span>30 MIN COOLDOWN</span></div>
        </div>
        <div class="gm-idle-cta">
          <button class="btn btn-gold" data-action="marathon-start" ${cooling > 0 ? 'disabled' : ''}>${icon('flame')} START GAUNTLET</button>
          ${cooling > 0 ? `<span class="gm-cool" data-ends="${attr(serverNow() + cooling)}">${clock(cooling)}</span>` : ''}
        </div>
      </div>`;
  }

  return `<section class="gm-mode gm-mode-gauntlet">${modeHead('02', 'ENDURANCE', '10-Round Gauntlet', 'TEN ROUNDS')}${body}</section>`;
}

async function refreshMarathon() {
  try {
    const info = await api('/earn/guess/marathon');
    state.marathonInfo = info;
    state.marathon = info.session || null;
  } catch (error) {
    state.marathonInfo = { cooldownRemaining: 0, rules: GUESS_RULES, session: null };
    state.marathon = null;
  }
  if (state.view === 'guess') renderGuess();
}

async function startMarathonRun() {
  try {
    const data = await api('/earn/guess/marathon/start', { method: 'POST' });
    state.marathon = data;
    state.marathonInfo = { session: data, cooldownRemaining: data.rules.cooldown, rules: data.rules };
    state.marathonSummary = null;
    state.marathonFeedback = null;
    state.marathonLock = false;
    if (state.view === 'guess') renderGuess();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function answerMarathonQuestion(index) {
  const session = state.marathon;
  if (!session || state.marathonLock) return;
  state.marathonLock = true;
  const chosen = Number(index);
  try {
    const result = await api('/earn/guess/marathon/answer', { method: 'POST', body: { token: session.token, index: chosen } });
    const answerIndex = result.correct
      ? chosen
      : Math.max(0, session.question.options.indexOf(result.correctAnswer));
    state.marathonFeedback = { chosen, correct: Boolean(result.correct), answerIndex, correctAnswer: result.correctAnswer };
    if (result.done) {
      state.marathon = null;
      state.marathonSummary = { stats: result.stats, payout: result.payout };
      state.marathonInfo = { ...(state.marathonInfo || {}), session: null, cooldownRemaining: (state.marathonInfo?.rules || GUESS_RULES).cooldown };
      state.work = await api('/earn');
      await loadBootstrap().catch(() => {});
      if (state.view === 'guess') renderGuess();
      toast(`Gauntlet complete: ${result.stats.correct}/${result.stats.total} — +${currencyExact(result.payout.yen, 'yen')}.`, 'success');
      return;
    }
    const next = result.question;
    if (state.view === 'guess') renderGuess();
    await wait(1350);
    if (state.view !== 'guess') return;
    state.marathon = {
      token: session.token,
      total: result.stats.total,
      index: result.stats.index,
      correct: result.stats.correct,
      wrong: result.stats.wrong,
      question: next
    };
    state.marathonFeedback = null;
    renderGuess();
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    state.marathonLock = false;
  }
}

/* ------------------------------------------------------------- multiplayer */

function animeLabel(row) {
  return row.title_english || row.title_romaji || row.title_native || `Anime #${row.id}`;
}

function mpPanelHtml() {
  const mp = mpState();
  if (mp.lobby) return mpRoomHtml(mp.lobby);
  const chips = mp.selected.map((item) => `<button type="button" class="gm-anime-chip" data-action="mp-anime-remove" data-id="${attr(item.id)}">${esc(item.title)} <i>${icon('x')}</i></button>`).join('');
  return `<section class="gm-mode gm-mode-mp">
    ${modeHead('03', 'VERSUS', 'Multiplayer Rooms', 'UP TO 8 PLAYERS')}
    <div class="gm-mp-grid">
      <form id="mp-create-form" class="gm-card gm-create">
        <p class="eyebrow">HOST A ROOM</p>
        <label class="field"><span>MODE</span><select class="input" name="mode">
          <option value="lms" ${mp.mode === 'lms' ? 'selected' : ''}>Last One Standing — 3 lives each</option>
          <option value="race" ${mp.mode === 'race' ? 'selected' : ''}>First Signal — first correct wins the round</option>
        </select></label>
        <label class="field"><span>ROUNDS <b data-mp-rounds>${mp.rounds}</b></span><input class="gm-range" type="range" name="rounds" min="3" max="15" step="1" value="${mp.rounds}" data-mp-rounds-input></label>
        <div class="gm-range-scale"><span>3</span><span>9</span><span>15</span></div>
        <label class="field"><span>ANTE PER PLAYER (YEN) <b data-mp-ante>${num(mp.ante)}</b></span>
          <input class="input gm-ante-input" type="number" name="ante" min="0" max="1000000" step="1000" value="${mp.ante}" placeholder="0 = free play" inputmode="numeric">
        </label>
        <div class="gm-ante-presets">
          ${[[0, 'FREE'], [10000, '10K'], [100000, '100K'], [1000000, '1M']].map(([value, label]) => `<button type="button" class="gm-ante-chip ${mp.ante === value ? 'active' : ''}" data-action="mp-ante" data-value="${value}">${label}</button>`).join('')}
        </div>
        <div class="field"><span>ANIME FILTER <em>BLANK = EVERY ANIME</em></span>
          <input class="input" id="mp-anime-q" placeholder="Search anime by name…" autocomplete="off">
          <div class="gm-anime-results" data-anime-results></div>
          <div class="gm-anime-chips" data-anime-chips>${chips}</div>
        </div>
        <button class="btn btn-primary btn-block" type="submit">${icon('bolt')} CREATE ROOM</button>
      </form>
      <form id="mp-join-form" class="gm-card gm-join">
        <p class="eyebrow">JOIN WITH CODE</p>
        <label class="field"><span>ROOM CODE</span><input class="input gm-code-input" name="code" maxlength="5" placeholder="ABCDE" autocomplete="off" required></label>
        <button class="btn btn-ghost btn-block" type="submit">${icon('arrow')} JOIN ROOM</button>
        <p class="gm-hint">Ask the host for the 5-character room code.</p>
      </form>
    </div>
    <section class="gm-card gm-lobbies">
      <div class="gm-lobby-head"><p class="eyebrow">OPEN ROOMS <b id="gm-lobby-count">${mp.lobbies.length} OPEN</b></p><button class="btn btn-ghost btn-sm" data-action="mp-refresh">${icon('refresh')} REFRESH</button></div>
      <div id="gm-lobbies">${lobbiesHtml(mp.lobbies)}</div>
    </section>
  </section>`;
}

function lobbiesHtml(list) {
  if (!list.length) return `<p class="gm-empty">No open rooms right now. Host one and invite your friends.</p>`;
  return list.map((item) => `<button class="gm-lobby" data-action="mp-open" data-code="${attr(item.code)}">
    <span class="gm-lobby-code">${esc(item.code)}</span>
    <span class="gm-lobby-info">
      <b>${esc(item.host)}</b>
      <small>${MP_MODES[item.mode] || 'LAST ONE STANDING'} · ${item.rounds} ROUNDS${item.ante ? ` · ANTE ${currencyExact(item.ante, 'yen')}` : ''}</small>
      <small>${item.animeTitles?.length ? esc(item.animeTitles.join(' · ')) : 'ALL ANIME'}</small>
    </span>
    <span class="gm-lobby-count">${item.players}/${item.maxPlayers}</span>
  </button>`).join('');
}

function mpPlayerCards(st) {
  const lms = st.lobby.mode === 'lms';
  const revealing = st.lobby.phase === 'reveal' || st.lobby.status === 'finished';
  return st.players.map((player) => {
    const lives = lms
      ? `<span class="gm-lives">${[0, 1, 2].map((n) => `<i class="${n < player.lives ? 'on' : ''}"></i>`).join('')}</span>`
      : '';
    let tag = '';
    if (player.eliminated) tag = '<span class="gm-locked-tag out">ELIMINATED</span>';
    else if (revealing) {
      if (player.correct) {
        const won = lms || st.roundWinnerId === player.id;
        tag = `<span class="gm-locked-tag correct">${icon('check')} ${won ? (lms ? '+100 CORRECT' : '+1 WINNER') : 'CORRECT'}</span>`;
      } else if (player.answered) tag = `<span class="gm-locked-tag wrong">${icon('x')} WRONG</span>`;
      else tag = '<span class="gm-locked-tag wait">NO ANSWER</span>';
    } else if (player.answered) tag = `<span class="gm-locked-tag">${icon('check')} LOCKED IN</span>`;
    return `<div class="gm-player ${player.isMe ? 'is-me' : ''} ${player.eliminated ? 'is-out' : ''} ${revealing && !player.eliminated ? (player.correct ? 'is-right' : 'is-wrong') : ''}">
      <span class="gm-player-name">${esc(player.name)}${player.isHost ? '<b class="gm-host-tag">HOST</b>' : ''}${player.staked ? '<b class="gm-stake-tag">PAID</b>' : ''}</span>
      ${lives}
      <span class="gm-score">${lms ? `${player.score} PTS` : `${player.score} WINS`}</span>
      ${tag}
    </div>`;
  }).join('');
}

function mpRevealHtml(st) {
  const { lobby, players, question } = st;
  const answer = question.correctAnswer || question.options?.[question.answerIndex] || '—';
  const lms = lobby.mode === 'lms';
  let who;
  if (lms) {
    const scorers = players.filter((player) => !player.eliminated && player.correct);
    who = scorers.length
      ? `${scorers.map((player) => esc(player.name)).join(', ')} ${scorers.length === 1 ? 'scored' : 'scored'} +100`
      : 'Nobody answered correctly — no points this round';
  } else {
    const winner = players.find((player) => player.id === st.roundWinnerId);
    who = winner ? `${esc(winner.name)} takes the round +1` : 'Nobody answered correctly — no points this round';
  }
  const left = Math.max(0, Math.ceil(((lobby.revealAt || 0) + (lobby.revealMs || 0) - serverNow()) / 1000));
  const nextLabel = lobby.finalRound ? 'FINAL RESULTS IN' : 'NEXT QUESTION IN';
  return `<div class="gm-reveal-banner ${lms ? '' : 'is-race'}">
    <p class="eyebrow">ROUND ${lobby.round} ANSWER</p>
    <strong>${esc(answer)}</strong>
    <span class="gm-reveal-who">${who}</span>
    <span class="gm-reveal-next">${nextLabel} <b>${left}s</b></span>
  </div>`;
}

function mpQuestionHtml(st) {
  const { lobby, question, me, players } = st;
  const phase = lobby.phase || (question.answerIndex !== undefined && question.answerIndex !== null ? 'reveal' : 'answer');
  const reveal = phase === 'reveal' || question.answerIndex !== undefined && question.answerIndex !== null;
  const locked = me?.answered || me?.eliminated || reveal;
  const options = question.options.map((option, i) => {
    let cls = '';
    if (reveal && i === question.answerIndex) cls = 'is-correct';
    else if (reveal && me?.answerIndex === i) cls = 'is-wrong';
    else if (!reveal && me?.answered && me?.answerIndex === i) cls = 'is-picked';
    return `<button class="gs-option ${cls}" data-action="mp-answer" data-index="${i}" ${locked ? 'disabled' : ''}><b>${String.fromCharCode(65 + i)}</b><span>${esc(option)}</span></button>`;
  }).join('');
  const alive = players.filter((player) => !player.eliminated);
  const answered = alive.filter((player) => player.answered).length;
  const endsAt = reveal ? (lobby.revealAt || serverNow()) + (lobby.revealMs || 0) : lobby.questionAt + lobby.roundMs;
  const note = reveal
    ? ''
    : me?.eliminated
      ? '<div class="gm-flash lose">Spectating this round</div>'
      : me?.answered
        ? `<div class="gm-locked-note">${icon('check')} LOCKED IN — waiting for ${answered >= alive.length ? 'the reveal' : `other players (${answered}/${alive.length})`}…</div>`
        : `<div class="gm-answer-note">${answered}/${alive.length} players answered — choose when ready</div>`;
  return `<div class="gm-mp-stage ${reveal ? 'is-reveal' : 'is-answer'}">
    <div class="gs-art gm-mp-art">
      <img src="${attr(safeImage(question.image))}" alt="Mystery character">
      <span class="gs-scan"></span>
      <div class="gs-art-tags"><span class="chip purple">${MP_MODES[lobby.mode]}</span><span class="chip">ROUND ${lobby.round}</span></div>
    </div>
    <div class="gm-solo-side">
      <div class="gm-roundline">
        <span>ROUND ${lobby.round} / ${lobby.rounds}</span>
        <span class="gm-clock">${icon('clock')} ${reveal ? (lobby.finalRound ? 'RESULTS' : 'NEXT') : ''} <b data-ends="${attr(endsAt)}">${clock(endsAt - serverNow())}</b></span>
      </div>
      <div class="gs-question"><p class="eyebrow">${reveal ? 'ROUND REVEAL' : 'TARGET DECRYPTION'}</p><h3>Who is this character?</h3></div>
      <div class="gs-options ${reveal ? 'is-reveal' : ''}">${options}</div>
      ${reveal ? mpRevealHtml(st) : note}
    </div>
  </div>`;
}

function mpPodiumHtml(st) {
  const lms = st.lobby.mode === 'lms';
  const ranked = st.players.slice().sort((a, b) => {
    if (lms) {
      if (a.eliminated !== b.eliminated) return a.eliminated ? 1 : -1;
      if (b.lives !== a.lives) return b.lives - a.lives;
    }
    return b.score - a.score;
  });
  const rows = ranked.map((player, i) => `<div class="gm-podium-row ${i === 0 ? 'is-first' : ''} ${player.isMe ? 'is-me' : ''}">
    <span class="gm-podium-rank">${i === 0 ? icon('star') : '#' + (i + 1)}</span>
    <span class="gm-podium-name">${esc(player.name)}${player.isHost ? '<b class="gm-host-tag">HOST</b>' : ''}</span>
    <span class="gm-podium-score">${lms ? `${player.score} PTS` : `${player.score} WINS`}</span>
    <span class="gm-podium-lives">${lms ? (player.eliminated ? 'OUT' : `${player.lives} LEFT`) : ''}</span>
  </div>`).join('');
  return `<div class="gm-podium"><p class="eyebrow">FINAL RESULTS</p>${rows}${st.lobby.pot ? `<div class="gm-podium-pot"><span>POT TAKEN</span><strong>${currencyExact(st.lobby.pot, 'yen')}</strong></div>` : ''}</div>`;
}

function mpLiveHtml(st) {
  if (st.lobby.status === 'active' && st.question) {
    const phaseChip = st.lobby.phase === 'reveal'
      ? `<div class="gm-phase-bar is-reveal">${icon('search')} ROUND ${st.lobby.round} REVEAL — answers are in</div>`
      : `<div class="gm-phase-bar">${icon('clock')} ROUND ${st.lobby.round} — waiting for everyone to lock in</div>`;
    return `${phaseChip}<div class="gm-players gm-players-compact">${mpPlayerCards(st)}</div>${mpQuestionHtml(st)}`;
  }
  if (st.lobby.status === 'finished') {
    return `${mpPodiumHtml(st)}<p class="gm-hint">${st.lobby.pot ? `Pot of <b>${currencyExact(st.lobby.pot, 'yen')}</b> collected by the winner. ` : ''}Rewards: 4,000 Yen to the winner, 1,000 Yen to every other player (20-minute reward cooldown).</p>`;
  }
  return `<div class="gm-players">${mpPlayerCards(st)}</div>
    ${st.lobby.ante ? `<div class="gm-pot-line"><span>ANTE PER PLAYER</span><strong>${currencyExact(st.lobby.ante, 'yen')}</strong><span>POT</span><strong class="gold">${currencyExact((st.lobby.ante || 0) * st.players.length, 'yen')}</strong></div>` : ''}
    <p class="gm-wait">${st.players.length}/${st.lobby.maxPlayers} seats filled — share code <b>${esc(st.lobby.code)}</b>.</p>`;
}

function mpControlsHtml(st) {
  const { lobby, players } = st;
  if (lobby.status === 'lobby') {
    if (!lobby.isHost) return `<p class="gm-wait">${icon('clock')} Waiting for the host to launch the match…</p>`;
    const chips = mpState().selected.map((item) => `<button type="button" class="gm-anime-chip" data-action="mp-anime-remove" data-id="${attr(item.id)}">${esc(item.title)} <i>${icon('x')}</i></button>`).join('');
    return `<form id="mp-settings-form" class="gm-settings">
      <label class="field"><span>MODE</span><select class="input" name="mode">
        <option value="lms" ${lobby.mode === 'lms' ? 'selected' : ''}>Last One Standing — 3 lives each</option>
        <option value="race" ${lobby.mode === 'race' ? 'selected' : ''}>First Signal — first correct wins the round</option>
      </select></label>
      <label class="field"><span>ROUNDS <b data-mp-rounds>${lobby.rounds}</b></span><input class="gm-range" type="range" name="rounds" min="3" max="15" step="1" value="${lobby.rounds}" data-mp-rounds-input></label>
      <div class="gm-range-scale"><span>3</span><span>9</span><span>15</span></div>
      <label class="field"><span>ANTE PER PLAYER (YEN) <b data-mp-ante>${num(lobby.ante)}</b></span>
        <input class="input gm-ante-input" type="number" name="ante" min="0" max="1000000" step="1000" value="${lobby.ante}" placeholder="0 = free play" inputmode="numeric">
      </label>
      <div class="gm-ante-presets">
        ${[[0, 'FREE'], [10000, '10K'], [100000, '100K'], [1000000, '1M']].map(([value, label]) => `<button type="button" class="gm-ante-chip ${Number(lobby.ante) === value ? 'active' : ''}" data-action="mp-ante" data-value="${value}">${label}</button>`).join('')}
      </div>
      <div class="field"><span>ANIME FILTER <em>BLANK = EVERY ANIME</em></span>
        <input class="input" id="mp-anime-q" placeholder="Search anime by name…" autocomplete="off">
        <div class="gm-anime-results" data-anime-results></div>
        <div class="gm-anime-chips" data-anime-chips>${chips}</div>
      </div>
    </form>
    <button class="btn btn-primary btn-block gm-launch" id="gm-launch-btn" data-action="mp-start" ${players.length < 2 ? 'disabled' : ''}>${icon('bolt')} LAUNCH MATCH</button>
    <p class="gm-hint" id="gm-launch-hint"${players.length < 2 ? '' : ' style="display:none"'}>At least 2 players are needed to launch.</p>
    ${lobby.ante ? `<p class="gm-hint gm-ante-hint" id="gm-pot-hint">Every player pays <b>${currencyExact(lobby.ante, 'yen')}</b> at kickoff — winner takes the whole <b>${currencyExact(lobby.ante * players.length, 'yen')}</b> pot.</p>` : ''}`;
  }
  if (lobby.status === 'active') {
    return st.me?.eliminated ? '<p class="gm-wait">You are spectating — the match continues.</p>' : '';
  }
  return `<div class="gm-podium-actions">
    ${lobby.isHost ? `<button class="btn btn-primary" data-action="mp-reset">${icon('refresh')} REMATCH</button>` : ''}
    <button class="btn btn-ghost" data-action="mp-leave">LEAVE ROOM</button>
  </div>`;
}

function mpRoomHtml(st) {
  const { lobby, players } = st;
  const filter = lobby.animeTitles?.length ? lobby.animeTitles.map((item) => item.title).join(' · ') : 'ALL ANIME';
  return `<section class="gm-mode gm-mode-mp gm-room is-${lobby.status}">
    <header class="gm-room-head">
      <div class="gm-room-title">
        <p class="eyebrow">ROOM CODE</p>
        <h3 class="gm-room-code">${esc(lobby.code)}</h3>
      </div>
      <div class="gm-room-meta">
        <span class="gm-tag">${MP_MODES[lobby.mode]}</span>
        <span class="gm-tag">${lobby.rounds} ROUNDS</span>
        <span class="gm-tag" id="gm-room-players">${players.length}/${lobby.maxPlayers} PLAYERS</span>
        ${lobby.ante ? `<span class="gm-tag gm-tag-ante">ANTE ${currencyExact(lobby.ante, 'yen')}</span>` : ''}
        ${lobby.pot ? `<span class="gm-tag gm-tag-pot">POT ${currencyExact(lobby.pot, 'yen')}</span>` : ''}
        <span class="gm-tag gm-tag-wide" title="${attr(filter)}">${esc(filter)}</span>
      </div>
      <div class="gm-room-actions">
        <button class="btn btn-ghost btn-sm" data-action="mp-copy">${icon('layers')} COPY CODE</button>
        <button class="btn btn-ghost btn-sm" data-action="mp-leave">LEAVE</button>
      </div>
    </header>
    <div id="gm-room-live">${mpLiveHtml(st)}</div>
    <div id="gm-room-controls">${mpControlsHtml(st)}</div>
  </section>`;
}

async function refreshLobbies(force = false) {
  const mp = mpState();
  if (mp.lobbiesBusy) return;
  if (!force && Date.now() - mp.lobbiesAt < 15000) return;
  mp.lobbiesBusy = true;
  try {
    const data = await api('/guess/lobbies');
    mp.lobbies = data.lobbies || [];
    mp.lobbiesAt = Date.now();
  } catch (_) {
    mp.lobbiesBusy = false;
    return;
  }
  mp.lobbiesBusy = false;
  // Only touch the DOM when the list really changed - rewriting identical
  // markup restarts the row animations and reads as a page refresh.
  const sig = mp.lobbies.map((item) => [item.code, item.players, item.maxPlayers, item.rounds, item.mode, item.ante, item.host].join('~')).join('|');
  if (mp.lobbiesSig !== sig) {
    mp.lobbiesSig = sig;
    const box = $('#gm-lobbies');
    if (box) box.innerHTML = lobbiesHtml(mp.lobbies);
  }
  const count = $('#gm-lobby-count');
  if (count) count.textContent = `${mp.lobbies.length} OPEN`;
}

// Keep the open-rooms board current while the player is browsing it (no room
// of their own). Repaints are change-gated inside refreshLobbies, so a quiet
// 15s poll never disturbs the page.
function startLobbyWatch() {
  const mp = mpState();
  if (mp.lobbyWatch) return;
  mp.lobbyWatch = setInterval(() => {
    if (!state.token || state.view !== 'guess' || mp.lobby) {
      clearInterval(mp.lobbyWatch);
      mp.lobbyWatch = null;
      return;
    }
    if (document.hidden) return;
    refreshLobbies(true);
  }, 15000);
}

function paintAnimeResults() {
  const box = $('[data-anime-results]');
  if (!box) return;
  const mp = mpState();
  box.innerHTML = mp.animeResults.map((row) => `<button type="button" class="gm-anime-hit" data-action="mp-anime-pick" data-id="${row.id}" data-title="${attr(animeLabel(row))}">
    <span>${esc(animeLabel(row))}</span><small>${esc([row.format, row.season_year].filter(Boolean).join(' · ') || 'ANIME')}</small>
  </button>`).join('');
}

function paintAnimeChips() {
  const box = $('[data-anime-chips]');
  if (!box) return;
  const mp = mpState();
  box.innerHTML = mp.selected.map((item) => `<button type="button" class="gm-anime-chip" data-action="mp-anime-remove" data-id="${attr(item.id)}">${esc(item.title)} <i>${icon('x')}</i></button>`).join('');
  hydrateIcons(box);
}

function paintLobbyLive(st) {
  const box = $('#gm-room-live');
  if (!box) return;
  const sig = [
    st.lobby.status, st.lobby.round, st.lobby.phase, st.lobby.finalRound ? 1 : 0,
    st.roundWinnerId || '',
    st.players.map((player) => `${player.id}:${player.lives}:${player.score}:${player.answered}:${player.correct}:${player.eliminated}:${player.answerIndex}`).join(','),
    st.me?.answered, st.me?.correct, st.me?.eliminated,
    st.question?.image || '', st.question?.answerIndex ?? ''
  ].join('|');
  const mp = mpState();
  if (mp.sig === sig) return;
  mp.sig = sig;
  box.innerHTML = mpLiveHtml(st);
  hydrateIcons(box);
}

// Patch the parts of the room that a join changes but a status change doesn't:
// the player counter, the launch button, its hint and the ante pot. The room
// poll runs every 1.2s, so this must stay surgical - rebuilding the settings
// form here would reset whatever the host is typing.
function paintLobbyChrome(st) {
  if (!st?.lobby || st.lobby.status !== 'lobby') return;
  const players = Array.isArray(st.players) ? st.players : [];
  const ready = players.length >= 2;
  const tag = $('#gm-room-players');
  if (tag) tag.textContent = `${players.length}/${st.lobby.maxPlayers} PLAYERS`;
  const launch = $('#gm-launch-btn');
  if (launch) launch.disabled = !ready;
  const hint = $('#gm-launch-hint');
  if (hint) hint.style.display = ready ? 'none' : '';
  const pot = $('#gm-pot-hint');
  if (pot && st.lobby.ante) {
    pot.innerHTML = `Every player pays <b>${currencyExact(st.lobby.ante, 'yen')}</b> at kickoff — winner takes the whole <b>${currencyExact(st.lobby.ante * players.length, 'yen')}</b> pot.`;
  }
}

async function startMpPoll() {
  const mp = mpState();
  if (mp.polling) return;
  mp.polling = true;
  const seq = ++mp.pollSeq;
  while (state.view === 'guess' && mp.lobby && mp.lobby.lobby.status !== 'finished' && seq === mp.pollSeq) {
    await wait(1200);
    if (state.view !== 'guess' || !mp.lobby || seq !== mp.pollSeq) break;
    try {
      const fresh = await api(`/guess/lobby/${mp.lobby.lobby.code}`);
      const statusChanged = fresh.lobby.status !== mp.painted;
      mp.lobby = fresh;
      if (fresh.lobby.status === 'finished') {
        mp.painted = 'finished';
        mp.sig = '';
        renderGuess();
        break;
      }
      if (statusChanged) {
        mp.painted = fresh.lobby.status;
        mp.sig = '';
        renderGuess();
      } else {
        paintLobbyLive(fresh);
        paintLobbyChrome(fresh);
      }
    } catch (error) {
      mp.lobby = null;
      toast(error.message, 'error');
      if (state.view === 'guess') renderGuess();
      break;
    }
  }
  mp.polling = false;
}

async function createLobbyFromForm(form) {
  const mp = mpState();
  const data = new FormData(form);
  mp.mode = String(data.get('mode') || 'lms');
  mp.rounds = Number(data.get('rounds')) || 5;
  mp.ante = Math.max(0, Math.min(1000000, Math.trunc(Number(data.get('ante')) || 0)));
  try {
    const lobby = await api('/guess/lobby', {
      method: 'POST',
      body: { mode: mp.mode, rounds: mp.rounds, ante: mp.ante, animeIds: mp.selected.map((item) => item.id) }
    });
    mp.lobby = lobby;
    mp.painted = lobby.lobby.status;
    mp.sig = '';
    mp.seeded = false;
    if (state.view === 'guess') renderGuess();
    toast(`Room ${lobby.lobby.code} created.`, 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function joinLobbyByCode(code) {
  const mp = mpState();
  const target = String(code || '').trim().toUpperCase();
  if (target.length < 4) return toast('That room code looks too short.', 'error');
  try {
    const lobby = await api(`/guess/lobby/${encodeURIComponent(target)}/join`, { method: 'POST' });
    mp.lobby = lobby;
    mp.painted = lobby.lobby.status;
    mp.sig = '';
    mp.seeded = false;
    if (state.view === 'guess') renderGuess();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function leaveLobbyRoom() {
  const mp = mpState();
  if (!mp.lobby) return;
  const code = mp.lobby.lobby.code;
  mp.pollSeq += 1;
  mp.lobby = null;
  mp.painted = '';
  mp.sig = '';
  mp.seeded = false;
  if (state.view === 'guess') renderGuess();
  try {
    await api(`/guess/lobby/${code}/leave`, { method: 'POST' });
    await refreshLobbies(true);
  } catch (_) { /* room may already be gone */ }
}

async function saveMpSettings() {
  const mp = mpState();
  const form = $('#mp-settings-form');
  if (!mp.lobby || !form) return;
  const data = new FormData(form);
  try {
    const lobby = await api(`/guess/lobby/${mp.lobby.lobby.code}/settings`, {
      method: 'POST',
      body: {
        mode: String(data.get('mode') || 'lms'),
        rounds: Number(data.get('rounds')) || 5,
        ante: Math.max(0, Math.min(1000000, Math.trunc(Number(data.get('ante')) || 0))),
        animeIds: mp.selected.map((item) => item.id)
      }
    });
    mp.ante = Number(lobby.lobby.ante) || 0;
    mp.lobby = lobby;
    mp.sig = '';
    paintLobbyLive(lobby);
  } catch (error) {
    toast(error.message, 'error');
  }
}

function setMpAnte(value) {
  const mp = mpState();
  const amount = Math.max(0, Math.min(1000000, Math.trunc(Number(value) || 0)));
  mp.ante = amount;
  document.querySelectorAll('.gm-ante-input').forEach((input) => { input.value = String(amount); });
  document.querySelectorAll('[data-mp-ante]').forEach((label) => { label.textContent = num(amount); });
  document.querySelectorAll('.gm-ante-chip').forEach((chip) => chip.classList.toggle('active', Number(chip.dataset.value) === amount));
  if (mp.lobby?.lobby.isHost) saveMpSettings();
}

async function searchMpAnime(query) {
  const mp = mpState();
  mp.animeQ = query;
  if (query.trim().length < 2) {
    mp.animeResults = [];
    paintAnimeResults();
    return;
  }
  try {
    const data = await api(`/anime?q=${encodeURIComponent(query.trim())}&page=1&limit=10`);
    if (mp.animeQ !== query) return;
    mp.animeResults = (data.anime || []).slice(0, 8);
  } catch (_) {
    mp.animeResults = [];
  }
  paintAnimeResults();
}

function pickMpAnime(id, title) {
  const mp = mpState();
  const animeId = Number(id);
  if (!Number.isInteger(animeId)) return;
  if (mp.selected.some((item) => item.id === animeId)) return;
  if (mp.selected.length >= 12) return toast('Up to 12 anime can be selected.', 'error');
  mp.selected.push({ id: animeId, title });
  mp.animeResults = [];
  mp.animeQ = '';
  const input = $('#mp-anime-q');
  if (input) input.value = '';
  paintAnimeChips();
  paintAnimeResults();
  if (mp.lobby?.lobby.isHost) saveMpSettings();
}

function unpickMpAnime(id) {
  const mp = mpState();
  mp.selected = mp.selected.filter((item) => item.id !== Number(id));
  paintAnimeChips();
  if (mp.lobby?.lobby.isHost) saveMpSettings();
}

async function startLobbyRoom() {
  const mp = mpState();
  if (!mp.lobby) return;
  try {
    const fresh = await api(`/guess/lobby/${mp.lobby.lobby.code}/start`, { method: 'POST' });
    mp.lobby = fresh;
    mp.painted = fresh.lobby.status;
    mp.sig = '';
    if (state.view === 'guess') renderGuess();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function resetLobbyRoom() {
  const mp = mpState();
  if (!mp.lobby) return;
  try {
    const fresh = await api(`/guess/lobby/${mp.lobby.lobby.code}/reset`, { method: 'POST' });
    mp.lobby = fresh;
    mp.painted = fresh.lobby.status;
    mp.sig = '';
    if (state.view === 'guess') renderGuess();
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function answerLobbyQuestion(index) {
  const mp = mpState();
  if (!mp.lobby) return;
  try {
    const fresh = await api(`/guess/lobby/${mp.lobby.lobby.code}/answer`, { method: 'POST', body: { index: Number(index) } });
    mp.lobby = fresh;
    mp.sig = '';
    paintLobbyLive(fresh);
    if (fresh.lobby.status === 'finished') {
      mp.painted = 'finished';
      renderGuess();
      await loadBootstrap().catch(() => {});
    }
  } catch (error) {
    toast(error.message, 'error');
  }
}

function summonBannerCard(item, index) {
  const featured = item.featured?.[0];
  const pity = item.pity || {};
  const cost = item.cost || { single: 1, ten: 10 };
  const kind = item.kind === 'ken' ? 'ken' : 'yen';
  const balance = Number(state.user?.[kind] || 0);
  const softCount = Number(pity.legendaryPity || 0);
  const hardCount = Number(pity.hardPityProgress || 0);
  const softLimit = Number(pity.softPity || 90);
  const hardLimit = Number(pity.hardPity || 90);
  const guaranteePending = Boolean(pity.guaranteePending ?? pity.guaranteedFeatured);
  const softPct = percent(softCount, softLimit);
  const hardPct = guaranteePending ? percent(hardCount, hardLimit) : 0;
  const softReady = !guaranteePending && softCount >= softLimit - 1;
  const hardReady = guaranteePending && hardCount >= hardLimit;
  const bannerName = item.title.split('//')[0].trim() || 'Featured Summon';
  const charName = featured?.name || 'CLASSIFIED';
  const charRarity = featured?.rarity || 'Legendary';
  const nameWords = charName.split(/\s+/);
  const lineOne = nameWords[0] || charName;
  const lineTwo = nameWords.slice(1).join(' ');
  const toGlyphs = (text, offset) => Array.from(text).map((letter, i) => `<span class="glyph" style="--g:${offset + i}">${letter === ' ' ? '&nbsp;' : esc(letter)}</span>`).join('');
  const glyphs = `<span class="name-line">${toGlyphs(lineOne, 0)}</span>${lineTwo ? `<span class="name-line">${toGlyphs(lineTwo, lineOne.length + 1)}</span>` : ''}`;
  const kindLabel = kind === 'ken' ? 'KEN STANDARD' : 'YEN STANDARD';
  const slotClass = Number(item.slot) === 2 ? 'sum-slot-2' : 'sum-slot-1';
  const slotChip = Number(item.slot) === 2 ? 'gold' : 'purple';
  const pool = [['Common', 50], ['Rare', 35], ['Epic', 15], ['Legendary', 0]];
  const remaining = Math.max(0, item.endsAt - serverNow());
  return `
    <article class="summon-banner-full sum-${kind} ${slotClass}" style="--i:${index}">
      <div class="summon-banner-art"><img src="${attr(safeImage(featured?.image || PLACEHOLDER))}" alt="${attr(charName)}"></div>
      <span class="summon-scan" aria-hidden="true"></span>
      <span class="summon-spark s1" aria-hidden="true"></span>
      <span class="summon-spark s2" aria-hidden="true"></span>
      <span class="summon-spark s3" aria-hidden="true"></span>

      <div class="summon-banner-copy">
        <div class="summon-banner-tags">
          <span class="chip ${slotChip}">✦ FEATURED PROTOCOL</span>
          <span class="chip ${slotChip}">${kindLabel}</span>
          <span class="chip green">LIVE</span>
          <span class="chip banner-timer">ENDS IN <strong data-ends="${attr(item.endsAt)}">${clock(remaining)}</strong></span>
        </div>

        <p class="eyebrow">${esc(bannerName)} // RATE-UP PROTOCOL</p>
        <h2 class="summon-name">${glyphs}</h2>
        <div class="banner-featured">
          <span class="chip ${rarityClass(charRarity)}">${esc(charRarity)} // RATE-UP</span>
          <span class="chip">${num(pity.pulls || 0)} TOTAL PULLS</span>
        </div>

        <div class="summon-pity-strip">
          <div class="pity-cell ${softReady ? 'is-ready' : ''} ${guaranteePending ? 'is-dim' : ''}">
            <div class="pity-cell-head"><span>SOFT PITY</span><strong>${softCount}<i> / ${softLimit}</i></strong></div>
            <div class="mini-track"><span style="width:${softPct}%;--d:.4s"></span></div>
            <small>${guaranteePending ? '50/50 SPENT — HARD PITY CHARGING' : softReady ? 'NEXT PULL = THE 50/50' : softCount ? `${softLimit - softCount} PULLS TO THE 50/50` : `FLAT ODDS — 50/50 AT ${softLimit}`}</small>
          </div>
          <div class="pity-cell ${guaranteePending ? 'is-armed' : ''} ${hardReady ? 'is-ready' : ''}">
            <div class="pity-cell-head"><span>HARD PITY</span><strong>${guaranteePending ? hardCount : 0}<i> / ${hardLimit}</i></strong></div>
            <div class="mini-track"><span style="width:${hardPct}%;--d:.55s"></span></div>
            <small>${hardReady ? 'FEATURED GUARANTEED NOW' : guaranteePending ? `${Math.max(0, hardLimit - hardCount)} PULLS TO THE FEATURED GUARANTEE` : 'STANDBY — ARMS ON A LOST 50/50'}</small>
          </div>
        </div>

        <div class="pull-rates summon-pool">
          ${pool.map(([rarity, weight]) => `
            <div class="rate rate-${rarity.toLowerCase()} ${weight ? '' : 'rate-zero'}">
              <strong>${weight}%</strong>
              <span>${rarity.toUpperCase()}</span>
            </div>`).join('')}
        </div>
      </div>

      <div class="summon-banner-actions">
        <button class="btn btn-ghost summon-pull-btn" data-action="summon-banner" data-id="${attr(item.id)}" data-count="1" ${balance < cost.single ? 'disabled' : ''}>
          ${icon('summon')}<span>SUMMON 1<small>${currencyExact(cost.single, kind)}</small></span>
        </button>
        <button class="btn summon-pull-btn summon-pull-ten" data-action="summon-banner" data-id="${attr(item.id)}" data-count="10" ${balance < cost.ten ? 'disabled' : ''}>
          ${icon('spark')}<span>SUMMON 10<small>${currencyExact(cost.ten, kind)}</small></span>
        </button>
      </div>
    </article>`;
}

function renderSummon() {
  const data = state.summon;
  if (!data) return;
  const banners = data.banners || [];
  const log = data.log || [];
  if (!banners.length) {
    $('#main').innerHTML = '<div class="empty"><strong>No featured banners available.</strong>The scheduler will open the next protocol shortly.</div>';
    return;
  }
  const banner = banners.find((item) => item.id === state.summonBannerId) || banners[0];
  const hardLimit = Number(banner.pity?.hardPity || 90);
  const kindButtons = banners.map((item, index) => {
    const active = item.id === banner.id;
    const itemCost = item.cost || { single: 1, ten: 10 };
    const itemCurrency = item.kind === 'ken' ? 'ken' : 'yen';
    const unit = item.featured?.[0]?.name || 'CLASSIFIED';
    const name = item.title.split('//')[0].trim() || 'Featured Summon';
    const slotLabel = item.slot === 2 ? 'SLOT 2' : 'SLOT 1';
    const slotClass = item.slot === 2 ? 'sum-slot-2' : 'sum-slot-1';
    return `<button type="button" class="summon-kind-btn sum-${attr(itemCurrency)} ${slotClass} ${active ? 'active' : ''}" style="--i:${index}" data-action="summon-switch" data-id="${attr(item.id)}" aria-pressed="${active}">
      <span class="summon-kind-icon">${icon('star')}</span>
      <span class="summon-kind-copy"><small>${slotLabel} // ${itemCurrency === 'yen' ? 'YEN STANDARD' : 'KEN STANDARD'} // FEATURING ${esc(unit)}</small><strong>${esc(name)}</strong></span>
      <span class="summon-kind-cost">${currencyExact(itemCost.single, itemCurrency)}<i>/</i>${currencyExact(itemCost.ten, itemCurrency)}</span>
    </button>`;
  }).join('');
  const logRows = log.length ? log.slice(0, 10).map((row) => `<div class="log-row ${row.rarity === 'Legendary' ? 'legendary' : ''}">
    <img class="log-thumb" src="${attr(safeImage(row.image_large))}" alt="" loading="lazy">
    <div class="log-copy"><strong>${esc(row.name_full)}</strong><span class="${rarityClass(row.rarity)}">${esc(row.rarity)} // ${timeAgo(row.created_at)}</span></div>
    ${row.featured ? '<span class="log-featured">FEATURED</span>' : ''}
  </div>`).join('') : '<div class="empty summon-empty">No summon signal yet. Your archive is waiting.</div>';

  $('#main').innerHTML = `
    <div class="stack summon-page">
      <div class="summon-topbar">
        <div class="summon-kind-switch">${kindButtons}</div>
        <button class="btn btn-ghost summon-import-btn" data-action="import-add">${icon('plus')} ANILIST ID</button>
      </div>

      <div class="summon-stage">
        ${summonBannerCard(banner, 0)}
      </div>

      <div class="summon-lower">
        <section class="panel">
          <div class="panel-head"><div><p class="eyebrow">SUMMON ARCHIVE</p><h3>Recent summons</h3></div><span class="chip">${log.length}</span></div>
          <div class="panel-body summon-log summon-log-large">${logRows}</div>
        </section>
        <section class="panel">
          <div class="panel-head"><h3>Signal intel</h3><span class="chip green">LIVE</span></div>
          <div class="panel-body summon-intel">
            <div class="summon-intel-row"><span>${banner.kind === 'ken' ? 'KEN' : 'YEN'} pool</span><strong>50% COMMON / 35% RARE / 15% EPIC</strong></div>
            <div class="summon-intel-row"><span>Soft pity</span><strong>50/50 AT ${Number(banner.pity?.softPity || 90)} // FEATURED VS EPIC</strong></div>
            <div class="summon-intel-row"><span>Hard guarantee</span><strong>FEATURED GUARANTEED AT ${hardLimit}</strong></div>
            <div class="summon-wallet">
              <div><span>${banner.kind === 'ken' ? 'KEN' : 'YEN'}</span><strong class="gold">${currencyExact(state.user?.[banner.kind === 'ken' ? 'ken' : 'yen'], banner.kind === 'ken' ? 'ken' : 'yen')}</strong></div>
              <div><span>YEN</span><strong>${currencyExact(state.user?.yen, 'yen')}</strong></div>
            </div>
          </div>
        </section>
      </div>
    </div>`;
  hydrateIcons($('#main'));
}

function renderStandard() {
  const data = state.summon;
  if (!data) return;
  const tiers = data.tiers || [];
  const accents = { cadet: 'cyan', specops: 'purple', shadow: 'red', sovereign: 'gold' };
  const tierIcons = { cadet: 'ticket', specops: 'shield', shadow: 'lock', sovereign: 'summon' };
  $('#main').innerHTML = `
    <div class="stack standard-pulls">
      <div class="row-between wrap">
        <div>
          <p class="eyebrow">STANDARD ARRAY // PERMANENT POOL</p>
          <h2 style="font-size:26px;letter-spacing:-.05em">Standard pulls</h2>
          <p class="muted" style="max-width:640px;margin-top:8px">Direct tier access to the permanent archive. No featured rotation and no banner pity; each array uses its listed currency.</p>
        </div>
        <span class="chip">${tiers.length} ACTIVE ARRAYS</span>
      </div>
      <div class="pull-stack">
        ${tiers.length ? tiers.map((tier, index) => {
          const cooling = tier.cooldownRemaining > 0;
          const canAfford = Number(state.user?.[tier.currency] || 0) >= tier.cost;
          const accent = accents[tier.id] || 'cyan';
          const code = tier.code || `T${index + 1}`;
          const weights = tier.weights || {};
          const endsAt = serverNow() + Number(tier.cooldownRemaining || 0);
          const rates = ['Common', 'Rare', 'Epic', 'Legendary'].map((rarity) => ({
            rarity,
            weight: Number(weights[rarity] || 0)
          }));
          return `
          <article class="pull-banner pull-${accent} ${cooling ? 'is-cooling' : ''}" style="--i:${index}">
            <span class="pull-edge"></span>
            <span class="pull-glow" aria-hidden="true"></span>
            <div class="pull-watermark" aria-hidden="true">${esc(code)}</div>
            <div class="pull-head">
              <span class="chip ${accent}">${esc(code)} ARRAY</span>
              ${cooling
                ? `<span class="chip red">RECHARGING <strong data-ends="${attr(endsAt)}">${clock(tier.cooldownRemaining)}</strong></span>`
                : '<span class="chip green">READY</span>'}
            </div>
            <div class="pull-body">
              <div class="pull-copy">
                <p class="eyebrow">${esc(code)} // PERMANENT ARCHIVE</p>
                <h3>${esc(tier.name)}</h3>
                <p class="pull-desc rainbow-text">${currencyExact(tier.cost, tier.currency)} PER PULL // COOLDOWN ${clock(tier.cooldown)}</p>
              </div>
              <button class="btn pull-cta" data-action="summon-tier" data-id="${attr(tier.id)}" ${cooling || !canAfford ? 'disabled' : ''}>
                ${icon(tierIcons[tier.id] || 'summon')}<span>${cooling ? 'COOLDOWN' : canAfford ? 'PULL NOW' : 'INSUFFICIENT'}</span>
              </button>
            </div>
            <div class="pull-rates">
              ${rates.map((row) => `
                <div class="rate rate-${row.rarity.toLowerCase()} ${row.weight ? '' : 'rate-zero'}">
                  <strong>${row.weight}%</strong>
                  <span>${row.rarity.toUpperCase()}</span>
                </div>`).join('')}
            </div>
          </article>`;
        }).join('') : '<div class="empty">No standard arrays are currently available.</div>'}
      </div>
    </div>`;
  hydrateIcons($('#main'));
}

async function loadSearch() {
  const query = new URLSearchParams({
    q: state.search.q,
    page: String(state.search.page),
    limit: '24'
  });
  if (state.search.rarity) query.set('rarity', state.search.rarity);
  const result = await api(`/characters/search?${query.toString()}`);
  state.search.result = result;
  renderSearch();
}

function renderSearch() {
  const result = state.search.result;
  if (!result) return;
  const rarities = [['', 'ALL'], ['Common', 'COMMON'], ['Rare', 'RARE'], ['Epic', 'EPIC'], ['Legendary', 'LEGENDARY']];
  $('#main').innerHTML = `
    <div class="search-layout">
      <div class="index-hero">
        <div class="index-hero-copy"><p class="eyebrow">${num(result.total)} Characters</p></div>
        <div class="index-stats"><span class="chip"><b>${num(result.total)}</b> MATCHES</span><span class="chip gold">LIVE ARCHIVE</span></div>
        <button class="btn btn-ghost" data-action="import-open">${icon('plus')} IMPORT FROM ANILIST</button>
        <span class="index-hero-glow" aria-hidden="true"></span>
      </div>
      <form class="search-bar" id="search-form">
        ${icon('search')}
        <input id="search-input" name="q" value="${attr(state.search.q)}" placeholder="Search by character, anime, or alias…" autocomplete="off">
        ${state.search.q ? `<button type="button" class="search-clear" data-action="search-clear" aria-label="Clear search">${icon('x')}</button>` : ''}
        <button class="btn btn-primary btn-sm" type="submit">SEARCH</button>
      </form>
      <div class="filter-chips">${rarities.map(([value, label]) => `<button class="filter-chip ${state.search.rarity === value ? 'active' : ''}" data-action="search-rarity" data-rarity="${attr(value)}">${label}</button>`).join('')}
        <button class="wish-mini" data-action="wishlist-open">${icon('heart')} WISHLIST${state.bootstrap?.wishlistCount ? ` · ${num(state.bootstrap.wishlistCount)}` : ''}</button>
      </div>

      <section><div class="section-head"><div><p class="eyebrow">${state.search.q ? `RESULTS FOR “${esc(state.search.q)}”` : 'TOP RATED CHARACTERS'}</p><h2>${state.search.q ? 'Search results' : 'Global index'}</h2></div><span class="chip">${num(result.total)} MATCHES</span></div>
        ${result.characters.length ? `<div class="card-grid">${result.characters.map((character, index) => charCard(character, { owned: character.owned, index })).join('')}</div>` : `<div class="empty index-empty"><strong>No character signature found.</strong>Try another name, or import the anime from AniList.<div style="margin-top:14px"><button class="btn btn-gold btn-sm" data-action="import-open">${icon('plus')} IMPORT FROM ANILIST</button></div></div>`}
        ${result.pages > 1 ? `<div class="pager"><button class="btn btn-sm btn-ghost" data-action="search-page" data-page="${result.page - 1}" ${result.page <= 1 ? 'disabled' : ''}>${icon('chevron-left')}</button><span>PAGE ${result.page} / ${result.pages}</span><button class="btn btn-sm btn-ghost" data-action="search-page" data-page="${result.page + 1}" ${result.page >= result.pages ? 'disabled' : ''}>${icon('chevron-right')}</button></div>` : ''}
      </section>
    </div>`;
  hydrateIcons($('#main'));
}

function filteredRosterRows() {
  const all = state.roster.data?.roster || [];
  const filter = state.roster.filter || 'all';
  if (filter !== 'all') return all.filter((row) => row.rarity === filter);
  return all.slice();
}

function galleryCard(row, options = {}) {
  const selecting = Boolean(options.selecting);
  const selected = Boolean(options.selected);
  const index = Number(options.index) || 0;
  const character = row.character || {};
  const dataId = selecting ? row.id : (character.id ?? row.id);
  const action = selecting ? 'roster-select' : 'gallery-open';
  return `<div class="char-card gallery-card${selecting ? ' picking' : ''}${selected ? ' picked' : ''}" role="button" tabindex="0" data-action="${action}" data-id="${attr(dataId)}" aria-label="${attr(character.name || 'Character')}" style="--i:${index}">
    <div class="char-art">
      <img src="${attr(safeImage(character.image))}" alt="${attr(character.name || 'Character')}" loading="lazy">
      <div class="char-top"><span class="rarity-tag ${rarityClass(row.rarity)}">${esc(row.rarity)}</span><span class="level-tag">LV.${esc(row.level)}</span></div>
      ${selecting ? `<span class="pick-mark${selected ? ' on' : ''}" aria-hidden="true">${selected ? icon('check') : ''}</span>` : ''}
      <div class="char-bottom">
        <strong>${esc(character.name || 'Unknown')}</strong>
        <span>${esc(character.animeTitle || 'Unregistered archive')}</span>
        <div class="char-meta"><span>${icon('bolt')} ${num(row.power)} CP</span><span>${icon('star')} ${compact(character.favourites || 0)}</span></div>
      </div>
    </div>
  </div>`;
}

function renderRoster() {
  const data = state.roster.data;
  if (!data) return;
  const summary = data.summary;
  const all = data.roster || [];
  const rows = filteredRosterRows();
  const validIds = new Set(all.map((row) => Number(row.id)));
  for (const selectedId of [...state.roster.selected]) {
    if (!validIds.has(selectedId)) state.roster.selected.delete(selectedId);
  }
  const selecting = state.roster.selecting;
  const selectedRows = all.filter((row) => state.roster.selected.has(Number(row.id)));
  const selectedValue = selectedRows.reduce((sum, row) => sum + Number(row.sellValue || 0), 0);
  const allVisibleSelected = rows.length > 0 && rows.every((row) => state.roster.selected.has(Number(row.id)));
  const slotCost = 100000 + Math.floor(((state.user?.rosterSlots || 30) - 30) / 5) * 50000;
  const totalValue = all.reduce((sum, row) => sum + Number(row.sellValue || 0), 0);
  const filters = [['all', `ALL (${all.length})`], ['Legendary', 'LEGENDARY'], ['Epic', 'EPIC'], ['Rare', 'RARE'], ['Common', 'COMMON']];
  $('#main').innerHTML = `
    <div class="stack">
      <div class="roster-head page-head"><div><p class="eyebrow">TACTICAL BARRACKS</p><h2>My Characters</h2><p>${summary.count} recruited — full archive portraits, no upkeep noise. Tag a squad and retire what you don't need.</p></div><div class="roster-actions">${selecting ? `<button class="btn btn-ghost" data-action="roster-select-toggle">${icon('x')} CANCEL SELECT</button>` : `<button class="btn btn-ghost" data-action="roster-select-toggle" ${all.length ? '' : 'disabled'}>${icon('check')} SELECT</button><button class="btn btn-ghost" data-action="buy-slots">${icon('plus')} EXPAND +5 (${currencyExact(slotCost, 'yen')})</button><button class="btn btn-gold" data-action="collections-manage">${icon('layers')} MANAGE COLLECTIONS</button><button class="btn btn-primary" data-action="collections-open">${icon('grid')} SHOW COLLECTIONS</button>`}</div></div>
      <div class="mc-toolbar" style="--i:1">
        <div class="filter-chips">${filters.map(([value, label]) => `<button class="filter-chip ${state.roster.filter === value ? 'active' : ''}" data-action="roster-filter" data-filter="${attr(value)}">${label}</button>`).join('')}</div>
        <div class="mc-capacity">
          <div class="mc-capacity-copy"><span>CAPACITY</span><strong>${summary.count} / ${summary.slots}</strong></div>
          <div class="progress"><span style="width:${percent(summary.count, summary.slots)}%"></span></div>
        </div>
        <div class="mc-total">
          <span class="mc-total-label">TOTAL VALUE</span>
          <strong class="mc-total-num">${currencyExact(totalValue, 'yen')}</strong>
        </div>
      </div>
      ${selecting ? `<div class="roster-select-bar">
        <div><strong>${selectedRows.length} SELECTED</strong><span>${selectedRows.length ? `${currencyExact(selectedValue, 'yen')} TOTAL RETIRE VALUE` : 'TAP CHARACTER CARDS TO SELECT'}</span></div>
        <div class="roster-select-actions"><button class="btn btn-ghost btn-sm" data-action="roster-select-all">${allVisibleSelected ? 'UNSELECT VISIBLE' : 'SELECT VISIBLE'}</button><button class="btn btn-danger btn-sm" data-action="roster-sell-selected" ${selectedRows.length ? '' : 'disabled'}>SELL SELECTED</button></div>
      </div>` : ''}
      ${rows.length ? `<div class="card-grid roster-grid">${rows.map((row, index) => galleryCard(row, { selecting, selected: state.roster.selected.has(Number(row.id)), index })).join('')}</div>` : `<div class="empty-state">${icon('users')}<h3>No characters in this tag.</h3><p>${all.length ? 'Switch tags to see the rest of your roster.' : 'Visit the summon chamber to recruit your first character.'}</p><button class="btn btn-primary" data-view="summon" data-nav="summon">OPEN SUMMON</button></div>`}
    </div>`;
  hydrateIcons($('#main'));
}

function trustBar(trust) {
  const pct = Math.max(0, Math.min(100, Math.round(trust)));
  const cls = pct < 25 ? 'red' : pct < 55 ? 'gold' : '';
  return `<div class="trust-row"><span>TRUST</span><b class="${cls}">${pct}%</b></div>
    <div class="progress trust ${cls}"><span style="width:${Math.max(2, pct)}%"></span></div>`;
}

function trustEta(row) {
  const drift = Number(row.trustDrift || 0);
  if (drift >= 0) return '<span class="chip green">TRUST STABLE</span>';
  const hours = (Number(row.trust) || 0) / -drift;
  if (hours <= 0) return '<span class="chip red">RUNAWAY IMMINENT</span>';
  const label = hours >= 48 ? `${Math.round(hours / 24)}d` : `${Math.max(1, Math.round(hours))}h`;
  return `<span class="chip ${hours < 12 ? 'red' : 'gold'}">RUNAWAY ~${label}</span>`;
}

function filteredNeedsRows() {
  const all = state.roster.data?.roster || [];
  const f = state.needs.filter || 'all';
  let rows = all;
  if (f === 'hungry') rows = rows.filter((row) => row.hunger < 55);
  else if (f === 'fatigued') rows = rows.filter((row) => row.energy < 55);
  if (state.needs.rarity) rows = rows.filter((row) => row.rarity === state.needs.rarity);
  const q = state.needs.q.trim().toLowerCase();
  if (q) rows = rows.filter((row) => String(row.character?.name || '').toLowerCase().includes(q));
  return rows.sort((a, b) => Math.min(a.hunger, a.energy) - Math.min(b.hunger, b.energy));
}

function needCard(row, index) {
  const character = row.character || {};
  const hungry = row.hunger < 55;
  const tired = row.energy < 55;
  const resting = Boolean(row.resting);
  const hClass = row.hunger < 20 ? 'red' : row.hunger < 55 ? 'gold' : '';
  const eClass = row.energy < 20 ? 'red' : row.energy < 55 ? 'gold' : '';
  return `<article class="need-card${resting ? ' resting' : ''}" style="--i:${index}">
    ${resting ? `<span class="rest-badge">${icon('clock')} RESTING</span>` : ''}
    <div class="need-left">
      <div class="need-art" data-action="gallery-open" data-id="${attr(character.id)}" role="button" tabindex="0">
        <img src="${attr(safeImage(character.image))}" alt="${attr(character.name || 'Character')}" loading="lazy">
        <span class="rarity-tag ${rarityClass(row.rarity)}">${esc(row.rarity)}</span>
        <span class="level-tag">LV.${esc(row.level)}</span>
      </div>
      <div class="need-eta">${trustEta(row)}</div>
      ${resting ? `<div class="rest-timer"><data data-ends="${attr(row.restEndsAt)}">${clock(row.restEndsAt - serverNow())}</data> LEFT</div>` : ''}
    </div>
    <div class="need-body">
      <div class="need-name"><strong>${esc(character.name || 'Unknown')}</strong><span>${esc(character.animeTitle || 'Unregistered archive')}</span></div>
      ${hungry || tired ? `<div class="need-flags">${hungry ? '<span class="chip red">HUNGRY</span>' : ''}${tired ? '<span class="chip gold">FATIGUED</span>' : ''}</div>` : ''}
      <div class="stat-line"><span>HUNGER</span><b class="${hClass}">${Math.round(row.hunger)}%</b></div>
      <div class="progress ${hClass}"><span style="width:${Math.max(2, row.hunger)}%"></span></div>
      <div class="stat-line"><span>ENERGY</span><b class="${eClass}">${Math.round(row.energy)}%</b></div>
      <div class="progress ${eClass}"><span style="width:${Math.max(2, row.energy)}%"></span></div>
      ${trustBar(row.trust)}
      <div class="need-actions">
        <button class="btn btn-sm btn-gold" data-action="roster-feed" data-id="${attr(row.id)}" ${row.hunger >= 99.5 ? 'disabled' : ''}>${row.hunger >= 99.5 ? 'FULL' : `FEED ${currencyExact(row.feedCost, 'yen')}`}</button>
        <button class="btn btn-sm btn-ghost" data-action="roster-rest" data-id="${attr(row.id)}" ${resting ? 'disabled' : ''}>${resting ? 'RESTING' : 'REST'}</button>
        <button class="btn btn-sm btn-ghost" data-action="roster-levelup" data-id="${attr(row.id)}" ${row.level >= 100 ? 'disabled' : ''}>LV+ ${currencyExact(1500 * row.level, 'yen')}</button>
        <button class="btn btn-sm btn-ghost" data-action="gallery-open" data-id="${attr(character.id)}">VIEW</button>
      </div>
    </div>
  </article>`;
}

function wishlistStrip(items) {
  if (!items.length) return '';
  return `<div class="wishlist-strip">${items.map((item, index) => `
    <article class="wish-card" style="--i:${index}" data-name="${attr(item.name)}">
      <img src="${attr(safeImage(item.image))}" alt="${attr(item.name)}" loading="lazy">
      <div class="wish-copy">
        <strong>${esc(item.name)}</strong>
        <small>${esc(item.animeTitle || 'Unregistered archive')}</small>
        <div class="row-between">
          <span class="rarity-tag ${rarityClass(item.rarity)}">${esc(item.rarity)}</span>
          <span class="chip">${compact(item.favourites || 0)} FAVS</span>
        </div>
        <div class="row-between" style="margin-top:9px">
          <button class="btn btn-ghost btn-sm" data-action="wishlist-remove" data-id="${attr(item.id)}">${icon('x')} REMOVE</button>
          <button class="btn btn-ghost btn-sm" data-action="character" data-id="${attr(item.id)}">VIEW</button>
        </div>
      </div>
    </article>`).join('')}</div>`;
}

function renderWishlist() {
  const data = state.wishlist?.data;
  if (!data) return;
  const items = data.items || [];
  $('#main').innerHTML = `
    <div class="wishpage-head">
      <button class="btn btn-ghost wishpage-back" data-action="wishlist-back">${icon('chevron-left')} INDEX</button>
      <div class="wishpage-title"><p class="eyebrow">SAVED TARGETS</p><h2>Wishlist</h2></div>
      <span class="chip wishpage-count">${items.length} TARGET${items.length === 1 ? '' : 'S'}</span>
    </div>
    ${items.length ? `
      <form class="search-bar" id="wishlist-form" style="margin-top:16px">
        ${icon('search')}
        <input id="wishlist-search" name="q" placeholder="Search your wishlist…" autocomplete="off">
      </form>
      <section style="margin-top:16px" id="wishlist-grid">${wishlistStrip(items)}</section>
      <p class="empty hidden" id="wishlist-empty"><strong>No match.</strong>Nothing on your wishlist matches that name.</p>
    ` : `<div class="empty"><strong>Nothing saved yet.</strong>Tap the heart on any character card to pin it here.
          <div style="margin-top:14px"><button class="btn btn-primary btn-sm" data-action="wishlist-back">BROWSE THE INDEX</button></div></div>`}
  `;
  hydrateIcons($('#main'));
  const input = $('#wishlist-search');
  if (input) {
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      let visible = 0;
      for (const card of $$('#wishlist-grid .wish-card')) {
        const match = !q || String(card.dataset.name || '').toLowerCase().includes(q);
        card.classList.toggle('hidden', !match);
        if (match) visible += 1;
      }
      $('#wishlist-empty')?.classList.toggle('hidden', visible > 0);
    });
  }
}

function renderNeeds() {
  const data = state.roster.data;
  if (!data) return;
  const all = data.roster || [];
  const rows = filteredNeedsRows();
  const hungry = all.filter((row) => row.hunger < 55).length;
  const fatigued = all.filter((row) => row.energy < 55).length;
  const resting = all.filter((row) => row.resting).length;
  const atRisk = all.filter((row) => Number(row.trust) < 40).length;
  const filters = [['all', 'ALL'], ['hungry', `HUNGRY (${hungry})`], ['fatigued', `FATIGUED (${fatigued})`]];
  const rarities = [['Legendary', 'LEGENDARY'], ['Epic', 'EPIC'], ['Rare', 'RARE'], ['Common', 'COMMON']];
  $('#main').innerHTML = `
    <div class="stack">
      <div class="roster-head page-head">
        <div><p class="eyebrow ${atRisk ? 'red' : ''}">MAINTENANCE BAY</p><h2>Character Needs</h2><p>Feed them, rest them, keep their trust alive — trust at zero means they run away for good.</p></div>
        <div class="roster-actions">
          <button class="btn btn-gold" data-action="feed-all">${icon('chest')} AUTO-FEED ALL</button>
        </div>
      </div>
      <form class="needs-search needs-search-top" id="needs-search-form">
        <span data-icon="search"></span>
        <input id="needs-search-input" type="search" placeholder="Search your roster…" value="${attr(state.needs.q)}" autocomplete="off">
        ${state.needs.q ? `<button type="button" class="search-x" data-action="needs-search-clear" aria-label="Clear search">${icon('x')}</button>` : ''}
        <button class="btn btn-xs btn-ghost" type="submit">SEARCH</button>
      </form>
      <div class="needs-ticker">
        <div class="needs-tile ${hungry ? 'warn' : ''}"><strong>${hungry}</strong><span>HUNGRY</span></div>
        <div class="needs-tile ${fatigued ? 'warn' : ''}"><strong>${fatigued}</strong><span>FATIGUED</span></div>
        <div class="needs-tile"><strong>${resting}</strong><span>RESTING</span></div>
        <div class="needs-tile ${atRisk ? 'danger' : ''}"><strong>${atRisk}</strong><span>TRUST AT RISK</span></div>
      </div>
      <div class="needs-tools">
        <div class="filter-chips">${filters.map(([value, label]) => `<button class="filter-chip ${state.needs.filter === value ? 'active' : ''}" data-action="needs-filter" data-filter="${attr(value)}">${label}</button>`).join('')}</div>
      </div>
      <div class="filter-chips">${rarities.map(([value, label]) => `<button class="filter-chip ${state.needs.rarity === value ? 'active' : ''}" data-action="needs-rarity" data-rarity="${attr(value)}">${label}</button>`).join('')}</div>
      ${rows.length ? `<div class="needs-grid">${rows.map((row, index) => needCard(row, index)).join('')}</div>` : `<div class="empty-state">${icon('alert')}<h3>Nothing matches.</h3><p>${all.length ? 'Switch filters — everyone else is cared for.' : 'Your roster is empty.'}</p></div>`}
    </div>`;
  hydrateIcons($('#main'));
}

function openFeedAllConfirm() {
  const rows = (state.roster.data?.roster || []).filter((row) => row.hunger < 99.5);
  if (!rows.length) return toast('Everyone is already fed.');
  const cost = rows.reduce((sum, row) => sum + Number(row.feedCost || 0), 0);
  const balance = Number(state.user?.yen || 0);
  const after = balance - cost;
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body feed-confirm">
      <p class="eyebrow">AUTO-FEED COST</p>
      <div class="feed-money">${currencyExact(cost, 'yen')}</div>
      <p class="feed-money-label">TOTAL COST&nbsp; |&nbsp; ${rows.length} CHARACTERS</p>
      <div class="kv-grid"><div class="kv"><span>YOUR BALANCE</span><strong>${currencyExact(balance, 'yen')}</strong></div><div class="kv"><span>AFTER FEEDING</span><strong class="${after < 0 ? 'red' : ''}">${currencyExact(after, 'yen')}</strong></div></div>
      ${after < 0 ? `<p class="red mono">NOT ENOUGH YEN — feed fewer characters first.</p>` : ''}
      <div class="modal-actions">
        <button class="btn btn-ghost" data-action="close-modal">${icon('x')} CANCEL</button>
        <button class="btn btn-gold" data-action="feed-all-confirm" ${after < 0 ? 'disabled' : ''}>${icon('chest')} FEED ALL NOW</button>
      </div>
    </div>`);
}

const COLL_PALETTE = ['#4cd7f6', '#c084fc', '#ffb95f', '#ff6b8a', '#5ee6a8', '#f472b6', '#60a5fa', '#facc15'];

function syncCollName() {
  const edit = state.collections.edit;
  if (!edit) return;
  const input = $('#coll-edit-name');
  if (input) edit.name = input.value;
}

// Update picker tile states + counter WITHOUT re-rendering the modal.
function syncCollPicker() {
  const edit = state.collections.edit;
  if (!edit) return;
  document.querySelectorAll('#modal-root .coll-pick').forEach((tile) => {
    tile.classList.toggle('picking-on', edit.selected.has(Number(tile.dataset.charId)));
  });
  const count = $('#coll-sel-count');
  if (count) count.textContent = String(edit.selected.size);
}

async function reloadCollections() {
  const data = await api('/collections');
  state.collections.list = data.collections || [];
  return state.collections.list;
}

function collectionMembers(collection) {
  const ids = new Set((collection.characterIds || []).map(Number));
  return (state.roster.data?.roster || []).filter((row) => ids.has(Number(row.character?.id)));
}

function renderCollections() {
  const list = state.collections.list || [];
  const open = state.collections.openId
    ? list.find((item) => Number(item.id) === Number(state.collections.openId))
    : null;
  if (open) {
    const members = collectionMembers(open);
    $('#main').innerHTML = `
      <div class="stack">
        <div class="coll-detail-head page-head">
          <button class="btn btn-ghost" data-action="collection-back">${icon('chevron-left')} BACK</button>
          <div class="coll-title-row">
            <div><p class="eyebrow">CURATED SET // ${members.length} CHARACTERS</p><h2 class="coll-big-name">${esc(open.name)}</h2></div>
          </div>
          <div class="roster-actions">
            <button class="btn btn-ghost btn-sm" data-action="coll-box-color" data-id="${attr(open.id)}">${icon('spark')} COLOR</button>
            <button class="btn btn-gold btn-sm" data-action="coll-edit" data-id="${attr(open.id)}">${icon('layers')} EDIT MEMBERS</button>
          </div>
        </div>
        ${members.length ? `<div class="card-grid roster-grid">${members.map((row, index) => galleryCard(row, { index })).join('')}</div>` : `<div class="empty-state">${icon('grid')}<h3>This collection is empty.</h3><p>Open EDIT MEMBERS and tap the rarity tags to bulk-add characters.</p><button class="btn btn-primary" data-action="coll-edit" data-id="${attr(open.id)}">EDIT MEMBERS</button></div>`}
      </div>`;
    hydrateIcons($('#main'));
    return;
  }
  $('#main').innerHTML = `
    <div class="stack">
      <div class="page-head coll-list-head">
        <div><button class="btn btn-ghost wishpage-back" data-action="collections-back">${icon('chevron-left')} MY CHARACTERS</button><p class="eyebrow">CURATED VAULT</p><h2>Collections</h2><p>Hand-picked squads — rename them, recolor them, show them off.</p></div>
        <div class="roster-actions"><button class="btn btn-primary btn-sm" data-action="collections-manage">${icon('plus')} NEW COLLECTION</button></div>
      </div>
      ${list.length ? `<div class="coll-grid">${list.map((collection, index) => {
        const members = collectionMembers(collection);
        return `<article class="coll-box${members.length ? '' : ' empty'}" style="--c:${attr(collection.color)};--i:${index}" data-action="collection-open" data-id="${attr(collection.id)}" role="button" tabindex="0">
          <div class="coll-box-glow" aria-hidden="true"></div>
          <div class="coll-box-top"><span class="coll-box-count">${members.length} CHARACTER${members.length === 1 ? '' : 'S'}</span></div>
          <h3 class="coll-box-name">${esc(collection.name)}</h3>
          <div class="coll-box-actions">
            <button class="btn btn-xs btn-ghost" data-action="coll-box-color" data-id="${attr(collection.id)}">${icon('spark')} COLOR</button>
            <button class="btn btn-xs btn-ghost" data-action="coll-edit" data-id="${attr(collection.id)}">${icon('layers')} EDIT</button>
          </div>
        </article>`;
      }).join('')}</div>` : `<div class="empty-state">${icon('grid')}<h3>No collections yet.</h3><p>Create your first squad — name it, pick a color, tap rarity tags to fill it.</p><button class="btn btn-primary" data-action="collections-manage">${icon('plus')} CREATE COLLECTION</button></div>`}
    </div>`;
  hydrateIcons($('#main'));
}

function openCollColorPicker(id) {
  const collection = (state.collections.list || []).find((item) => Number(item.id) === Number(id));
  if (!collection) return;
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead('RECOLOR SET', collection.name)}
      <div class="coll-swatches">${COLL_PALETTE.map((color) => `<button class="coll-swatch${collection.color === color ? ' active' : ''}" style="--c:${color}" data-action="coll-apply-color" data-id="${attr(collection.id)}" data-color="${attr(color)}" aria-label="Color ${color}"></button>`).join('')}</div>
    </div>`);
  hydrateIcons($('#modal-root'));
}

function openManageCollections() {
  const edit = state.collections.edit;
  const list = state.collections.list || [];
  const uniqueChars = [];
  const seen = new Set();
  for (const row of (state.roster.data?.roster || [])) {
    const charId = Number(row.character?.id);
    if (!charId || seen.has(charId)) continue;
    seen.add(charId);
    uniqueChars.push(row);
  }
  uniqueChars.sort((a, b) => (b.rarity === a.rarity ? b.level - a.level : ['Legendary', 'Epic', 'Rare', 'Common'].indexOf(a.rarity) - ['Legendary', 'Epic', 'Rare', 'Common'].indexOf(b.rarity)));

  const editor = edit ? `
    <div class="coll-editor">
      <div class="coll-edit-row">
        <input class="input" id="coll-edit-name" type="text" maxlength="40" placeholder="Collection name" value="${attr(edit.name)}">
      </div>
      <div class="coll-swatches">${COLL_PALETTE.map((color) => `<button class="coll-swatch${edit.color === color ? ' active' : ''}" style="--c:${color}" data-action="coll-pick-color" data-color="${attr(color)}" aria-label="Color ${color}"></button>`).join('')}</div>
      <p class="eyebrow">QUICK SELECT BY TAG</p>
      <div class="filter-chips">
        <button class="filter-chip" data-action="coll-tag-select" data-rarity="Legendary">ALL LEGENDARY</button>
        <button class="filter-chip" data-action="coll-tag-select" data-rarity="Epic">ALL EPIC</button>
        <button class="filter-chip" data-action="coll-tag-select" data-rarity="Rare">ALL RARE</button>
        <button class="filter-chip" data-action="coll-tag-select" data-rarity="Common">ALL COMMON</button>
        <button class="filter-chip" data-action="coll-tag-select" data-rarity="ALL">EVERYTHING</button>
        <button class="filter-chip" data-action="coll-clear-sel">CLEAR</button>
      </div>
      <div class="coll-tools">
        <div class="coll-pick-search"><span data-icon="search"></span><input id="coll-pick-search" type="search" placeholder="Search characters…" autocomplete="off"></div>
        <div class="coll-sel-count"><span>SELECTED</span><strong id="coll-sel-count">${edit.selected.size}</strong></div>
      </div>
      <div class="coll-pick-grid" id="coll-pick-grid">${uniqueChars.map((row) => {
        const charId = Number(row.character?.id);
        const on = edit.selected.has(charId);
        const name = row.character?.name || '';
        return `<button class="coll-pick${on ? ' picking-on' : ''}" data-action="coll-toggle-char" data-id="${attr(charId)}" data-char-id="${attr(charId)}" data-name="${attr(name.toLowerCase())}" type="button">
          <span class="coll-pick-img">
            <img src="${attr(safeImage(row.character?.image))}" alt="${attr(name)}" loading="lazy">
            <span class="rarity-tag ${rarityClass(row.rarity)}">${esc(row.rarity)}</span>
            <span class="coll-pick-check">${icon('check')}</span>
          </span>
          <span class="coll-pick-name">${esc(name)}</span>
        </button>`;
      }).join('')}</div>
      <p class="muted coll-pick-empty" id="coll-pick-empty" style="display:none">No character matches that search.</p>
      <div class="modal-actions">
        <button class="btn btn-ghost" data-action="coll-cancel">${icon('x')} CANCEL</button>
        <button class="btn btn-gold" data-action="coll-save">${icon('check')} SAVE COLLECTION</button>
      </div>
    </div>` : `
    <div class="coll-editor">
      <p class="eyebrow">NEW COLLECTION</p>
      <div class="coll-edit-row">
        <input class="input" id="coll-edit-name" type="text" maxlength="40" placeholder="e.g. Fire Squad" value="${attr(state.collections.draftName || '')}">
      </div>
      <div class="coll-swatches">${COLL_PALETTE.map((color) => `<button class="coll-swatch${state.collections.draftColor === color ? ' active' : ''}" style="--c:${color}" data-action="coll-pick-color" data-color="${attr(color)}" aria-label="Color ${color}"></button>`).join('')}</div>
      <div class="modal-actions"><button class="btn btn-primary btn-block" data-action="coll-create">${icon('plus')} CREATE &amp; PICK CHARACTERS</button></div>
    </div>
    <p class="eyebrow" style="margin-top:18px">YOUR COLLECTIONS // ${list.length}</p>
    <div class="coll-manage-list">${list.length ? list.map((collection) => {
      const members = collectionMembers(collection);
      return `<div class="coll-manage-row" style="--c:${attr(collection.color)}">
        <span class="coll-dot"></span>
        <div class="coll-manage-copy"><strong>${esc(collection.name)}</strong><span>${members.length} CHARACTERS</span></div>
        <button class="btn btn-xs btn-gold" data-action="coll-edit" data-id="${attr(collection.id)}">EDIT</button>
        <button class="btn btn-xs btn-danger" data-action="coll-delete" data-id="${attr(collection.id)}">DELETE</button>
      </div>`;
    }).join('') : '<p class="muted">Nothing yet — name one above.</p>'}</div>`;

  const content = `
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead('MANAGE COLLECTIONS', edit ? 'Edit set' : 'Create & organize')}
      ${editor}
    </div>`;
  setModalContent(content, { wide: true });
}

async function createCollection() {
  const name = $('#coll-edit-name')?.value.trim();
  if (!name) return toast('Give the collection a name first.', 'error');
  const data = await api('/collections', { method: 'POST', body: { name, color: state.collections.draftColor } });
  state.collections.draftName = '';
  await reloadCollections();
  state.collections.edit = { id: data.collection.id, name: data.collection.name, color: data.collection.color, selected: new Set() };
  openManageCollections();
  toast(`"${data.collection.name}" created — now pick its characters.`, 'success');
}

function startCollectionEdit(id) {
  const collection = (state.collections.list || []).find((item) => Number(item.id) === Number(id));
  if (!collection) return toast('Collection not found.', 'error');
  state.collections.edit = {
    id: collection.id,
    name: collection.name,
    color: collection.color,
    selected: new Set((collection.characterIds || []).map(Number))
  };
  openManageCollections();
}

async function deleteCollection(id) {
  const collection = (state.collections.list || []).find((item) => Number(item.id) === Number(id));
  if (!collection) return;
  const confirmed = await confirmDialog('Characters stay in your roster — only the collection is removed.', {
    eyebrow: 'DELETE COLLECTION',
    title: `Delete "${collection.name}"?`,
    detail: `${(collection.characterIds || []).length} CHARACTER(S) KEPT SAFE`,
    confirmLabel: 'DELETE',
    danger: true
  });
  if (!confirmed) return;
  await api(`/collections/${id}`, { method: 'DELETE' });
  await reloadCollections();
  if (Number(state.collections.openId) === Number(id)) state.collections.openId = null;
  if (state.view === 'collections') renderCollections();
  if ($('.modal')) openManageCollections();
  toast('Collection deleted.');
}

async function saveCollectionEdit() {
  const edit = state.collections.edit;
  if (!edit) return;
  const name = $('#coll-edit-name')?.value.trim();
  if (!name) return toast('Collection needs a name.', 'error');
  edit.name = name;
  const result = await api(`/collections/${edit.id}`, { method: 'PUT', body: { name: edit.name, color: edit.color, characterIds: [...edit.selected] } });
  await reloadCollections();
  state.collections.edit = null;
  if ($('.modal')) closeModal();
  if (state.view === 'collections') renderCollections();
  toast(`Saved "${result.collection.name}" — ${result.collection.characterIds.length} characters.`, 'success');
}

function selectRarityForCollection(rarity) {
  const edit = state.collections.edit;
  if (!edit) return;
  for (const row of (state.roster.data?.roster || [])) {
    const charId = Number(row.character?.id);
    if (!charId) continue;
    if (rarity === 'ALL' || row.rarity === rarity) edit.selected.add(charId);
  }
  syncCollPicker();
}

const MARKET_TABS = [
  { key: 'browse', label: 'Browse', icon: 'search' },
  { key: 'sell', label: 'Sell', icon: 'plus' },
  { key: 'listings', label: 'My Listings', icon: 'layers' },
  { key: 'offers', label: 'My Offers', icon: 'refresh' }
];

function marketFeeInfo() {
  return state.market.data?.fee || {
    bases: { Common: 500, Rare: 1200, Epic: 3000, Legendary: 8000 },
    percent: 0.02,
    hourStepFee: 150,
    hourOptions: [24, 30, 36, 42, 48],
    minHours: 24,
    maxHours: 48,
    maxBatch: 10,
    rates: { yen: 1, ken: 100000 }
  };
}

function marketValueOf(ask) {
  const rates = marketFeeInfo().rates;
  return Math.max(0, Math.trunc(Number(ask?.yen) || 0)) * rates.yen
    + Math.max(0, Math.trunc(Number(ask?.ken) || 0)) * rates.ken;
}

function marketFeeFor(rarity, value, hours) {
  const info = marketFeeInfo();
  const steps = Math.max(0, Math.round((Number(hours) - info.minHours) / 6));
  return Math.max(500, (info.bases[rarity] || info.bases.Common || 500) + Math.round(value * info.percent) + steps * info.hourStepFee);
}

function moneyChips(ask) {
  const parts = [];
  if (Number(ask?.yen) > 0) parts.push(`<span class="mkt-money yen">${currencyExact(ask.yen, 'yen')}</span>`);
  if (Number(ask?.ken) > 0) parts.push(`<span class="mkt-money ken">${currencyExact(ask.ken, 'ken')}</span>`);
  return parts.length ? parts.join('') : '<span class="mkt-money none">FREE</span>';
}

function marketStatusChip(status) {
  const map = {
    open: ['green', 'OPEN'], pending: ['gold', 'PENDING'], sold: ['green', 'SOLD'],
    accepted: ['green', 'ACCEPTED'], rejected: ['red', 'DECLINED'], cancelled: ['', 'CANCELLED'],
    expired: ['red', 'EXPIRED']
  };
  const [tone, label] = map[status] || ['', String(status || '').toUpperCase()];
  return `<span class="chip ${tone}">${label}</span>`;
}

function marketListingCard(item, index) {
  const character = item.character || {};
  const timer = Math.max(0, item.endsAt - serverNow());
  return `<article class="mkt-card" style="--i:${index}; --r:${attr(character.rarityColor || '#4cd7f6')}" data-name="${attr((character.name || '').toLowerCase())}" data-anime="${attr((character.animeTitle || '').toLowerCase())}">
    <div class="mkt-card-art">
      <img src="${attr(safeImage(character.image))}" alt="${attr(character.name || 'Character')}" loading="lazy">
      <span class="rarity-tag ${rarityClass(item.rarity)}">${esc(item.rarity)}</span>
      <span class="mkt-card-timer" data-ends="${attr(item.endsAt)}">${clock(timer)}</span>
      <span class="mkt-card-lv">LV.${esc(item.level)}${item.stars > 1 ? ` // ★${esc(item.stars)}` : ''}</span>
    </div>
    <div class="mkt-card-body">
      <h3>${esc(character.name || 'Unknown')}</h3>
      <p>${esc(character.animeTitle || 'Unregistered archive')}</p>
      <div class="mkt-seller">${icon('user')} ${esc(item.seller?.name || 'Unknown player')}</div>
      <div class="mkt-ask-row">
        <div><span class="mkt-label">ASKING</span><div class="mkt-money-row">${moneyChips(item.ask)}</div></div>
        <small>≈ ${currency(item.value, 'yen')}</small>
      </div>
      <div class="mkt-card-foot">
        <span class="mkt-offers-count${item.offerCount ? ' hot' : ''}">${item.offerCount} OFFER${item.offerCount === 1 ? '' : 'S'}</span>
        ${item.isMine
          ? `<button class="btn btn-xs btn-ghost" data-action="market-tab" data-tab="listings">${icon('layers')} MANAGE</button>`
          : `<button class="btn btn-xs btn-primary" data-action="market-offer-open" data-id="${attr(item.id)}">${item.myOffer ? 'UPDATE OFFER' : 'MAKE OFFER'}</button>`}
      </div>
    </div>
  </article>`;
}

function filterMarketCards(q) {
  const needle = String(q || '').trim().toLowerCase();
  const grid = $('.mkt-grid');
  if (!grid) return;
  let visible = 0;
  $$('.mkt-card', grid).forEach((card) => {
    const hay = `${card.dataset.name || ''} ${card.dataset.anime || ''}`;
    const show = !needle || hay.includes(needle);
    card.style.display = show ? '' : 'none';
    if (show) visible += 1;
  });
  const counter = $('.mkt-result-count');
  if (counter) counter.textContent = `${visible} LOT${visible === 1 ? '' : 'S'}`;
  const empty = $('#mkt-filter-empty');
  if (empty) empty.style.display = visible ? 'none' : '';
}

function marketVisibleListings() {
  const data = state.market.data;
  if (!data) return [];
  let rows = (data.listings || []).slice();
  const q = state.market.q.trim().toLowerCase();
  if (q) rows = rows.filter((row) => `${row.character?.name || ''} ${row.character?.animeTitle || ''}`.toLowerCase().includes(q));
  if (state.market.rarity) rows = rows.filter((row) => row.rarity === state.market.rarity);
  const sort = state.market.sort;
  rows.sort((a, b) => {
    if (sort === 'newest') return b.createdAt - a.createdAt;
    if (sort === 'price-high') return b.value - a.value;
    if (sort === 'price-low') return a.value - b.value;
    if (sort === 'offers') return b.offerCount - a.offerCount || a.endsAt - b.endsAt;
    return a.endsAt - b.endsAt;
  });
  return rows;
}

function marketBrowseView() {
  const data = state.market.data;
  if (!data) return '';
  const rows = marketVisibleListings();
  const rarities = [['', 'ALL'], ['Legendary', 'LEGENDARY'], ['Epic', 'EPIC'], ['Rare', 'RARE'], ['Common', 'COMMON']];
  const sorts = [['ending', 'ENDING SOON'], ['newest', 'NEWEST'], ['price-high', 'PRICE ↓'], ['price-low', 'PRICE ↑'], ['offers', 'MOST OFFERS']];
  return `
    <div class="mkt-toolbar">
      <form class="mkt-search" id="market-search-form" role="search">
        ${icon('search')}
        <input id="market-search" type="search" autocomplete="off" placeholder="Search character or anime…" value="${attr(state.market.q)}" aria-label="Search market listings">
      </form>
      <div class="mkt-sorts">${sorts.map(([key, label]) => `<button class="mkt-sort${state.market.sort === key ? ' active' : ''}" data-action="market-sort" data-sort="${key}">${label}</button>`).join('')}</div>
    </div>
    <div class="mkt-rarity-row">
      <div class="filter-chips">${rarities.map(([value, label]) => `<button class="filter-chip${state.market.rarity === value ? ' active' : ''}" data-action="market-rarity" data-rarity="${attr(value)}">${label}</button>`).join('')}</div>
      <span class="mkt-result-count">${rows.length} LOT${rows.length === 1 ? '' : 'S'}</span>
    </div>
    ${rows.length
      ? `<div class="card-grid mkt-grid">${rows.map((item, index) => marketListingCard(item, index)).join('')}</div><div class="empty" id="mkt-filter-empty" style="display:none">No lots match this search.</div>`
      : `<div class="empty-state mkt-empty">${icon('store')}<h3>${data.listings?.length ? 'No lots match this filter.' : 'The market floor is quiet.'}</h3><p>${data.listings?.length ? 'Loosen the search or rarity filter.' : 'Be the first to list a character and set the price.'}</p><button class="btn btn-primary" data-action="market-tab" data-tab="sell">${icon('plus')} LIST A CHARACTER</button></div>`}
    ${(data.recent || []).length ? `<section class="mkt-recent">
      <div class="mkt-recent-head"><p class="eyebrow">SETTLED TRADES</p><h3>Recent sales</h3></div>
      <div class="mkt-recent-strip">${data.recent.map((sale, index) => `<article class="mkt-sale" style="--i:${index}">
        <img src="${attr(safeImage(sale.character?.image))}" alt="${attr(sale.character?.name || 'Character')}" loading="lazy">
        <div><strong>${esc(sale.character?.name || 'Unknown')}</strong><span>${esc(sale.seller)} → ${esc(sale.buyer)}</span></div>
        <div class="mkt-sale-price">${moneyChips(sale.paid)}<small>${timeAgo(sale.soldAt)}</small></div>
      </article>`).join('')}</div>
    </section>` : ''}`;
}

function marketSellRoster() {
  const all = state.roster.data?.roster || [];
  const locked = new Set((state.market.data?.stats?.myLockedRosterIds || []).map(Number));
  return all.filter((row) => row.status === 'active' && !locked.has(Number(row.id)));
}

function readMarketAsk() {
  return {
    yen: Number($('#mkt-ask-yen')?.value || 0) || 0,
    en: 0,
    ken: Number($('#mkt-ask-ken')?.value || 0) || 0
  };
}

function updateMarketSellUI() {
  const info = marketFeeInfo();
  const rows = marketSellRoster().filter((row) => state.market.sell.ids.has(Number(row.id)));
  const ask = readMarketAsk();
  const value = marketValueOf(ask);
  let total = 0;
  rows.forEach((row) => { total += marketFeeFor(row.rarity, value, state.market.sell.hours); });
  const wallet = Number(state.user?.yen || 0);
  const feeBox = $('#mkt-fee');
  if (feeBox) {
    feeBox.innerHTML = `
      <div class="mkt-fee-line"><span>ASK VALUE</span><strong>${currency(value, 'yen')}</strong></div>
      <div class="mkt-fee-line"><span>FEE PER LOT</span><strong>${rows.length ? currency(marketFeeFor(rows[0].rarity, value, state.market.sell.hours), 'yen') : '—'}</strong></div>
      <div class="mkt-fee-line total"><span>TOTAL OPENING FEE</span><strong class="${total > wallet ? 'red' : ''}">${currency(total, 'yen')}</strong></div>
      <div class="mkt-fee-wallet">WALLET ${currencyExact(wallet, 'yen')} // ${rows.length ? `${rows.length} LOT${rows.length === 1 ? '' : 'S'} × ${state.market.sell.hours}H` : 'NO LOTS SELECTED'}</div>`;
  }
  const button = $('#mkt-list-submit');
  if (button) {
    const blocked = !rows.length || value <= 0 || total > wallet;
    button.disabled = blocked;
    button.innerHTML = rows.length
      ? `${icon('bolt')} PAY ${currencyExact(total, 'yen')} FEE // LIST ${rows.length} CHARACTER${rows.length === 1 ? '' : 'S'}`
      : `${icon('plus')} SELECT CHARACTERS TO LIST`;
  }
  const counter = $('#mkt-sel-count');
  if (counter) counter.textContent = `${rows.length}/${info.maxBatch}`;
}

function marketSellView() {
  const info = marketFeeInfo();
  const roster = marketSellRoster();
  const q = state.market.sell.q.trim().toLowerCase();
  const visible = q ? roster.filter((row) => `${row.character?.name || ''} ${row.character?.animeTitle || ''}`.toLowerCase().includes(q)) : roster;
  const sell = state.market.sell;
  return `
    <div class="mkt-sell-grid">
      <section class="panel mkt-panel">
        <div class="panel-head"><div><p class="eyebrow">LISTING DESK</p><h3>Pick characters</h3></div><span class="chip cyan" id="mkt-sel-count">${sell.ids.size}/${info.maxBatch}</span></div>
        <div class="panel-body">
          <div class="mkt-search mkt-search-sm">${icon('search')}<input id="market-sell-search" type="search" autocomplete="off" placeholder="Search your roster…" value="${attr(sell.q)}" aria-label="Search roster"></div>
          ${visible.length ? `<div class="mkt-picker" id="market-sell-grid">${visible.map((row, index) => {
            const on = sell.ids.has(Number(row.id));
            return `<button type="button" class="mkt-pick${on ? ' on' : ''}" data-action="market-sell-toggle" data-id="${attr(row.id)}" data-name="${attr((row.character?.name || '').toLowerCase())}" style="--i:${index}; --r:${attr(row.rarityColor || '#4cd7f6')}">
              <img src="${attr(safeImage(row.character?.image))}" alt="${attr(row.character?.name || 'Character')}" loading="lazy">
              <span class="rarity-tag ${rarityClass(row.rarity)}">${esc(row.rarity)}</span>
              <span class="mkt-pick-name">${esc(row.character?.name || 'Unknown')}</span>
              <span class="mkt-pick-lv">LV.${esc(row.level)}</span>
              <span class="mkt-pick-mark">${on ? icon('check') : ''}</span>
            </button>`;
          }).join('')}</div>` : `<div class="empty" id="market-sell-empty">${roster.length ? 'No roster character matches that search.' : 'Every active character is already listed.'}</div>`}
        </div>
      </section>
      <section class="panel mkt-panel">
        <div class="panel-head"><div><p class="eyebrow">TERMS</p><h3>Asking price &amp; fee</h3></div></div>
        <div class="panel-body mkt-terms">
          <div>
            <span class="mkt-label">LISTING DURATION</span>
            <div class="mkt-durations">${info.hourOptions.map((hours) => `<button class="mkt-duration${hours === sell.hours ? ' active' : ''}" data-action="market-duration" data-hours="${hours}">${hours}H</button>`).join('')}</div>
            <p class="mkt-hint">Longer windows cost a small surcharge — 24h is the cheapest, 48h gives buyers two full days.</p>
          </div>
          <div>
            <span class="mkt-label">ASKING PRICE</span>
            <div class="mkt-ask-inputs">
              <label class="field"><span>¥ YEN</span><input id="mkt-ask-yen" type="number" min="0" step="100" placeholder="0" value="${attr(sell.ask.yen)}"></label>
              <label class="field"><span>券 KEN</span><input id="mkt-ask-ken" type="number" min="0" step="1" placeholder="0" value="${attr(sell.ask.ken)}"></label>
            </div>
            <div class="mkt-suggest-row"><button class="btn btn-xs btn-ghost" data-action="market-suggest" data-mode="retire" type="button">USE RETIRE VALUE ×2</button><button class="btn btn-xs btn-ghost" data-action="market-suggest" data-mode="power" type="button">USE POWER SCALE</button></div>
          </div>
          <div class="mkt-fee-box" id="mkt-fee"></div>
          <div class="mkt-sell-actions">
            <button class="btn btn-ghost" data-action="market-sell-clear" type="button">${icon('x')} CLEAR</button>
            <button class="btn btn-primary" id="mkt-list-submit" data-action="market-list-submit" type="button">${icon('plus')} SELECT CHARACTERS TO LIST</button>
          </div>
        </div>
      </section>
    </div>`;
}

function marketListingsView() {
  const data = state.market.data;
  const rows = data?.myListings || [];
  if (!rows.length) {
    return `<div class="empty-state mkt-empty">${icon('layers')}<h3>No listings yet.</h3><p>List a character and let the network bid for them.</p><button class="btn btn-primary" data-action="market-tab" data-tab="sell">${icon('plus')} OPEN LISTING DESK</button></div>`;
  }
  return `<div class="mkt-stack">${rows.map((item, index) => {
    const offers = item.offers || [];
    return `<article class="panel mkt-listing" style="--i:${index}; --r:${attr(item.character?.rarityColor || '#4cd7f6')}">
      <div class="mkt-listing-head">
        <img src="${attr(safeImage(item.character?.image))}" alt="${attr(item.character?.name || 'Character')}" loading="lazy">
        <div class="mkt-listing-id">
          <span class="rarity-tag ${rarityClass(item.rarity)}">${esc(item.rarity)}</span>
          <h3>${esc(item.character?.name || 'Unknown')}</h3>
          <span>LV.${esc(item.level)}${item.stars > 1 ? ` // ★${esc(item.stars)}` : ''} · ${esc(item.character?.animeTitle || '')}</span>
        </div>
        <div class="mkt-listing-terms">
          <span class="mkt-label">ASKING</span>
          <div class="mkt-money-row">${moneyChips(item.ask)}</div>
          <span class="mkt-listing-timer">${item.status === 'open' ? `<data data-ends="${attr(item.endsAt)}">${clock(Math.max(0, item.endsAt - serverNow()))}</data> LEFT` : marketStatusChip(item.status)}</span>
        </div>
        <div class="mkt-listing-side">
          <span class="mkt-offers-count${offers.length ? ' hot' : ''}">${offers.length} OFFER${offers.length === 1 ? '' : 'S'}</span>
          ${item.status === 'open' ? `<button class="btn btn-xs btn-danger" data-action="market-cancel-listing" data-id="${attr(item.id)}">${icon('x')} CANCEL</button>` : ''}
        </div>
      </div>
      ${offers.length ? `<div class="mkt-offer-list">${offers.map((offer) => `<div class="mkt-offer-row${offer.status !== 'pending' ? ' faded' : ''}">
        <span class="mkt-offer-buyer">${icon('user')} ${esc(offer.buyer?.name || 'Unknown')}</span>
        <div class="mkt-money-row">${moneyChips(offer)}</div>
        <span class="mkt-offer-value">≈ ${currency(offer.value, 'yen')}</span>
        <span class="mkt-offer-msg">${esc(offer.message || 'No message')}</span>
        <span class="mkt-offer-age">${timeAgo(offer.createdAt)}</span>
        ${offer.status === 'pending'
          ? `<div class="mkt-offer-actions"><button class="btn btn-xs btn-primary" data-action="market-accept" data-id="${attr(offer.id)}">ACCEPT</button><button class="btn btn-xs btn-ghost" data-action="market-reject" data-id="${attr(offer.id)}">DECLINE</button></div>`
          : marketStatusChip(offer.status)}
      </div>`).join('')}</div>` : `<div class="mkt-listing-empty">${item.status === 'open' ? 'No offers yet — share the listing or wait for the network.' : 'No offers were accepted for this lot.'}</div>`}
    </article>`;
  }).join('')}</div>`;
}

function marketOffersView() {
  const rows = state.market.data?.myOffers || [];
  if (!rows.length) {
    return `<div class="empty-state mkt-empty">${icon('refresh')}<h3>No offers placed.</h3><p>Browse the floor and make your first escrowed offer.</p><button class="btn btn-primary" data-action="market-tab" data-tab="browse">${icon('search')} BROWSE MARKET</button></div>`;
  }
  return `<div class="mkt-stack">${rows.map((offer, index) => `<article class="panel mkt-myoffer${offer.status === 'pending' ? '' : ' faded'}" style="--i:${index}; --r:${attr(offer.listing?.character?.rarityColor || '#4cd7f6')}">
    <img src="${attr(safeImage(offer.listing?.character?.image))}" alt="${attr(offer.listing?.character?.name || 'Character')}" loading="lazy">
    <div class="mkt-myoffer-id">
      <h3>${esc(offer.listing?.character?.name || 'Unknown')}</h3>
      <span>${esc(offer.listing?.character?.animeTitle || '')} · seller ${esc(offer.listing?.seller?.name || '')}</span>
      <small>LISTED ${moneyChips(offer.listing?.ask || {})}</small>
    </div>
    <div class="mkt-myoffer-offer">
      <span class="mkt-label">YOUR OFFER</span>
      <div class="mkt-money-row">${moneyChips(offer)}</div>
      <small>≈ ${currency(offer.value, 'yen')}</small>
    </div>
    <div class="mkt-myoffer-side">
      ${marketStatusChip(offer.status)}
      ${offer.status === 'pending'
        ? `<button class="btn btn-xs btn-ghost" data-action="market-withdraw" data-id="${attr(offer.id)}">WITHDRAW</button><span class="mkt-offer-age">${offer.listing?.endsAt ? `${clock(Math.max(0, offer.listing.endsAt - serverNow()))} left` : ''}</span>`
        : `<span class="mkt-offer-age">${timeAgo(offer.createdAt)}</span>`}
    </div>
  </article>`).join('')}</div>`;
}

function renderMarket() {
  const data = state.market.data;
  if (!data) return;
  if (data.user) updateUser(data.user);
  const stats = data.stats || {};
  const counts = {
    browse: stats.open || 0,
    listings: (data.myListings || []).filter((row) => row.status === 'open').length,
    offers: stats.myPending || 0,
    sell: 0
  };
  let body = '';
  if (state.market.tab === 'sell') body = marketSellView();
  else if (state.market.tab === 'listings') body = marketListingsView();
  else if (state.market.tab === 'offers') body = marketOffersView();
  else body = marketBrowseView();

  $('#main').innerHTML = `
    <div class="stack mkt-page">
      <div class="mkt-hero" style="--i:0">
        <div class="mkt-hero-glow" aria-hidden="true"></div>
        <div>
          <p class="eyebrow">PLAYER EXCHANGE // NODE 09</p>
          <h2>Market</h2>
          <div class="mkt-hero-chips">
            <span class="chip cyan">${icon('store')} ${stats.open || 0} LOTS OPEN</span>
            <span class="chip green">${icon('bolt')} ${stats.sold24h || 0} SOLD / 24H</span>
            <span class="chip gold">${icon('lock')} ESCROWED OFFERS</span>
            <span class="chip">${icon('yen')} 2% VALUE FEE</span>
          </div>
        </div>
        <div class="mkt-hero-actions">
          ${stats.incoming ? `<button class="btn btn-gold" data-action="market-tab" data-tab="listings">${icon('bell')} ${stats.incoming} OFFER${stats.incoming === 1 ? '' : 'S'} WAITING</button>` : ''}
          <button class="btn btn-primary" data-action="market-tab" data-tab="sell">${icon('plus')} LIST A CHARACTER</button>
          <button class="btn btn-ghost" data-action="market-refresh">${icon('refresh')} REFRESH</button>
        </div>
      </div>

      <div class="mkt-tabs" role="tablist">
        ${MARKET_TABS.map((tab) => `<button class="mkt-tab${state.market.tab === tab.key ? ' active' : ''}" role="tab" aria-selected="${state.market.tab === tab.key}" data-action="market-tab" data-tab="${tab.key}">${icon(tab.icon)}<span>${tab.label}</span>${counts[tab.key] ? `<b>${counts[tab.key]}</b>` : ''}</button>`).join('')}
      </div>

      <div class="mkt-body">${body}</div>
    </div>`;
  hydrateIcons($('#main'));
  if (state.market.tab === 'sell') updateMarketSellUI();
}

async function reloadMarket(tab) {
  try {
    const [market, roster] = await Promise.all([api('/market'), api('/roster')]);
    state.market.data = market;
    state.roster.data = roster;
    if (market.user) updateUser(market.user);
    if (tab) state.market.tab = tab;
    renderMarket();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function applyMarketResult(result, message) {
  if (result?.user) updateUser(result.user);
  if (result?.market) state.market.data = result.market;
  renderMarket();
  if (message) toast(message, 'success');
}

function fillMarketOffer(mode) {
  const ask = offerFormAsk();
  if (marketValueOf(ask) <= 0) return;
  const mult = mode === 'plus' ? 1.1 : mode === 'half' ? 0.5 : 1;
  const max = marketFeeInfo().maxPrice || { yen: 5000000, ken: 50 };
  const yen = Math.min(max.yen, Math.floor((Number(ask.yen) || 0) * mult));
  const ken = Math.min(max.ken, Math.floor((Number(ask.ken) || 0) * mult));
  const yenInput = $('#offer-yen');
  const kenInput = $('#offer-ken');
  if (yenInput) yenInput.value = yen || '';
  if (kenInput) kenInput.value = ken || '';
  updateOfferLive();
}

function suggestMarketAsk(mode) {
  const rows = marketSellRoster().filter((row) => state.market.sell.ids.has(Number(row.id)));
  if (!rows.length) { toast('Select characters first.', 'error'); return; }
  const max = marketFeeInfo().maxPrice || { yen: 5000000 };
  const total = rows.reduce((sum, row) => {
    const base = mode === 'power' ? Number(row.power || 0) * 4 : Number(row.sellValue || 0) * 2;
    return sum + Math.max(0, base);
  }, 0);
  const yen = Math.min(max.yen || 5000000, Math.max(100, Math.round(total / 100) * 100));
  state.market.sell.ask = { yen: String(yen), ken: '' };
  renderMarket();
  toast(`Suggested asking price set to ${currency(yen, 'yen')}.`, 'success');
}

function openMarketOffer(listingId) {
  const data = state.market.data;
  const listing = (data?.listings || []).find((row) => Number(row.id) === Number(listingId));
  if (!listing) return;
  const mine = listing.myOffer;
  const wallet = state.user || {};
  openModal(`
    <button class="modal-close" type="button" aria-label="Close">${icon('x')}</button>
    <div class="modal-body mkt-offer">
      ${modalHead('SECURE TRADE // ESCROW', 'Make an offer')}
      <div class="mkt-offer-target">
        <img src="${attr(safeImage(listing.character?.image))}" alt="${attr(listing.character?.name || 'Character')}">
        <div>
          <span class="rarity-tag ${rarityClass(listing.rarity)}">${esc(listing.rarity)}</span>
          <h3>${esc(listing.character?.name || 'Unknown')}</h3>
          <span>LV.${esc(listing.level)} · ${esc(listing.character?.animeTitle || '')}</span>
        </div>
        <div class="mkt-offer-ask"><span class="mkt-label">ASKING</span><div class="mkt-money-row">${moneyChips(listing.ask)}</div><small>≈ ${currency(listing.value, 'yen')}</small></div>
      </div>
      <form id="market-offer-form" data-listing="${attr(listing.id)}">
        <div class="mkt-ask-inputs">
          <label class="field"><span>¥ YEN OFFER</span><input id="offer-yen" type="number" min="0" step="100" placeholder="0" value="${attr(mine?.yen ?? '')}"></label>
          <label class="field"><span>券 KEN OFFER</span><input id="offer-ken" type="number" min="0" step="1" placeholder="0" value="${attr(mine?.ken ?? '')}"></label>
        </div>
        <div class="mkt-offer-live">
          <div><span>OFFER VALUE</span><strong id="offer-value">${currency(0, 'yen')}</strong></div>
          <div><span>VS ASKING</span><strong id="offer-diff">—</strong></div>
        </div>
        <div class="mkt-quickfills">
          <button type="button" class="mkt-quick" data-action="market-fill" data-mode="match">MATCH ASK</button>
          <button type="button" class="mkt-quick" data-action="market-fill" data-mode="plus">ASK +10%</button>
          <button type="button" class="mkt-quick" data-action="market-fill" data-mode="half">HALF ASK</button>
        </div>
        <label class="field"><span>MESSAGE (OPTIONAL)</span><input id="offer-message" maxlength="140" placeholder="Why should the seller pick you?" value="${attr(mine?.message || '')}"></label>
        <p class="mkt-escrow-note">${icon('lock')} ${mine ? 'You already have a pending offer here — sending a new one replaces it and refunds the old escrow.' : 'Your offer is escrowed immediately. Declined, replaced, or lost offers are refunded automatically.'}</p>
        <button class="btn btn-primary btn-block" type="submit" id="offer-submit">${icon('arrow')} SEND OFFER</button>
      </form>
      <div class="mkt-wallet">YOUR WALLET // ${currencyExact(wallet.yen ?? 0, 'yen')} · ${currencyExact(wallet.ken ?? 0, 'ken')}</div>
    </div>`, { className: 'mkt-modal' });
  updateOfferLive();
}

function offerFormAsk() {
  const form = $('#market-offer-form');
  const listing = (state.market.data?.listings || []).find((row) => Number(row.id) === Number(form?.dataset.listing));
  return listing?.ask || { yen: 0, ken: 0 };
}

function updateOfferLive() {
  const valueEl = $('#offer-value');
  if (!valueEl) return;
  const offer = {
    yen: Number($('#offer-yen')?.value || 0) || 0,
    ken: Number($('#offer-ken')?.value || 0) || 0
  };
  const value = marketValueOf(offer);
  const askValue = marketValueOf(offerFormAsk());
  valueEl.textContent = currency(value, 'yen');
  const diffEl = $('#offer-diff');
  if (diffEl) {
    if (!askValue) diffEl.textContent = '—';
    else {
      const pct = Math.round((value / askValue) * 100);
      diffEl.textContent = `${pct}% OF ASK`;
      diffEl.className = pct >= 100 ? 'good' : pct >= 70 ? 'mid' : 'low';
    }
  }
  const submit = $('#offer-submit');
  if (submit) submit.disabled = value <= 0;
}

function openMarketConfirm(kind, id, title, body, label, danger = false) {
  openModal(`
    <button class="modal-close" type="button" aria-label="Close">${icon('x')}</button>
    <div class="modal-body mkt-confirm">
      <div class="mkt-confirm-head">
        <span class="mkt-confirm-badge ${danger ? 'danger' : 'safe'}">${icon(danger ? 'alert' : 'check')}</span>
        <div><p class="eyebrow">CONFIRM ACTION</p><h2>${title}</h2></div>
      </div>
      <p>${body}</p>
      <div class="mkt-confirm-actions">
        <button class="btn btn-ghost" type="button" data-action="close-modal">KEEP THINGS AS IS</button>
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-action="market-confirm" data-kind="${kind}" data-id="${attr(id)}">${label}</button>
      </div>
    </div>`);
}

async function submitMarketOffer(form) {
  const listingId = Number(form.dataset.listing);
  const body = {
    listingId,
    yen: Number($('#offer-yen')?.value || 0) || 0,
    ken: Number($('#offer-ken')?.value || 0) || 0,
    message: $('#offer-message')?.value || ''
  };
  if (marketValueOf(body) <= 0) { toast('Enter at least one currency amount.', 'error'); return; }
  const submit = $('#offer-submit');
  if (submit) submit.disabled = true;
  try {
    const result = await api('/market/offer', { method: 'POST', body });
    closeModal();
    applyMarketResult(result, 'Offer sent — funds escrowed.');
  } catch (error) {
    toast(error.message, 'error');
    if (submit) submit.disabled = false;
  }
}

async function submitMarketList(button) {
  const info = marketFeeInfo();
  const ids = [...state.market.sell.ids];
  const ask = readMarketAsk();
  if (!ids.length) { toast('Select at least one character.', 'error'); return; }
  if (marketValueOf(ask) <= 0) { toast('Set an asking price first.', 'error'); return; }
  if (ids.length > info.maxBatch) { toast(`Up to ${info.maxBatch} characters per batch.`, 'error'); return; }
  button.disabled = true;
  try {
    const result = await api('/market/list', {
      method: 'POST',
      body: { ids, hours: state.market.sell.hours, ...ask }
    });
    state.market.sell.ids.clear();
    state.market.sell.ask = { yen: '', ken: '' };
    state.market.tab = 'listings';
    applyMarketResult(result, `Listed ${result.count} character${result.count === 1 ? '' : 's'} for ${result.hours}h.`);
  } catch (error) {
    toast(error.message, 'error');
    button.disabled = false;
  }
}

function renderAuctions() {
  const data = state.auctions.data;
  if (!data) return;
  const auctions = data.auctions || [];
  const recent = data.recent || [];
  const SLOTS = [
    { slot: 1, rarity: 'Rare', hours: 24 },
    { slot: 2, rarity: 'Epic', hours: 48 },
    { slot: 3, rarity: 'Epic', hours: 72 }
  ];

  const findSlot = (slot) => auctions.find((row) => Number(row.slot) === slot);
  const selected = findSlot(state.auctions.slot) || auctions[0] || null;
  if (selected) state.auctions.slot = Number(selected.slot || 1);
  const hours = selected ? (SLOTS.find((row) => row.slot === Number(selected.slot))?.hours || 24) : 24;

  const content = `
    <div class="mk-picks">
      ${SLOTS.map((def) => {
        const item = findSlot(def.slot);
        const active = selected && Number(selected.slot) === def.slot;
        return `<button class="mk-pick${active ? ' active' : ''}" data-action="auction-slot" data-slot="${def.slot}" ${item ? '' : 'disabled'}>
          <span class="mk-pick-art">${item ? `<img src="${attr(safeImage(item.character?.image))}" alt="">` : icon('store')}</span>
          <span class="mk-pick-copy"><b>${def.rarity.toUpperCase()} LOT</b><span>${def.hours}H AUCTION</span></span>
          <span class="mk-pick-dot"></span>
        </button>`;
      }).join('')}
    </div>
    ${selected ? `<section class="mk-hero">
      <div class="mk-hero-art">
        <img src="${attr(safeImage(selected.character?.image))}" alt="${attr(selected.character?.name || 'Auction')}">
        <div class="mk-hero-top">
          <span class="mk-live"><i></i>LIVE BIDDING</span>
          <span class="mk-clock" data-ends="${attr(selected.endsAt)}">${clock(selected.endsAt - serverNow())}</span>
        </div>
      </div>
      <div class="mk-hero-info">
        <span class="rarity-tag ${rarityClass(selected.rarity)}">${esc(selected.rarity)}</span>
        <h2>${esc(selected.character?.name || 'Classified')}</h2>
        <p class="mk-anime">${esc(selected.character?.animeTitle || 'Unregistered archive')}</p>
        <div class="mk-hero-chips">
          <span class="chip">${hours}H AUCTION</span>
          <span class="chip">${icon('star')} ${compact(selected.character?.favourites || 0)}</span>
        </div>
        <div class="mk-stats">
          <div class="mk-stat hi"><span>CURRENT BID</span><strong>${currencyExact(selected.currentBid || selected.startingBid, selected.currency)}</strong><small>${selected.highestBidder ? `by ${esc(selected.highestBidder)}` : 'no bids yet'}</small></div>
          <div class="mk-stat"><span>STARTING BID</span><strong>${currencyExact(selected.startingBid, selected.currency)}</strong><small>YEN</small></div>
          <div class="mk-stat"><span>ENDS IN</span><strong data-ends="${attr(selected.endsAt)}">${clock(selected.endsAt - serverNow())}</strong><small>live countdown</small></div>
        </div>
        <div class="mk-bid">
          <button class="btn btn-primary" data-action="auction-bid" data-id="${attr(selected.id)}">${icon('bolt')} QUICK BID +${currencyExact(selected.currentBid ? 10000 : selected.startingBid, 'yen')}</button>
          <button class="btn btn-ghost" data-action="auction-custom" data-id="${attr(selected.id)}">CUSTOM BID</button>
        </div>
      </div>
    </section>` : `<div class="empty-state">${icon('store')}<h3>The auction floor is quiet.</h3><p>New lots open on a 24 / 48 / 72 hour cycle.</p></div>`}
    <section class="mk-rail"><div class="mk-rail-head"><h3>Recent settlements</h3></div><div class="mk-settle">${recent.length ? recent.map((item) => `<div class="mk-settle-row"><span class="mk-settle-icon">${icon('store')}</span><span class="mk-settle-copy"><strong>${esc(item.character?.name || 'Character')}</strong><span>${esc(item.status)} - ${timeAgo(item.settledAt)}</span></span><b>${currency(item.currentBid || 0, item.currency)}</b></div>`).join('') : '<div class="empty">No settlements yet.</div>'}</div></section>
  `;

  $('#main').innerHTML = `<div class="stack">
    <div class="mk-head"><div><p class="eyebrow">AUCTION HOUSE // NODE 09</p><h2>Auctions</h2></div><span class="chip cyan">${icon('bolt')} ${auctions.length} LOT${auctions.length === 1 ? '' : 'S'} OPEN</span></div>
    ${content}
  </div>`;
  hydrateIcons($('#main'));
}

function renderArcade() {
  const daily = state.work?.daily || {};
  const trivia = daily.trivia || {};
  const levels = [['easy', 'EASY', 1200], ['medium', 'MEDIUM', 3500], ['hard', 'HARD', 7000]];
  $('#main').innerHTML = `
    <div class="stack">
      <div class="arc-head">
        <div><p class="eyebrow">ARCADE // NODE 09</p><h2>Arcade &amp; Mini-Games</h2><p class="arc-sub">Test your reflexes, gamble yen, decrypt trivia.</p></div>
        <span class="chip">4 MODULES ONLINE</span>
      </div>
      <article class="arc-card arc-drops-banner" data-action="drops-open" role="button" tabindex="0" aria-label="Open Character Drops">
        <span class="arc-glow"></span>
        <div class="drop-banner-art" aria-hidden="true">
          <span class="drop-orb o1"></span>
          <span class="drop-orb o2"></span>
          <span class="drop-orb o3"></span>
          <span class="drop-banner-glyph">${icon('star')}</span>
        </div>
        <div class="arc-copy drop-banner-copy">
          <p class="eyebrow">LIVE EVENT // KARUTA</p>
          <h3>Character Drops</h3>
          <p>Characters fall every 5–15 seconds. Each one stays for 10 seconds — the first player to claim it keeps it forever.</p>
        </div>
        <button class="btn btn-primary drop-enter" data-action="drops-open">
          <span class="drop-enter-ring" aria-hidden="true"></span>
          ${icon('spark')} ENTER DROPS
        </button>
      </article>
      <div class="arc-deck">
        <article class="arc-card arc-trivia">
          <span class="arc-glow"></span>
          <span class="arc-glyph">${icon('search')}</span>
          <div class="arc-copy"><h3>Anime Trivia</h3><p>Answer a live anime question. Rewards scale with difficulty and cooldowns are server enforced.</p></div>
          <div class="arc-levels">${levels.map(([key, label, reward]) => {
            const cooling = Number(trivia[key] || 0);
            return `<button class="arc-level" data-action="trivia-start" data-difficulty="${key}" ${cooling > 0 ? 'disabled' : ''}><span>${label}</span><b>+${compact(reward)} ¥</b><em>${cooling > 0 ? clock(cooling) : 'READY'}</em></button>`;
          }).join('')}</div>
        </article>
        <article class="arc-card">
          <span class="arc-glow"></span>
          <span class="arc-glyph">${icon('dice')}</span>
          <div class="arc-copy"><h3>Dice Bidding</h3><p>Call a number from 1 to 6. A correct call pays 5x your stake.</p></div>
          <button class="btn btn-ghost" data-action="gamble-open" data-game="dice">OPEN DICE</button>
        </article>
        <article class="arc-card">
          <span class="arc-glow"></span>
          <span class="arc-glyph">${icon('ticket')}</span>
          <div class="arc-copy"><h3>Coin Bidding</h3><p>Call heads or tails. A correct call doubles your stake.</p></div>
          <button class="btn btn-ghost" data-action="gamble-open" data-game="coin">OPEN COIN</button>
        </article>
        <article class="arc-card">
          <span class="arc-glow"></span>
          <span class="arc-glyph">${icon('bolt')}</span>
          <div class="arc-copy"><h3>Reflex Grid</h3><p>Acquire 8 moving targets in 45 seconds for up to ¥2,500. 4-minute cooldown between runs.</p></div>
          <button class="btn btn-primary" data-action="reflex-open">ENTER GRID</button>
        </article>
      </div>
    </div>`;
  hydrateIcons($('#main'));
}

// ===== Character Drops (Karuta-style live event) =====
function stopDropsPoll() {
  if (state.dropsTimer) {
    clearInterval(state.dropsTimer);
    state.dropsTimer = null;
  }
}

function dropsSignature(drops) {
  return (drops || []).map((drop) => `${drop.id}:${drop.status}:${drop.pickedBy ? drop.pickedBy.id : 0}`).join('|');
}

// Older pages loaded via "LOAD OLDER" are merged underneath the live tail so
// the feed can reach back a full week without keeping thousands of cards live.
function mergedDropList() {
  const latest = state.drops?.drops || [];
  const older = state.dropsOlder || [];
  if (!older.length) return latest;
  const latestIds = new Set(latest.map((drop) => drop.id));
  const extra = older.filter((drop) => !latestIds.has(drop.id));
  return [...extra, ...latest];
}

function dropsHasMore() {
  if ((state.dropsOlder || []).length) return Boolean(state.dropsHasMore);
  return Boolean(state.drops?.hasMore);
}

async function refreshDrops() {
  try {
    const data = await api('/drops/state');
    if (state.view !== 'drops') return;
    state.drops = data;
    if (!(data.drops || []).length && !data.hasMore) { state.dropsOlder = []; state.dropsHasMore = false; }
    if (!(state.dropsOlder || []).length) state.dropsHasMore = Boolean(data.hasMore);
    state.dropsSig = dropsSignature(mergedDropList());
    renderDrops();
  } catch (_) {
    /* transient: the poll retries */
  }
}

async function loadOlderDrops() {
  const combined = mergedDropList();
  if (!combined.length) return;
  const before = combined[0].id;
  const button = document.querySelector('[data-action="drops-older"]');
  if (button) { button.disabled = true; button.textContent = 'LOADING…'; }
  try {
    const data = await api(`/drops/state?before=${before}&limit=60`);
    if (state.view !== 'drops') return;
    const known = new Set(mergedDropList().map((drop) => drop.id));
    const fresh = (data.drops || []).filter((drop) => !known.has(drop.id));
    state.dropsOlder = [...fresh, ...(state.dropsOlder || [])];
    state.dropsHasMore = Boolean(data.hasMore);
    state.dropsSig = dropsSignature(mergedDropList());
    // Anchor the viewport so prepending older cards does not shift what the
    // player is currently reading.
    renderDrops({ anchor: true });
  } catch (error) {
    toast(error.message, 'error');
    if (button) { button.disabled = false; button.textContent = 'LOAD OLDER DROPS'; }
  }
}

function startDropsPoll() {
  if (state.dropsTimer) return;
  state.dropsTimer = setInterval(async () => {
    if (state.view !== 'drops') { stopDropsPoll(); return; }
    try {
      const data = await api('/drops/state');
      if (state.view !== 'drops') return;
      state.drops = data;
      if (!(data.drops || []).length && !data.hasMore) { state.dropsOlder = []; state.dropsHasMore = false; }
      if (!(state.dropsOlder || []).length) state.dropsHasMore = Boolean(data.hasMore);
      const sig = dropsSignature(mergedDropList());
      if (sig !== state.dropsSig) {
        state.dropsSig = sig;
        renderDrops();
      } else {
        paintDropsClocks();
      }
    } catch (_) {
      /* keep polling through blips */
    }
  }, 1000);
}

function dropCountdown(drop) {
  return Math.max(0, Number(drop.expiresAt) - serverNow());
}

function dropPercent(drop) {
  const span = Math.max(1, Number(drop.expiresAt) - Number(drop.createdAt));
  return Math.max(0, Math.min(100, (dropCountdown(drop) / span) * 100));
}

function dropCard(drop, index) {
  const active = drop.status === 'active';
  const claimed = drop.status === 'claimed';
  const expired = drop.status === 'expired';
  const fresh = state.dropsSeen ? !state.dropsSeen.has(drop.id) : false;

  let cta;
  if (active) {
    cta = `<div class="drop-timer"><span data-timer="${attr(drop.expiresAt)}" data-created="${attr(drop.createdAt)}" style="width:${dropPercent(drop).toFixed(1)}%"></span></div>
      <button class="btn btn-primary btn-sm drop-claim" data-action="drop-claim" data-id="${attr(drop.id)}">CLAIM</button>`;
  } else if (claimed) {
    cta = `<span class="drop-result win">${drop.mine ? 'YOU CLAIMED IT' : `CLAIMED BY <b>@${esc(drop.pickedBy?.username || '?')}</b>`}</span>`;
  } else {
    cta = '<span class="drop-result miss">MISSED — NOBODY CLAIMED</span>';
  }

  const pickerName = drop.pickedBy?.displayName || drop.pickedBy?.username || '?';
  const who = active
    ? `<em class="drop-left" data-countdown="${attr(drop.expiresAt)}">${Math.ceil(dropCountdown(drop) / 1000)}s LEFT</em>`
    : claimed
      ? `<em class="drop-picker drop-claimed">Claimed by ${esc(pickerName)}</em>`
      : '<em class="drop-picker dim">expired</em>';

  const tone = claimed ? (drop.mine ? ' is-mine' : ' is-won') : expired ? ' is-missed' : '';
  return `<article class="drop-card r-${attr(String(drop.rarity).toLowerCase())}${active ? ' is-live' : ''}${tone}${fresh ? ' is-new' : ''}" data-drop="${attr(drop.id)}" style="--i:${index}">
    <div class="drop-art">
      <img src="${attr(safeImage(drop.image))}" alt="${attr(drop.name)}" loading="lazy">
      <span class="rarity-tag ${rarityClass(drop.rarity)}">${esc(drop.rarity)}</span>
    </div>
    <div class="drop-body">
      <strong>${esc(drop.name)}</strong>
      <span class="drop-anime">${esc(drop.anime || 'Unregistered archive')}</span>
      ${who}
    </div>
    <div class="drop-cta">${cta}</div>
  </article>`;
}

function renderDrops(options = {}) {
  const data = state.drops;
  if (!data || state.view !== 'drops') return;
  const feed = document.querySelector('#drop-feed');
  const prevTop = feed ? feed.scrollTop : 0;
  const prevHeight = feed ? feed.scrollHeight : 0;
  // If the player is watching the live tail (at / near the bottom), new drops
  // must snap fully into view so the CLAIM button is immediately reachable.
  const wasAtBottom = feed
    ? (feed.scrollHeight - feed.scrollTop - feed.clientHeight) <= 48
    : true;
  const firstRender = !state.dropsScrollInit;
  const drops = mergedDropList();
  const hasMore = dropsHasMore();

  $('#main').innerHTML = `
    <div class="stack drop-page">
      <div class="drop-head">
        <button class="btn btn-ghost" data-action="drops-back">${icon('chevron-left')} ARCADE</button>
        <div class="drop-head-copy">
          <p class="eyebrow">ARCADE // LIVE DROPS</p>
          <h2>Character Drops</h2>
        </div>
      </div>
      <div class="drop-feed" id="drop-feed">${hasMore
        ? '<button class="btn btn-ghost drop-older" data-action="drops-older">LOAD OLDER DROPS</button>'
        : ''}${drops.length
        ? drops.map((drop, index) => dropCard(drop, index)).join('')
        : '<div class="empty">No drops yet — the first one is falling shortly.</div>'}</div>
    </div>`;

  if (state.dropsSeen) drops.forEach((drop) => state.dropsSeen.add(drop.id));

  // First paint jumps to the live tail; while watching the tail, every new
  // drop/claim snaps back to the bottom. Scrolled-up readers keep their place.
  const newFeed = document.querySelector('#drop-feed');
  if (newFeed) {
    if (firstRender || (!options.anchor && wasAtBottom)) {
      newFeed.scrollTop = newFeed.scrollHeight;
      state.dropsScrollInit = true;
    } else if (options.anchor && feed) {
      const added = newFeed.scrollHeight - prevHeight;
      newFeed.scrollTop = prevTop + Math.max(0, added);
    } else {
      newFeed.scrollTop = prevTop;
    }
  }
  hydrateIcons($('#main'));
}

// Cheap per-second refresh that does not re-render the feed (keeps images from
// flickering): only countdown text and bars move.
function paintDropsClocks() {
  if (state.view !== 'drops' || !state.drops) return;
  const nowMs = serverNow();
  document.querySelectorAll('[data-countdown]').forEach((element) => {
    const left = Math.max(0, Number(element.dataset.countdown) - nowMs);
    element.textContent = `${Math.ceil(left / 1000)}s LEFT`;
  });
  document.querySelectorAll('[data-timer]').forEach((element) => {
    const expiresAt = Number(element.dataset.timer);
    const createdAt = Number(element.dataset.created || expiresAt - 10000);
    const span = Math.max(1, expiresAt - createdAt);
    element.style.width = `${Math.max(0, Math.min(100, ((expiresAt - nowMs) / span) * 100)).toFixed(1)}%`;
  });
}

async function claimDrop(dropId) {
  const card = document.querySelector(`.drop-card[data-drop="${dropId}"]`);
  const button = card?.querySelector('.drop-claim');
  if (button) { button.disabled = true; button.textContent = '…'; }
  try {
    const result = await api('/drops/claim', { method: 'POST', body: { dropId } });
    toast(`Claimed ${result.drop.name} [${result.drop.rarity}]!`, 'success');
    if (state.bootstrap) state.bootstrap.rosterCount = (state.bootstrap.rosterCount || 0) + 1;
  } catch (error) {
    toast(error.message, 'error');
  } finally {
    await refreshDrops();
  }
}

function renderWork() {
  const work = state.work;
  if (!work) return;
  const roster = state.roster.data?.roster || [];
  const quests = (work.quests || []).filter((row) => row.status === 'active' || row.status === 'complete');
  const idle = (work.idleWork || []).filter((row) => row.status === 'active' || row.status === 'complete');
  const questBusy = new Set(quests.filter((row) => row.status === 'active').map((row) => Number(row.characterId)));
  const idleBusy = new Set(idle.filter((row) => row.status === 'active').map((row) => Number(row.characterId)));
  const activeChars = roster.filter((row) => row.status === 'active' && !row.resting);
  const questActive = quests.filter((row) => row.status === 'active').length;
  const idleActive = idle.filter((row) => row.status === 'active').length;
  const diffOptions = Object.entries(work.calls || {}).map(([key, call]) => `<option value="${attr(key)}">${esc(key[0].toUpperCase() + key.slice(1))} - ${durLabel(call.duration)} - ${call.energy} ENERGY - ${currency(call.reward, 'yen')}</option>`).join('');
  const hourOptions = Object.entries(work.idle || {}).map(([hours, shift]) => `<option value="${attr(hours)}">${esc(String(hours))} hour${String(hours) === '1' ? '' : 's'} - ${shift.energy} ENERGY - ${currency(shift.yen, 'yen')}</option>`).join('');
  const questTasks = quests.length ? quests.map((task) => taskCard(task, 'quest')).join('') : '<div class="empty">No quests in the field.</div>';
  const idleTasks = idle.length ? idle.map((task) => taskCard(task, 'idle')).join('') : '<div class="empty">No idle shifts running.</div>';

  const pickbar = (kind) => activeChars.length
    ? `<div class="work-pickbar">
        <button type="button" class="btn btn-ghost work-pickbtn" data-action="work-open-picker" data-kind="${kind}">${icon('user')} PICK A CHARACTER</button>
        <div class="work-selected" id="work-${kind}-selected"><span class="muted">No character selected</span></div>
      </div>`
    : '<div class="empty">No active characters available.</div>';

  $('#main').innerHTML = `
    <div class="stack">
      <div><p class="eyebrow">OPERATIONS NETWORK // SERVER TIMERS</p><h2 style="font-size:28px;letter-spacing:-.055em">Work &amp; Quests</h2></div>
      <section class="panel work-sec">
        <div class="panel-head"><h3>Quests</h3><span class="chip">${questActive} ACTIVE</span></div>
        <div class="panel-body work-card">
          <form id="quest-form" class="stack" style="gap:14px">
            <div class="work-tools">
              <label class="field"><span>DIFFICULTY</span><select class="input" name="difficulty" id="quest-difficulty">${diffOptions}</select></label>
            </div>
            ${pickbar('quest')}
            <div class="work-readout">
              <div class="work-cell hi"><span>SUCCESS CHANCE</span><strong id="quest-chance">—</strong></div>
              <div class="work-cell"><span>REWARD</span><strong id="quest-reward">—</strong></div>
              <div class="work-cell"><span>ENERGY COST</span><strong id="quest-energy">—</strong></div>
              <div class="work-cell"><span>DURATION</span><strong id="quest-duration">—</strong></div>
            </div>
            <input type="hidden" name="rosterId" value="">
            <button class="btn btn-primary btn-block" type="submit"${activeChars.length ? '' : ' disabled'}>START QUEST</button>
          </form>
          <div class="task-list">${questTasks}</div>
        </div>
      </section>
      <section class="panel work-sec">
        <div class="panel-head"><h3>Idle Work</h3><span class="chip gold">${idleActive} ACTIVE</span></div>
        <div class="panel-body work-card">
          <form id="idle-form" class="stack" style="gap:14px">
            <div class="work-tools">
              <label class="field"><span>SHIFT LENGTH</span><select class="input" name="hours" id="idle-hours">${hourOptions}</select></label>
            </div>
            ${pickbar('idle')}
            <div class="work-readout">
              <div class="work-cell hi gold"><span>SHIFT REWARD</span><strong id="idle-reward">—</strong><em class="work-bonus" id="idle-bonus" hidden></em></div>
              <div class="work-cell"><span>ENERGY COST</span><strong id="idle-energy">—</strong></div>
              <div class="work-cell"><span>DURATION</span><strong id="idle-duration">—</strong></div>
              <div class="work-cell"><span>EXP GAIN</span><strong id="idle-exp">—</strong></div>
            </div>
            <input type="hidden" name="rosterId" value="">
            <button class="btn btn-gold btn-block" type="submit"${activeChars.length ? '' : ' disabled'}>START SHIFT</button>
          </form>
          <div class="task-list">${idleTasks}</div>
        </div>
      </section>
    </div>`;
  hydrateIcons($('#main'));
  syncQuestReadout();
  syncIdleReadout();
}

function taskCard(task, type) {
  const countdownEnd = task.endsAt || 0;
  const started = task.startedAt || 0;
  const progress = percent(serverNow() - started, countdownEnd - started);
  const ready = countdownEnd <= serverNow();
  return `<div class="task"><div class="task-top"><strong>${esc(String(task.name || (type === 'quest' ? 'Field Quest' : 'Idle Shift')).replace(/\s*\/\/\s*/g, ' - '))} - ${esc(task.characterName || '')}</strong><span>${ready ? 'READY' : `<data data-ends="${attr(countdownEnd)}">${clock(countdownEnd - serverNow())}</data>`}</span></div><p>${type === 'quest' ? `Success chance ${Math.round(task.successChance || 0)}%` : `Reward ${currency(task.rewardYen || 0, 'yen')}`} - ${esc(task.difficulty || durLabel(task.duration || 0))}</p><div class="progress ${type === 'idle' ? 'gold' : ''}"><span data-progress-start="${attr(started)}" data-progress-end="${attr(countdownEnd)}" style="width:${progress}%"></span></div><div class="task-foot"><span class="chip${ready ? '' : ' task-live'}">${ready ? 'REWARD AVAILABLE' : 'IN PROGRESS'}</span><button class="btn btn-xs ${ready ? 'btn-primary' : 'btn-ghost'}" data-action="${type === 'quest' ? 'claim-quest' : 'claim-idle'}" data-id="${attr(task.id)}" ${ready ? '' : 'disabled'}>${ready ? 'CLAIM' : 'RUNNING'}</button></div></div>`;
}

function durLabel(ms) {
  const mins = Math.round((Number(ms) || 0) / 60000);
  if (mins % 60 === 0) return `${mins / 60}h`;
  return `${mins}m`;
}

const WORK_TIER = { Common: 1, Rare: 2, Epic: 3, Legendary: 4 };

function workSelection(kind) {
  const hidden = $(`#${kind}-form input[name="rosterId"]`);
  return hidden && hidden.value ? { id: hidden.value, name: hidden.dataset.name || '', rarity: hidden.dataset.rarity || '', level: hidden.dataset.level || '' } : null;
}

function setWorkSelected(kind, tile) {
  const el = $(`#work-${kind}-selected`);
  if (!el) return;
  el.innerHTML = `<img class="work-selected-img" src="${attr(tile.img)}" alt="${attr(tile.name)}"><strong>${esc(tile.name)}</strong><span class="rarity-tag ${rarityClass(tile.rarity)}">${esc(tile.rarity)}</span><span class="work-selected-lv">LV.${esc(tile.level)}</span>`;
}

function workPickerMarkup(kind) {
  const roster = state.roster.data?.roster || [];
  const questBusy = new Set((state.work?.quests || []).filter((row) => row.status === 'active').map((row) => Number(row.characterId)));
  const idleBusy = new Set((state.work?.idleWork || []).filter((row) => row.status === 'active').map((row) => Number(row.characterId)));
  const activeChars = roster.filter((row) => row.status === 'active' && !row.resting);
  if (!activeChars.length) return '<div class="empty">No active characters available.</div>';
  const sel = workSelection(kind);
  const tiles = activeChars.map((row, index) => {
    const charId = Number(row.character?.id);
    const onQuest = questBusy.has(charId);
    const onIdle = idleBusy.has(charId);
    const busy = onQuest || onIdle;
    const name = row.character?.name || 'Character';
    return `<button type="button" class="work-tile${busy ? ' busy' : ''}${sel && String(sel.id) === String(row.id) ? ' picking-on' : ''}" data-action="work-pick-char" data-kind="${kind}" data-id="${attr(row.id)}" data-name="${attr(name.toLowerCase())}" data-label="${attr(name)}" data-rarity="${attr(row.rarity)}" data-level="${attr(row.level)}" data-img="${attr(safeImage(row.character?.image))}" style="--i:${index}"${busy ? ' disabled' : ''}>
      <span class="work-tile-art">
        <img src="${attr(safeImage(row.character?.image))}" alt="${attr(name)}" loading="lazy">
        <span class="rarity-tag ${rarityClass(row.rarity)}">${esc(row.rarity)}</span>
        ${busy ? `<span class="work-tile-busy${onIdle && !onQuest ? ' idle' : ''}">${onQuest ? 'ON QUEST' : 'ON IDLE'}</span>` : ''}
        <span class="work-tile-check">${icon('check')}</span>
      </span>
      <span class="work-tile-name">${esc(name)}</span>
      <span class="work-tile-meta">LV.${row.level} - ENERGY ${Math.round(row.energy)}</span>
    </button>`;
  }).join('');
  return `<div class="work-pick" id="work-${kind}-pick">${tiles}</div><p class="empty" id="work-${kind}-empty" style="display:none">No character matches that search.</p>`;
}

function openWorkPicker(kind) {
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead(`SELECT OPERATIVE // ${kind === 'quest' ? 'QUESTS' : 'IDLE WORK'}`, 'Pick a character')}
      <div class="work-search work-search-modal">${icon('search')}<input id="work-${kind}-search" type="search" placeholder="Search your roster…" autocomplete="off"></div>
      ${workPickerMarkup(kind)}
    </div>`, { wide: true });
  $(`#work-${kind}-search`)?.focus();
}

function syncQuestReadout() {
  const pick = workSelection('quest');
  const call = (state.work?.calls || {})[$('#quest-difficulty')?.value || 'easy'] || {};
  const chanceEl = $('#quest-chance');
  if (!chanceEl) return;
  if (pick) {
    const tier = WORK_TIER[pick.rarity] || 1;
    chanceEl.textContent = `${Math.max(20, Math.min(96, (call.chance || 0) + tier * 3))}%`;
    chanceEl.classList.remove('work-pop');
    void chanceEl.offsetWidth;
    chanceEl.classList.add('work-pop');
  } else {
    chanceEl.textContent = '—';
  }
  $('#quest-reward').textContent = currency(call.reward || 0, 'yen');
  $('#quest-energy').textContent = `${call.energy || 0} ENERGY`;
  $('#quest-duration').textContent = durLabel(call.duration);
  const submit = $('#quest-form button[type="submit"]');
  if (submit) submit.disabled = !pick;
}

function syncIdleReadout() {
  const pick = workSelection('idle');
  const shift = (state.work?.idle || {})[$('#idle-hours')?.value || '1'] || {};
  const rewardEl = $('#idle-reward');
  if (!rewardEl) return;
  // Higher-rarity characters earn a flat % bonus on top of the base shift
  // payout (server applies the same numbers when the shift starts).
  const bonusPct = pick ? Math.max(0, Number(state.work?.idleRarityBonus?.[pick.rarity]) || 0) : 0;
  const boost = (value) => Math.round((Number(value) || 0) * (1 + bonusPct / 100));
  rewardEl.textContent = currency(boost(shift.yen), 'yen');
  if (pick) {
    rewardEl.classList.remove('work-pop');
    void rewardEl.offsetWidth;
    rewardEl.classList.add('work-pop');
  }
  $('#idle-energy').textContent = `${shift.energy || 0} ENERGY`;
  $('#idle-duration').textContent = durLabel(shift.duration);
  $('#idle-exp').textContent = `+${boost(shift.exp)}`;
  // Keep the shift-length dropdown in sync so its labels match the boosted payout.
  const hoursSel = $('#idle-hours');
  if (hoursSel?.options?.length) {
    const base = state.work?.idle || {};
    [...hoursSel.options].forEach((opt) => {
      const optionShift = base[opt.value] || {};
      opt.textContent = `${opt.value} hour${String(opt.value) === '1' ? '' : 's'} - ${optionShift.energy || 0} ENERGY - ${currency(boost(optionShift.yen), 'yen')}`;
    });
  }
  const bonusEl = $('#idle-bonus');
  if (bonusEl) {
    const show = Boolean(pick && bonusPct > 0);
    bonusEl.hidden = !show;
    bonusEl.textContent = show ? `+${bonusPct}% ${String(pick.rarity).toUpperCase()} BONUS` : '';
  }
  const submit = $('#idle-form button[type="submit"]');
  if (submit) submit.disabled = !pick;
}

function clearModalTimers() {
  for (const timer of state.modalTimers) clearInterval(timer);
  for (const timer of state.modalTimeouts) clearTimeout(timer);
  state.modalTimers = [];
  state.modalTimeouts = [];
}

function openModal(content, options = {}) {
  const root = $('#modal-root');
  if (!root) return;
  clearModalTimers();
  root.innerHTML = `<div class="modal-backdrop"><div class="modal ${options.wide ? 'modal-wide' : ''} ${options.className || ''}" role="dialog" aria-modal="true">${content}</div></div>`;
  document.body.classList.add('modal-open');
  const backdrop = $('.modal-backdrop', root);
  backdrop?.addEventListener('click', (event) => {
    if (event.target === backdrop) closeModal();
  });
  hydrateIcons(root);
  $('.modal-close', root)?.addEventListener('click', closeModal);
}

function closeModal() {
  clearModalTimers();
  const root = $('#modal-root');
  if (root) root.innerHTML = '';
  document.body.classList.remove('modal-open');
}

// In-game confirm dialog. Sits on top of whatever is already open (a character
// sheet, a collection manager) so cancelling puts the player right back where
// they were instead of nuking the modal behind it.
function confirmDialog(message, options = {}) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    if (!root) { resolve(false); return; }
    let settled = false;
    const overlay = document.createElement('div');
    overlay.className = `confirm-overlay${options.danger ? ' is-danger' : ''}`;
    overlay.innerHTML = `
      <div class="confirm-card" role="alertdialog" aria-modal="true" aria-label="${attr(options.title || 'Confirm')}">
        <span class="confirm-glyph">${icon(options.icon || (options.danger ? 'alert' : 'yen'))}</span>
        <p class="eyebrow">${esc(options.eyebrow || 'CONFIRM ACTION')}</p>
        <h3>${esc(options.title || 'Are you sure?')}</h3>
        <p class="confirm-msg">${esc(message)}</p>
        ${options.detail ? `<div class="confirm-detail">${esc(options.detail)}</div>` : ''}
        <div class="confirm-actions">
          <button class="btn btn-ghost" type="button" data-confirm="0">${icon('x')} ${esc(options.cancelLabel || 'CANCEL')}</button>
          <button class="btn ${options.danger ? 'btn-danger' : 'btn-primary'}" type="button" data-confirm="1">${icon('check')} ${esc(options.confirmLabel || 'CONFIRM')}</button>
        </div>
      </div>`;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }
    };
    root.appendChild(overlay);
    hydrateIcons(overlay);
    overlay.querySelectorAll('[data-confirm]').forEach((button) => {
      button.addEventListener('click', () => finish(button.dataset.confirm === '1'));
    });
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) finish(false);
    });
    document.addEventListener('keydown', onKey, true);
    overlay.querySelector('[data-confirm="1"]')?.focus();
  });
}

// In-game action popup: a receipt-style confirmation that sits on top of any
// open modal and waits for acknowledgement. Used for wallet actions so the
// player sees exactly what they gained and what it cost, the moment it lands.
function showActionPopup(options = {}) {
  const root = $('#modal-root');
  if (!root) return;
  const rows = (options.rows || []).map((row) => `
    <div class="popup-row${row.tone ? ` is-${row.tone}` : ''}">
      <span>${esc(row.label)}</span>
      <strong>${esc(row.value)}</strong>
    </div>`).join('');
  const overlay = document.createElement('div');
  overlay.className = `confirm-overlay action-popup${options.tone ? ` ${options.tone}` : ''}`;
  overlay.innerHTML = `
    <div class="confirm-card" role="alertdialog" aria-modal="true" aria-label="${attr(options.title || 'Done')}">
      <span class="confirm-glyph">${icon(options.icon || 'check')}</span>
      <p class="eyebrow">${esc(options.eyebrow || 'TRANSACTION COMPLETE')}</p>
      <h3>${esc(options.title || 'Done')}</h3>
      ${options.message ? `<p class="confirm-msg">${esc(options.message)}</p>` : ''}
      ${rows ? `<div class="popup-rows">${rows}</div>` : ''}
      <div class="confirm-actions">
        <button class="btn btn-primary" type="button" data-popup-ok>${icon('check')} ${esc(options.okLabel || 'GOT IT')}</button>
      </div>
    </div>`;

  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey, true);
    overlay.remove();
    if (typeof options.onClose === 'function') options.onClose();
  };
  const onKey = (event) => {
    if (event.key === 'Escape' || event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  };

  root.appendChild(overlay);
  hydrateIcons(overlay);
  overlay.querySelector('[data-popup-ok]')?.addEventListener('click', close);
  overlay.addEventListener('click', (event) => { if (event.target === overlay) close(); });
  document.addEventListener('keydown', onKey, true);
  overlay.querySelector('[data-popup-ok]')?.focus();
}

function showExchangePopup(mode, amount, data = {}) {
  const user = data.user || state.user || {};
  const bought = mode !== 'sell';
  const ken = Math.max(0, Math.trunc(Number(data.ken) || Number(amount) || 0));
  const yen = Math.max(0, Math.trunc(bought ? (Number(data.cost) || ken * 100000) : (Number(data.yen) || ken * 100000)));
  showActionPopup({
    eyebrow: 'EXCHANGE COMPLETE',
    title: bought ? 'KEN ACQUIRED' : 'YEN ACQUIRED',
    icon: bought ? 'summon' : 'yen',
    tone: 'is-win',
    message: bought
      ? `${num(ken)} Ken routed to your wallet at 100,000 Yen each.`
      : `${num(ken)} Ken converted back into Yen at 100,000 Yen each.`,
    rows: [
      { label: bought ? 'KEN RECEIVED' : 'YEN RECEIVED', value: bought ? `+${num(ken)} KEN` : `+${currencyExact(yen, 'yen')}`, tone: 'good' },
      { label: bought ? 'YEN SPENT' : 'KEN SPENT', value: bought ? `-${currencyExact(yen, 'yen')}` : `-${num(ken)} KEN`, tone: 'bad' },
      { label: 'YEN BALANCE', value: currencyExact(user.yen, 'yen') },
      { label: 'KEN BALANCE', value: currencyExact(user.ken, 'ken') }
    ],
    okLabel: 'CLOSE'
  });
}

// Repaint the profile wallet + exchange readout in place, so the modal never
// has to close and reopen after a trade.
function paintAccountWallet() {
  const user = state.user;
  if (!user || !$('.pf-wallet')) return;
  const yen = $('#pf-wallet-yen');
  const ken = $('#pf-wallet-ken');
  const total = $('#pf-wallet-total');
  if (yen) yen.textContent = currencyExact(user.yen, 'yen');
  if (ken) ken.textContent = currencyExact(user.ken, 'ken');
  if (total) total.textContent = currency(user.yen + user.ken * 100000, 'yen');
  syncExchangeReadout();
}

// Re-render the current view without the "LOADING COLLECTION" flash and
// without losing scroll. Used after actions that change what the page shows
// (like an exchange gating the summon buttons) but shouldn't feel like a jump.
async function softRefreshCurrent() {
  if (!state.token || !state.view) return;
  const scroll = window.scrollY;
  const request = ++state.viewRequest;
  try {
    await renderView(state.view, request);
  } catch (_) {
    return;
  }
  window.scrollTo({ top: scroll });
}

function modalHead(eyebrow, title, extra = '') {
  return `<div class="modal-head"><div><p class="eyebrow">${eyebrow}</p><h2>${title}</h2></div>${extra}</div>`;
}

// Swap modal content WITHOUT replaying the open animation (prevents close/reopen flicker).
// The backdrop element persists, so its original click handler stays valid.
function setModalContent(content, options = {}) {
  const root = $('#modal-root');
  const box = root ? root.querySelector('.modal') : null;
  if (!box) return openModal(content, options);
  clearModalTimers();
  box.innerHTML = content;
  box.className = `modal ${options.wide ? 'modal-wide' : ''} ${options.className || ''}`.trim();
  hydrateIcons(root);
  box.querySelector('.modal-close')?.addEventListener('click', closeModal);
}

async function openCharacter(id, options = {}) {
  try {
    const character = await api(`/characters/${id}`);
    const art = safeImage(character.image);
    const row = options.rosterRow || null;
    const levelCost = row ? 1500 * row.level : 0;
    openModal(`
      <button class="modal-close" aria-label="Close">${icon('x')}</button>
      <div class="char-hero">
        <img class="char-hero-bg" src="${attr(art)}" alt="" aria-hidden="true">
        <img class="char-hero-img" src="${attr(art)}" alt="${attr(character.name)}">
        <div class="char-hero-veil" aria-hidden="true"></div>
        <div class="char-hero-tags">
          <span class="rarity-tag ${rarityClass(character.rarity)}">${esc(character.rarity)}</span>
          ${row ? `<span class="chip cyan">LV.${esc(row.level)} // ${num(row.power)} CP</span>` : ''}
          <span class="chip">${esc(character.roleLabel || 'ARCHIVE ENTRY')}</span>
          <span class="chip">#${esc(character.id)}</span>
        </div>
      </div>
      <div class="modal-body char-detail">
        <p class="eyebrow">${esc(character.animeTitle || 'Unregistered archive')}${character.animeType === 'MANGA' ? ' // MANGA SOURCE' : ''}</p>
        <h2 class="char-title">${esc(character.name)}</h2>
        ${row ? `
        <div class="roster-hero-card">
          <div class="roster-hero-level"><span>LEVEL</span><strong>${esc(row.level)}</strong></div>
          <div class="roster-hero-stat"><span>HUNGER</span><b class="${row.hunger < 20 ? 'red' : row.hunger < 55 ? 'gold' : ''}">${Math.round(row.hunger)}%</b></div>
          <div class="roster-hero-stat"><span>ENERGY</span><b class="${row.energy < 20 ? 'red' : row.energy < 55 ? 'gold' : ''}">${Math.round(row.energy)}%</b></div>
          <div class="roster-hero-stat"><span>TRUST</span><b class="${row.trust < 25 ? 'red' : row.trust < 55 ? 'gold' : ''}">${Math.round(row.trust)}%</b></div>
        </div>
        <div class="exp-bar-wrap">
          <div class="row-between"><span class="eyebrow">EXPERIENCE</span><span class="mono">${num(row.exp)} / ${num(row.expNeeded)}</span></div>
          <div class="progress purple"><span style="width:${row.expPercent}%"></span></div>
        </div>
        <button class="btn btn-gold levelup-btn" data-action="roster-levelup" data-id="${attr(row.id)}" ${row.level >= 100 ? 'disabled' : ''}>
          ${icon('bolt')} ${row.level >= 100 ? 'MAX LEVEL' : `LEVEL UP TO ${esc(row.level + 1)} — ${currencyExact(levelCost, 'yen')}`}
        </button>` : ''}
        <div class="kv-grid kv-hero"><div class="kv"><span>FAVOURITES</span><strong>${num(character.favourites)}</strong></div><div class="kv"><span>OWNED COPIES</span><strong>${num(character.owned)}</strong></div><div class="kv"><span>APPEARANCES</span><strong>${num(character.appearances.length)}</strong></div></div>
        ${character.description ? `<div class="char-desc"><p class="eyebrow">PROFILE</p><p>${esc(character.description)}</p></div>` : ''}
        <div class="modal-section"><div class="row-between"><h3>Appearances</h3><span class="chip">${character.appearances.length}</span></div><div class="appearance-list">${character.appearances.slice(0, 18).map((item) => `<div class="appearance"><span>${esc(item.title)}</span><span>${esc(item.role)}</span></div>`).join('') || '<p>No appearances recorded.</p>'}</div></div>
        <div class="modal-actions">
          ${options.hideWish ? '' : `<button class="wish-btn${character.wishlisted ? ' on' : ''}" data-action="wishlist-toggle" data-id="${attr(character.id)}" data-refresh-character="1">
            <span class="wish-btn-orb">${icon('heart')}</span>
            <span class="wish-btn-label">${character.wishlisted ? 'ON YOUR WISHLIST' : 'ADD TO WISHLIST'}</span>
            <span class="wish-btn-shine" aria-hidden="true"></span>
          </button>`}
          <button class="btn btn-primary btn-block" data-action="close-modal">CLOSE</button>
        </div>
      </div>`, { wide: true, className: 'modal-char' });
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function openAccount() {
  const user = state.user;
  if (!user) return;
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body pf-modal">
      ${modalHead('SESSION // SECURE CHANNEL', 'Player profile')}
      <div class="pf-hero pf-anim">
        <div class="pf-hero-glow" aria-hidden="true"></div>
        <span class="avatar pf-avatar">${esc(initials(user.displayName))}</span>
        <div class="pf-hero-copy">
          <h3>${esc(user.displayName)}</h3>
          <p class="mono">@${esc(user.username)}</p>
          <div class="pf-tags">
            <span class="chip cyan">LV.${esc(user.level)}</span>
            <span class="chip">${esc(user.rosterSlots)} SLOTS</span>
            <span class="chip gold">JOINED ${new Date(user.createdAt).toLocaleDateString()}</span>
          </div>
        </div>
      </div>

      <div class="pf-wallet">
        <div class="pf-wallet-cell yen pf-anim" style="--i:1"><span>YEN</span><strong id="pf-wallet-yen">${currencyExact(user.yen, 'yen')}</strong></div>
        <div class="pf-wallet-cell ken pf-anim" style="--i:2"><span>KEN</span><strong id="pf-wallet-ken">${currencyExact(user.ken, 'ken')}</strong></div>
        <div class="pf-wallet-cell total pf-anim" style="--i:3"><span>NET WORTH</span><strong id="pf-wallet-total">${currency(user.yen + user.ken * 100000, 'yen')}</strong></div>
      </div>

      <div class="modal-section pf-anim" style="--i:5">
        <p class="eyebrow">KEN EXCHANGE</p>
        <form id="exchange-form" class="stack" style="gap:10px">
          <div class="form-row">
            <label class="field"><span>ACTION</span>
              <select class="input" name="mode">
                <option value="buy">BUY KEN — 100,000 ¥ EACH</option>
                <option value="sell">SELL KEN — 100,000 ¥ EACH</option>
              </select>
            </label>
            <label class="field"><span>KEN AMOUNT</span>
              <input class="input" name="amount" id="exchange-amount" type="number" min="1" step="1" value="1" required>
            </label>
          </div>
          <div class="pf-exchange-readout" id="exchange-readout"></div>
          <button class="btn btn-primary btn-block" type="submit" id="exchange-submit">${icon('refresh')} EXCHANGE NOW</button>
        </form>
      </div>

      <div class="modal-section pf-anim" style="--i:6">
        <div class="pf-players-head"><p class="eyebrow">NETWORK RANKINGS</p><span class="chip">RATING</span></div>
        <div class="pf-players" id="pf-players"><div class="empty">Loading network…</div></div>
      </div>

      <p class="pf-note">Session tokens live in memory only. Closing or refreshing this tab requires a fresh sign-in.</p>
      <div class="modal-actions"><button class="btn btn-ghost" data-action="close-modal">STAY LINKED</button><button class="btn btn-danger" data-action="logout">${icon('logout')} SIGN OUT</button></div>
    </div>`, { className: 'pf-modal-box' });

  syncExchangeReadout();
  loadAccountPlayers();
}

function exchangeMode() {
  return $('#exchange-form select[name="mode"]')?.value === 'sell' ? 'sell' : 'buy';
}

function syncExchangeReadout() {
  const box = $('#exchange-readout');
  if (!box) return;
  const mode = exchangeMode();
  const amount = Math.max(0, Math.trunc(Number($('#exchange-amount')?.value || 0)));
  const rate = 100000;
  const total = amount * rate;
  const wallet = mode === 'buy' ? Number(state.user?.yen || 0) : Number(state.user?.ken || 0);
  const afford = amount > 0 && (mode === 'buy' ? total <= wallet : amount <= wallet);
  box.innerHTML = `
    <div class="pf-readout-row"><span>YOU GET</span><strong>${mode === 'buy' ? `${num(amount)} KEN` : `${currency(total, 'yen')} YEN`}</strong></div>
    <div class="pf-readout-row"><span>IT COSTS</span><strong class="${afford ? 'good' : 'bad'}">${mode === 'buy' ? `${currency(total, 'yen')} YEN` : `${num(amount)} KEN`}</strong></div>
    <div class="pf-readout-row"><span>YOUR ${mode === 'buy' ? 'YEN' : 'KEN'}</span><strong>${mode === 'buy' ? currency(wallet, 'yen') : `${num(wallet)} KEN`}</strong></div>
    ${amount <= 0 ? '<div class="pf-readout-hint">Enter how much Ken you want.</div>' : (afford ? '<div class="pf-readout-hint">Rate: 1 KEN = 100,000 Yen.</div>' : `<div class="pf-readout-hint bad">Not enough ${mode === 'buy' ? 'Yen' : 'Ken'} for that amount.</div>`)}`;
  const submit = $('#exchange-submit');
  if (submit) submit.disabled = !afford;
}

async function loadAccountPlayers() {
  const box = $('#pf-players');
  if (!box) return;
  try {
    const data = await api('/players');
    const players = data.players || [];
    if (!$('#pf-players')) return;
    $('#pf-players').innerHTML = players.length ? players.map((player, index) => `
      <div class="pf-player${player.isSelf ? ' self' : ''}" style="--i:${index}">
        <b class="pf-rank ${index < 3 ? 'top' : ''}">${player.rank}</b>
        <span class="avatar pf-player-avatar">${esc(initials(player.displayName))}</span>
        <div class="pf-player-id">
          <strong>${esc(player.displayName)}</strong>
          <span>@${esc(player.username)} // ${num(player.rosterCount)} CHARS</span>
        </div>
        <div class="pf-player-money">
          <span class="yen">${currencyExact(player.yen, 'yen')}</span>
          <span class="ken">${currencyExact(player.ken, 'ken')}</span>
        </div>
        <div class="pf-player-rating">${num(player.rating)}</div>
      </div>`).join('') : '<div class="empty">No other players yet.</div>';
  } catch (error) {
    if ($('#pf-players')) $('#pf-players').innerHTML = `<div class="empty">${esc(error.message)}</div>`;
  }
}

async function openNotifications() {
  try {
    const data = await api('/activity');
    await api('/notifications/read', { method: 'POST' }).catch(() => {});
    const notifications = data.notifications.map((item) => ({ ...item, read: 1 }));
    state.bootstrap = { ...(state.bootstrap || {}), notifications };
    updateChrome();
    openModal(`
      <button class="modal-close" aria-label="Close">${icon('x')}</button>
      <div class="modal-body">
        ${modalHead('LIVE TELEMETRY', 'Notifications', `<span class="chip">${data.notifications.length}</span>`)}
        <div class="notice-list">${data.notifications.length ? data.notifications.map((item) => `<div class="notice"><strong>${esc(item.message)}</strong><span>${timeAgo(item.created_at)} // ${esc(item.kind || 'system')}</span></div>`).join('') : '<div class="empty">No notifications yet.</div>'}</div>
      </div>`);
  } catch (error) {
    toast(error.message, 'error');
  }
}

function importRowHtml(item, index) {
  const title = item.title_english || item.title_romaji || item.title_native || `Anime #${item.id}`;
  const sub = item.title_romaji && item.title_romaji !== title
    ? item.title_romaji
    : (item.title_native && item.title_native !== title ? item.title_native : '');
  const statusLabel = { FINISHED: 'COMPLETE', RELEASING: 'AIRING', NOT_YET_RELEASED: 'UPCOMING', CANCELLED: 'CANCELLED' }[item.status] || 'TBA';
  const statusClass = item.status === 'FINISHED' ? 'green' : item.status === 'RELEASING' ? 'cyan' : '';
  return `<div class="anime-row" style="--i:${index}">
    <img src="${attr(safeImage(item.cover_medium || item.cover_large))}" alt="" loading="lazy">
    <div class="anime-row-copy">
      <strong>${esc(title)}</strong>
      ${sub ? `<span>${esc(sub)}</span>` : ''}
      <div class="anime-row-tags"><span class="chip anime-status ${statusClass}">${statusLabel}</span><span class="chip">${num(item.characters)} CHARS</span><span class="chip">ID ${num(item.id)}</span>${item.average_score ? `<span class="chip gold">${num(item.average_score)}% SCORE</span>` : ''}</div>
    </div>
    <span class="anime-row-mark">${icon('check')}<small>IN ARCHIVE</small></span>
  </div>`;
}

function openImport() {
  if (state.importJob) return openImportProgress();
  const s = state.import;
  s.q = '';
  s.page = 1;
  s.rows = [];
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body import-lib">
      <div class="modal-head">
        <div><p class="eyebrow">ANILIST ARCHIVE // LOCAL DATABASE</p><h2>Anime database</h2><p id="import-count">${s.total ? `${num(s.total)} titles indexed` : 'Loading archive…'}</p></div>
        <button class="btn btn-gold" data-action="import-add">${icon('plus')} ADD ANILIST ID</button>
      </div>
      <form class="search-bar import-search" id="import-search-form">
        ${icon('search')}
        <input id="import-search-input" name="q" value="${attr(s.q)}" placeholder="Search a title, cast member or AniList media ID…" autocomplete="off">
        ${s.q ? `<button type="button" class="search-clear" data-action="import-clear" aria-label="Clear search">${icon('x')}</button>` : ''}
        <button class="btn btn-primary btn-sm" type="submit">SEARCH</button>
      </form>
      <div class="import-list" id="import-list">${Array.from({ length: 5 }, () => '<div class="anime-row skeleton"><span class="skeleton-art"></span><div class="anime-row-copy"><span class="skeleton-line"></span><span class="skeleton-line short"></span></div></div>').join('')}</div>
      <div class="import-foot" id="import-foot"><span class="import-loading">QUERYING ARCHIVE…</span></div>
    </div>`, { wide: true, className: 'modal-import' });
  loadImportList(true);
}

async function loadImportList(reset = false) {
  const s = state.import;
  if (reset) { s.page = 1; s.rows = []; }
  const foot = $('#import-foot');
  if (foot) foot.innerHTML = '<span class="import-loading">QUERYING ARCHIVE…</span>';
  try {
    const data = await api(`/anime?q=${encodeURIComponent(s.q)}&page=${s.page}&limit=30`);
    s.rows = reset ? data.anime : s.rows.concat(data.anime);
    s.total = data.total;
    s.pages = data.pages;
    renderImportList();
  } catch (error) {
    const target = $('#import-foot');
    if (target) target.innerHTML = `<span class="import-loading">${esc(error.message)}</span>`;
  }
}

function renderImportList() {
  const s = state.import;
  const count = $('#import-count');
  if (count) count.textContent = `${num(s.total)} titles indexed`;
  const list = $('#import-list');
  if (!list) return;
  list.innerHTML = s.rows.length
    ? s.rows.map(importRowHtml).join('')
    : `<div class="empty"><strong>No anime found in the archive.</strong>It is not in the database yet — add it with its AniList media ID.<div style="margin-top:14px"><button class="btn btn-gold btn-sm" data-action="import-add">${icon('plus')} ADD ANILIST ID</button></div></div>`;
  const foot = $('#import-foot');
  if (!foot) return;
  if (!s.rows.length) {
    foot.innerHTML = '';
    return;
  }
  foot.innerHTML = s.rows.length >= s.total
    ? `<span class="import-end">END OF ARCHIVE // ${num(s.total)} TITLES</span>`
    : `<button class="btn btn-ghost btn-sm" data-action="import-more">LOAD MORE // ${num(s.total - s.rows.length)} LEFT</button>`;
}

function importAddFormHtml() {
  const tab = state.importTab === 'id' ? 'id' : 'name';
  const scope = anilistScope();
  return `
    ${modalHead('ANILIST SYNC // ON DEMAND', 'Add a title')}
    <div class="import-signal" aria-hidden="true"><span></span><span></span><span></span></div>
    <p class="import-add-copy">Search the AniList catalogue by name — anime and manga both — or paste a media ID directly. Preview first, then sync the title and its full cast in one click.</p>
    <div class="import-tabs">
      <button type="button" class="import-tab ${tab === 'name' ? 'active' : ''}" data-action="import-tab" data-tab="name">${icon('search')} SEARCH BY NAME</button>
      <button type="button" class="import-tab ${tab === 'id' ? 'active' : ''}" data-action="import-tab" data-tab="id">${icon('layers')} MEDIA ID</button>
    </div>
    <div class="anilist-scope" role="group" aria-label="Anime or manga">
      <button type="button" class="import-tab ${scope === 'ALL' ? 'active' : ''}" data-action="anilist-type" data-type="ALL" aria-pressed="${scope === 'ALL'}">ALL</button>
      <button type="button" class="import-tab ${scope === 'ANIME' ? 'active' : ''}" data-action="anilist-type" data-type="ANIME" aria-pressed="${scope === 'ANIME'}">ANIME</button>
      <button type="button" class="import-tab ${scope === 'MANGA' ? 'active' : ''}" data-action="anilist-type" data-type="MANGA" aria-pressed="${scope === 'MANGA'}">MANGA</button>
    </div>
    <form id="anilist-search-form" class="stack ${tab === 'name' ? '' : 'hidden'}" style="margin-top:14px">
      <label class="field"><span>TITLE NAME</span><input class="input" id="anilist-search-input" name="q" value="${attr(state.anilistSearch?.q || '')}" placeholder="e.g. Frieren, Berserk, Bocchi the Rock" autocomplete="off" minlength="2" required></label>
      <button class="btn btn-primary btn-block" type="submit">${icon('search')} SEARCH ANILIST</button>
    </form>
    <form id="anilist-form" class="stack ${tab === 'id' ? '' : 'hidden'}" style="margin-top:14px">
      <label class="field"><span>ANILIST MEDIA ID</span><input class="input" name="mediaId" type="number" min="1" required placeholder="e.g. 21 for anime, 30002 for manga" inputmode="numeric"></label>
      <button class="btn btn-primary btn-block" type="submit">${icon('search')} LOOK UP MEDIA</button>
    </form>
    <div class="anilist-results" id="anilist-results">${anilistResultsHtml()}</div>
    <p class="muted import-hint">Name search covers anime and manga — TV to one-shots, 18+ titles included. Manga arrive with their cast, cover and chapter count. One import per minute.</p>
    <div class="modal-actions"><button class="btn btn-ghost btn-block" data-action="import-open">${icon('layers')} BACK TO DATABASE</button></div>`;
}

function anilistResultMeta(item) {
  return [
    item.format,
    item.seasonYear,
    item.episodes ? `${item.episodes} EPS` : '',
    item.chapters ? `${item.chapters} CH` : '',
    item.volumes ? `${item.volumes} VOL` : '',
    item.averageScore ? `${item.averageScore}% SCORE` : ''
  ].filter(Boolean).join(' · ') || (item.mediaType === 'MANGA' ? 'MANGA' : 'ANIME');
}

function anilistResultsHtml() {
  const search = state.anilistSearch || {};
  if (search.busy) return `<div class="anilist-loading"><span class="anilist-spin"></span> SEARCHING ANILIST…</div>`;
  if (!search.q) return `<div class="anilist-empty">${icon('search')} Type a name and hit search — anime and manga both come back.</div>`;
  if (!search.results?.length) return `<div class="anilist-empty">No matches for “${esc(search.q)}”. Try another spelling${search.type && search.type !== 'ALL' ? `, or switch to ${search.type === 'MANGA' ? 'ALL' : 'MANGA'}` : ''}.</div>`;
  return search.results.map((item) => `<button type="button" class="anilist-result" data-action="anilist-pick" data-id="${attr(item.id)}">
    <span class="anilist-result-cover">${item.cover ? `<img src="${attr(item.cover)}" alt="" loading="lazy">` : icon('layers')}</span>
    <span class="anilist-result-copy">
      <strong>${esc(item.title)}</strong>
      <small>${esc(anilistResultMeta(item))}</small>
      <span class="anilist-result-tags">${item.mediaType === 'MANGA' ? '<span class="chip purple">MANGA</span>' : ''}${item.isAdult ? '<span class="chip red">18+</span>' : ''}${item.inArchive ? '<span class="chip gold">IN ARCHIVE</span>' : '<span class="chip">NEW SIGNAL</span>'}</span>
    </span>
    <span class="anilist-result-go">${icon('chevron-right')}</span>
  </button>`).join('');
}

function renderImportAddBody() {
  const body = $('#import-add-body');
  if (!body) return;
  body.innerHTML = importAddFormHtml();
  hydrateIcons(body);
}

function anilistScope() {
  return ['ANIME', 'MANGA'].includes(state.anilistSearch?.type) ? state.anilistSearch.type : 'ALL';
}

async function runAnilistSearch(rawQuery) {
  const query = String(rawQuery || '').trim();
  if (query.length < 2) {
    toast('Type at least 2 characters.', 'error');
    return;
  }
  const type = anilistScope();
  const submit = $('#anilist-search-form button[type="submit"]');
  if (submit) submit.disabled = true;
  state.anilistSearch = { q: query, type, results: [], busy: true };
  const box = $('#anilist-results');
  if (box) box.innerHTML = anilistResultsHtml();
  try {
    const data = await api(`/anilist/search?q=${encodeURIComponent(query)}&type=${type}`);
    state.anilistSearch = { q: query, type, results: data.results || [], busy: false };
  } catch (error) {
    state.anilistSearch = { q: query, type, results: [], busy: false };
    toast(error.message, 'error');
  }
  if (submit) submit.disabled = false;
  const fresh = $('#anilist-results');
  if (fresh) {
    fresh.innerHTML = anilistResultsHtml();
    hydrateIcons(fresh);
  }
}

function importPreviewHtml(media) {
  const statusLabel = { FINISHED: 'COMPLETE', RELEASING: 'AIRING', NOT_YET_RELEASED: 'UPCOMING', CANCELLED: 'CANCELLED' }[media.status] || 'TBA';
  const statusClass = media.status === 'FINISHED' ? 'green' : media.status === 'RELEASING' ? 'cyan' : '';
  const isManga = media.mediaType === 'MANGA';
  return `
    ${modalHead(`ANILIST PREVIEW // MEDIA #${num(media.id)}`, 'Confirm title')}
    <div class="import-preview">
      <img src="${attr(safeImage(media.cover))}" alt="">
      <div class="import-preview-copy">
        <strong>${esc(media.title)}</strong>
        <div class="anime-row-tags">
          <span class="chip ${isManga ? 'purple' : ''}">${isManga ? 'MANGA' : 'ANIME'}</span>
          ${media.format ? `<span class="chip">${esc(media.format)}</span>` : ''}
          <span class="chip">ID ${num(media.id)}</span>
          <span class="chip anime-status ${statusClass}">${statusLabel}</span>
          ${media.isAdult ? '<span class="chip red">18+ VERIFIED</span>' : ''}
          ${media.episodes ? `<span class="chip">${num(media.episodes)} EPS</span>` : ''}
          ${media.chapters ? `<span class="chip">${num(media.chapters)} CH</span>` : ''}
          ${media.volumes ? `<span class="chip">${num(media.volumes)} VOL</span>` : ''}
          ${media.seasonYear ? `<span class="chip">${num(media.seasonYear)}</span>` : ''}
          ${media.inArchive ? `<span class="chip gold">IN ARCHIVE // WILL REFRESH</span>` : `<span class="chip">NOT IN DATABASE</span>`}
        </div>
      </div>
    </div>
    <p class="import-add-copy">This pulls the ${isManga ? 'manga' : 'anime'}, its cover and every character into the database — searchable and summonable right after.</p>
    <form id="anilist-import-form" class="stack" style="margin-top:16px">
      <input type="hidden" name="mediaId" value="${attr(media.id)}">
      <button class="btn btn-primary btn-block" type="submit">${icon('plus')} ${media.inArchive ? 'REFRESH &amp; SYNC' : 'ADD &amp; SYNC ARCHIVE'}</button>
    </form>
    <div class="modal-actions"><button class="btn btn-ghost btn-block" data-action="import-add">${icon('refresh')} BACK TO SEARCH</button></div>`;
}

function importProgressHtml(job) {
  return `
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body import-progress-body">
      <div class="import-signal" aria-hidden="true"><span></span><span></span><span></span></div>
      <p class="eyebrow">SYNC IN PROGRESS // MEDIA #${num(job.mediaId)}</p>
      <h2 id="import-progress-phase">STARTING SYNC…</h2>
      ${job.title ? `<p class="import-progress-title">${esc(job.title)}</p>` : ''}
      <div class="import-progress-track"><div class="import-progress-fill" id="import-progress-fill" style="width:6%"></div></div>
      <div class="import-progress-meta"><span id="import-progress-detail">CONTACTING ANILIST…</span></div>
      <p class="import-hint">You can close this popup — the sync keeps running in the background.</p>
      <div class="modal-actions"><button class="btn btn-ghost btn-block" data-action="close-modal">${icon('x')} KEEP WORKING IN BACKGROUND</button></div>
    </div>`;
}

function importPercent(progress) {
  if (!progress) return null;
  if (progress.phase === 'done') return 100;
  if (progress.phase === 'error') return 100;
  if (progress.phase === 'indexing') return 92;
  if (progress.phase === 'characters') return progress.pages ? 14 + Math.round(74 * (progress.page / progress.pages)) : 40;
  if (progress.phase === 'media') return 8;
  return null;
}

function importPhaseLabel(progress) {
  if (!progress) return 'SYNCING…';
  return {
    media: 'CONTACTING ANILIST…',
    characters: 'PULLING CHARACTERS…',
    indexing: 'INDEXING ARCHIVE…',
    done: 'FINALIZING…',
    error: 'SYNC FAILED'
  }[progress.phase] || 'SYNCING…';
}

function importPhaseDetail(progress) {
  if (!progress) return '';
  if (progress.phase === 'characters') return `PAGE ${progress.page} / ${progress.pages}`;
  if (progress.phase === 'done') return 'COMPLETE';
  if (progress.phase === 'error') return progress.error || 'FAILED';
  return '';
}

function paintImportProgress() {
  const fill = $('#import-progress-fill');
  if (!fill) return;
  const percentValue = importPercent(state.importProgress);
  if (percentValue === null) {
    fill.classList.add('indeterminate');
    fill.style.width = '';
  } else {
    fill.classList.remove('indeterminate');
    fill.style.width = `${percentValue}%`;
  }
  const phase = $('#import-progress-phase');
  if (phase) phase.textContent = importPhaseLabel(state.importProgress);
  const detail = $('#import-progress-detail');
  if (detail) detail.textContent = importPhaseDetail(state.importProgress);
}

function startImportPoll() {
  if (state.importPoll) return;
  state.importPoll = setInterval(async () => {
    if (!state.importJob) return stopImportPoll();
    try {
      state.importProgress = await api('/anilist/import/progress');
    } catch (_) {
      state.importProgress = null;
    }
    paintImportProgress();
  }, 700);
}

function stopImportPoll() {
  if (state.importPoll) {
    clearInterval(state.importPoll);
    state.importPoll = null;
  }
}

function openImportProgress() {
  if (!state.importJob) return openImport();
  openModal(importProgressHtml(state.importJob), { className: 'modal-import-progress' });
  paintImportProgress();
  startImportPoll();
}

function startImport(mediaId, title = '') {
  state.importJob = { mediaId: Number(mediaId), title, startedAt: Date.now() };
  state.importProgress = null;
  openImportProgress();
  startImportPoll();
  api('/anilist/import', { method: 'POST', body: { mediaId: Number(mediaId) } })
    .then(async (data) => {
      state.importJob = null;
      state.importProgress = null;
      stopImportPoll();
      toast(`Completed: ${data.title} — ${data.characters} characters synced.`, 'success');
      state.import = { q: '', page: 1, pages: 1, rows: [], total: 0 };
      await loadBootstrap().catch(() => {});
      if (state.view === 'search') loadSearch().catch(() => {});
      const root = $('#modal-root');
      if (root && root.innerHTML) openImport();
    })
    .catch((error) => {
      state.importJob = null;
      state.importProgress = null;
      stopImportPoll();
      toast(error.message, 'error');
      const root = $('#modal-root');
      if (root && root.innerHTML) openImportAdd();
    });
}

function openImportAdd() {
  if (state.importJob) return openImportProgress();
  state.importPreview = null;
  if (state.anilistSearch) state.anilistSearch.busy = false;
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body import-add" id="import-add-body">${importAddFormHtml()}</div>`, { className: 'modal-import-add' });
}

async function previewAnilistMedia(mediaId, button) {
  if (!Number.isInteger(mediaId) || mediaId <= 0) return;
  if (button) button.disabled = true;
  try {
    const media = await api(`/anilist/media/${mediaId}`);
    state.importPreview = media;
    const body = $('#import-add-body');
    if (body) {
      body.innerHTML = importPreviewHtml(media);
      hydrateIcons(body);
    }
  } catch (error) {
    toast(error.message, 'error');
    if (button) button.disabled = false;
  }
}

async function openAuctionBid(auctionId, quick = false) {
  const auctions = state.auctions.data?.auctions || [];
  const auction = auctions.find((item) => Number(item.id) === Number(auctionId));
  if (!auction) return;
  const minimum = auction.currentBid ? auction.currentBid + 1 : auction.startingBid;
  if (quick) {
    const amount = auction.currentBid ? auction.currentBid + 10000 : auction.startingBid;
    return submitBid(auctionId, amount);
  }
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead('LIVE AUCTION // BID CONSOLE', esc(auction.character?.name || 'Character'))}
      <div class="game-char game-char-wide"><img src="${attr(safeImage(auction.character?.image))}" alt=""><div><span class="rarity-tag ${rarityClass(auction.rarity)}">${esc(auction.rarity)}</span><strong>${esc(auction.character?.animeTitle || 'Archive')}</strong></div></div>
      <div class="kv-grid game-kv"><div class="kv"><span>MINIMUM BID</span><strong>${currencyExact(minimum, auction.currency)}</strong></div><div class="kv"><span>YOUR BALANCE</span><strong>${currencyExact(state.user?.[auction.currency], auction.currency)}</strong></div><div class="kv"><span>ENDS IN</span><strong data-ends="${attr(auction.endsAt)}">${clock(auction.endsAt - serverNow())}</strong></div></div>
      <form id="bid-form" class="stack" style="margin-top:16px" data-id="${attr(auction.id)}"><label class="field"><span>YOUR BID (YEN)</span><input class="input" name="amount" type="number" min="${minimum}" step="1" value="${minimum}" required></label><button class="btn btn-primary btn-block game-cta" type="submit">${icon('bolt')} COMMIT BID</button></form>
    </div>`, { className: 'game-modal' });
}

async function submitBid(auctionId, amount) {
  try {
    const data = await api(`/auctions/${auctionId}/bid`, { method: 'POST', body: { amount: Number(amount) } });
    closeModal();
    toast(`Bid accepted: ${currencyExact(data.amount, data.currency)}.`, 'success');
    await loadBootstrap().catch(() => {});
    state.auctions.data = { ...(state.auctions.data || {}), auctions: data.auctions };
    renderAuctions();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function openGamble(game) {
  const dice = game === 'dice';
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead(dice ? 'ARCADE // DICE BIDDING' : 'ARCADE // COIN BIDDING', dice ? 'Roll the dice' : 'Call the flip')}
      <div class="game-hero-icon">${icon(dice ? 'dice' : 'ticket')}</div>
      <p class="game-lead">${dice ? 'Pick a value from 1 to 6. A correct call pays 5x your stake.' : 'Call heads or tails. A correct call pays 2x your stake.'}</p>
      <form id="gamble-form" class="stack" style="margin-top:16px" data-game="${attr(game)}">
        <label class="field"><span>STAKE (YEN)</span><input class="input" name="bet" type="number" min="100" max="1000000" step="100" value="100" required></label>
        <label class="field"><span>YOUR CALL</span>${dice ? `<select class="input" name="choice">${[1, 2, 3, 4, 5, 6].map((value) => `<option value="${value}">${value}</option>`).join('')}</select>` : '<select class="input" name="choice"><option value="heads">Heads</option><option value="tails">Tails</option></select>'}</label>
        <button class="btn btn-gold btn-block game-cta" type="submit">COMMIT STAKE</button>
      </form>
    </div>`, { className: 'game-modal' });
}

function openTrivia() {
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead('ARCADE // ANIME TRIVIA', 'Anime trivia')}
      <div class="game-hero-icon">${icon('search')}</div>
      <p class="game-lead">Choose a difficulty. Questions come from the live OpenTDB category with a dataset fallback.</p>
      <div class="game-levels">${['easy', 'medium', 'hard'].map((level) => `<button class="game-level" data-action="trivia-start" data-difficulty="${level}"><span>${level.toUpperCase()}</span><b>${level === 'easy' ? '+1.2K' : level === 'medium' ? '+3.5K' : '+7K'} YEN</b></button>`).join('')}</div>
    </div>`, { className: 'game-modal' });
}

async function startTrivia(difficulty) {
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead(`TRIVIA // ${String(difficulty || 'easy').toUpperCase()}`, 'Decrypt the answer')}
      <div class="game-loading"><span class="game-loading-ring"></span><p>Pulling a live question…</p></div>
    </div>`, { className: 'game-modal' });
  try {
    const data = await api('/earn/trivia/start', { method: 'POST', body: { difficulty } });
    if (!$('#modal-root .modal')) return;
    openTriviaQuestion(data);
  } catch (error) {
    if (!$('#modal-root .modal')) return;
    openModal(`
      <button class="modal-close" aria-label="Close">${icon('x')}</button>
      <div class="modal-body">
        ${modalHead('TRIVIA // UNAVAILABLE', 'No question right now')}
        <div class="game-result lose">
          <span class="game-result-glyph">${icon('x')}</span>
          <h3 class="game-result-title red">Could not load a question</h3>
          <p class="game-result-line">${esc(error.message)}</p>
        </div>
        <button class="btn btn-primary btn-block game-cta" data-action="close-modal">CLOSE</button>
      </div>`, { className: 'game-modal' });
  }
}

function openTriviaQuestion(data) {
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead(`TRIVIA // ${data.difficulty.toUpperCase()}`, 'Decrypt the answer')}
      <div class="game-question"><p class="eyebrow">${esc((data.source || 'ARCHIVE').toUpperCase())}</p><h3>${esc(data.question)}</h3></div>
      <div class="target-options game-options" style="margin-top:16px">${data.options.map((option, index) => `<button class="target-option" data-action="trivia-answer" data-token="${attr(data.token)}" data-index="${index}"><b>${String.fromCharCode(65 + index)}</b>${esc(option)}</button>`).join('')}</div>
      <div class="guess-progress"><span>REWARD ${currency(data.reward.yen, 'yen')} + ${data.reward.exp} EXP</span><span>SESSION LIVE</span></div>
    </div>`, { className: 'game-modal' });
}

async function answerTrivia(token, index) {
  try {
    const result = await api('/earn/trivia/answer', { method: 'POST', body: { token, index } });
    openModal(`
      <button class="modal-close" aria-label="Close">${icon('x')}</button>
      <div class="modal-body">
        ${modalHead(result.correct ? 'TRIVIA CLEARED' : 'ANSWER REJECTED', result.correct ? 'Correct signal' : 'Incorrect signal')}
        <div class="game-result ${result.correct ? 'win' : 'lose'}">
          <span class="game-result-glyph">${icon(result.correct ? 'check' : 'x')}</span>
          <h3 class="game-result-title ${result.correct ? 'green' : 'red'}">${esc(result.correctAnswer)}</h3>
          <p class="game-result-line">${result.correct ? 'Reward added to your account.' : 'No reward this attempt.'}</p>
        </div>
        <button class="btn btn-primary btn-block game-cta" data-action="close-modal">CLOSE</button>
      </div>`, { className: 'game-modal' });
    await loadBootstrap().catch(() => {});
    state.work = await api('/earn');
    if (state.view === 'arcade') renderArcade();
  } catch (error) {
    toast(error.message, 'error');
  }
}

function openReflex() {
  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="modal-body">
      ${modalHead('ARCADE // REFLEX GRID', 'Acquire the signal')}
      <p class="game-lead">Click the illuminated target. Acquire 8 targets within 45 seconds.</p>
      <div id="reflex-area" class="game-reflex">${Array.from({ length: 9 }, (_, index) => `<button class="btn btn-ghost" data-action="reflex-hit" data-index="${index}" disabled>-</button>`).join('')}</div>
      <div class="row-between" style="margin-top:13px"><span class="chip" id="reflex-hits">TARGETS 0 / 8</span><span class="chip gold" id="reflex-timer">00:45</span></div>
      <button class="btn btn-primary btn-block game-cta" style="margin-top:13px" data-action="reflex-start">START SIGNAL</button>
    </div>`, { className: 'game-modal' });
}

async function startReflex() {
  try {
    const data = await api('/earn/reflex/start', { method: 'POST' });
    const area = $('#reflex-area');
    if (!area) return;
    let hits = 0;
    let active = Math.floor(Math.random() * 9);
    let timeLeft = data.duration || 45;
    let finished = false;
    const render = () => {
      $$('[data-action="reflex-hit"]', area).forEach((button) => {
        const index = Number(button.dataset.index);
        button.disabled = finished || index !== active;
        button.style.background = index === active ? 'var(--cyan)' : '';
        button.style.color = index === active ? '#071016' : '';
        button.textContent = index === active ? 'TARGET' : '—';
      });
      const hitsEl = $('#reflex-hits');
      const timerEl = $('#reflex-timer');
      if (hitsEl) hitsEl.textContent = `TARGETS ${hits} / 8`;
      if (timerEl) timerEl.textContent = `00:${String(timeLeft).padStart(2, '0')}`;
    };
    const finish = async () => {
      if (finished) return;
      finished = true;
      clearInterval(timer);
      for (const button of $$('[data-action="reflex-hit"]', area)) button.disabled = true;
      try {
        const result = await api('/earn/reflex/complete', { method: 'POST', body: { token: data.token, hits } });
        toast(`Reflex reward: ${currencyExact(result.reward.yen, 'yen')}.`, 'success');
        await loadBootstrap().catch(() => {});
        closeModal();
      } catch (error) {
        toast(error.message, 'error');
      }
    };
    area.onclick = (event) => {
      const button = event.target.closest('[data-action="reflex-hit"]');
      if (!button || button.disabled || finished) return;
      hits += 1;
      active = Math.floor(Math.random() * 9);
      render();
      if (hits >= 8) finish();
    };
    const timer = setInterval(() => {
      timeLeft -= 1;
      render();
      if (timeLeft <= 0) finish();
    }, 1000);
    state.modalTimers.push(timer);
    render();
    const start = $('[data-action="reflex-start"]');
    if (start) start.disabled = true;
    const close = $('.modal-close');
    if (close) close.addEventListener('click', () => clearInterval(timer));
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function startGuess() {
  try {
    const data = await api('/earn/guess/start', { method: 'POST' });
    state.guess = data;
    state.guessResult = null;
    if (state.view === 'guess') {
      renderGuess();
    } else {
      await setView('guess', { navKey: 'guess' });
    }
    toast('Target acquired. Study the signal.', 'success');
  } catch (error) {
    toast(error.message, 'error');
  }
}

async function answerGuess(index) {
  if (!state.guess?.token) return;
  try {
    const result = await api('/earn/guess/answer', { method: 'POST', body: { token: state.guess.token, index: Number(index) } });
    state.guess = null;
    state.guessResult = null;
    state.work = await api('/earn');
    if (state.view === 'guess') {
      renderGuess();
    } else {
      await setView('guess', { navKey: 'guess' });
    }
    openModal(`
      <button class="modal-close" aria-label="Close">${icon('x')}</button>
      <div class="modal-body">
        ${modalHead(result.correct ? 'YOU WON' : 'NO REWARD', 'Guess the Character')}
        <div class="game-result ${result.correct ? 'win' : 'lose'}">
          <span class="game-result-glyph">${icon(result.correct ? 'check' : 'x')}</span>
          <h3 class="game-result-title ${result.correct ? 'green' : 'red'}">${result.correct ? '+3,000 YEN' : 'Wrong guess'}</h3>
          <p class="game-result-line">${result.correct ? 'Reward added to your account' : `Answer: ${esc(result.correctAnswer || 'Unknown')}`}</p>
        </div>
        <button class="btn ${result.correct ? 'btn-primary' : 'btn-ghost'} btn-block game-cta" data-action="close-modal">${result.correct ? 'CLAIM' : 'CLOSE'}</button>
      </div>`, { className: 'game-modal' });
    await loadBootstrap().catch(() => {});
  } catch (error) {
    toast(error.message, 'error');
  }
}

function openSummonResults(payload) {
  const results = payload.results || [];
  const currencyType = 'ken';
  const legendary = results.filter((item) => item.rarity === 'Legendary').length;
  const featured = results.filter((item) => item.featured).length;
  const headline = legendary ? 'LEGENDARY' : featured ? 'FEATURED' : 'SUMMON';
  const headlineTail = legendary || featured ? 'SIGNAL ACQUIRED' : 'SIGNAL COMPLETE';
  const teaser = results.slice(0, 10).map((item, index) => {
    const character = item.character || {};
    const image = character.image_large || character.image || PLACEHOLDER;
    return `<span class="summon-teaser ${rarityClass(item.rarity)}" style="--i:${index}"><img src="${attr(safeImage(image))}" alt=""></span>`;
  }).join('');
  const cards = results.map((item, index) => {
    const character = item.character || {};
    const image = character.image_large || character.image || PLACEHOLDER;
    const name = character.name_full || character.name || 'Unknown signal';
    return `<article class="summon-result-card ${rarityClass(item.rarity)} ${item.featured ? 'featured' : ''}" style="--i:${index}">
      <div class="summon-result-art">
        <img src="${attr(safeImage(image))}" alt="${attr(name)}" loading="lazy">
        <span class="rarity-tag">${esc(item.rarity || 'Common')}</span>
        ${item.featured ? '<span class="summon-result-featured">FEATURED</span>' : ''}
      </div>
      <div class="summon-result-copy"><strong>${esc(name)}</strong><span>${esc(character.anime_title || character.animeTitle || 'ARCHIVE UNIT')}</span></div>
    </article>`;
  }).join('');

  openModal(`
    <button class="modal-close" aria-label="Close">${icon('x')}</button>
    <div class="summon-cinematic">
      <div class="summon-orbit summon-orbit-a" aria-hidden="true"></div>
      <div class="summon-orbit summon-orbit-b" aria-hidden="true"></div>
      <div class="summon-reveal-stage">
        <p class="eyebrow">${results.length > 1 ? 'MASS SUMMON PROTOCOL' : 'SINGLE SUMMON PROTOCOL'} // ${currencyType.toUpperCase()}</p>
        <div class="summon-rune" aria-hidden="true">✦</div>
        <h2>SYNCHRONIZING<span>ARCHIVE SIGNALS</span></h2>
        <p class="summon-reveal-sub">Resolving ${results.length} character${results.length === 1 ? '' : 's'} through the resonance field.</p>
        <div class="summon-countdown">3.0</div>
        <div class="summon-reveal-track"><span></span></div>
        <div class="summon-teasers">${teaser}</div>
        <p class="summon-reveal-hint">SIGNAL LOCK IN PROGRESS // STAND BY</p>
      </div>
    </div>
    <div class="summon-result-sheet">
      <div class="summon-results-head">
        <div>
          <p class="eyebrow">SUMMON SIGNAL COMPLETE // ${currencyType.toUpperCase()}</p>
          <h2>${headline}<span>${headlineTail}</span></h2>
          <p>${results.length} unit${results.length === 1 ? '' : 's'} synchronized into your archive.</p>
          <div class="summon-results-stats">
            <span class="chip">${results.length} ACQUIRED</span>
            ${legendary ? `<span class="chip gold">${legendary} LEGENDARY</span>` : ''}
            ${featured ? `<span class="chip gold">${featured} FEATURED</span>` : ''}
            <span class="chip cyan">${currencyExact(payload.cost || 0, currencyType || 'ken')} SPENT</span>
          </div>
        </div>
        <span class="summon-results-mark" aria-hidden="true">✦</span>
      </div>
      <div class="summon-results-massive count-${results.length}">${cards}</div>
      <div class="summon-results-foot">
        <span class="muted">New units are already available in your roster.</span>
        <button class="btn btn-gold" data-action="close-modal">ARCHIVE RESULTS</button>
      </div>
    </div>`, { className: 'modal-summon' });

  const root = $('#modal-root');
  const modal = $('.modal-summon', root);
  const countdown = $('.summon-countdown', root);
  let remaining = 3;
  const ticker = setInterval(() => {
    remaining = Math.max(0, remaining - 0.1);
    if (countdown) countdown.textContent = remaining.toFixed(1);
  }, 100);
  state.modalTimers.push(ticker);
  state.modalTimeouts.push(setTimeout(() => {
    clearInterval(ticker);
    if (countdown) countdown.textContent = '0.0';
    modal?.classList.add('revealed');
  }, 3000));
}

async function handleAction(button) {
  const action = button.dataset.action;
  if (!action) return;
  if (button.disabled) return;
  const id = button.dataset.id;
  try {
    if (action === 'close-modal') return closeModal();
    if (action === 'open-moderation') {
      window.location.href = '/moderation.html?v=102';
      return;
    }
    if (action === 'nav-open') return setNavOpen(true);
    if (action === 'nav-close') return setNavOpen(false);
    if (action === 'dash-metric') {
      state.dashMetric = button.dataset.metric || 'yen';
      $$('.db-metric').forEach((el) => el.classList.toggle('active', el.dataset.metric === state.dashMetric));
      renderDashChart();
      return;
    }
    if (action === 'shell-minimize') {
      window.oshiShell?.minimize?.();
      return;
    }
    if (action === 'shell-quit') {
      window.oshiShell?.quit?.();
      return;
    }
    if (action === 'logout') {
      await api('/auth/logout', { method: 'POST' }).catch(() => {});
      state.token = null;
      state.user = null;
      state.bootstrap = null;
      closeModal();
      showLogin();
      return;
    }
    if (action === 'account') return openAccount();
    if (action === 'notifications') return openNotifications();
    if (action === 'announce-filter') {
      state.announcements.filter = button.dataset.filter || 'all';
      return renderAnnouncements();
    }
    if (action === 'announce-refresh') {
      await loadAnnouncements();
      toast('Announcement feed refreshed.', 'success');
      return;
    }
    if (action === 'chat-search-toggle') return openChatSearch();
    if (action === 'chat-search-close') return openChatSearch(false);
    if (action === 'chat-reload') {
      toast('Syncing channel…', 'info');
      return loadChat();
    }
    if (action === 'chat-older') return loadOlderChat();
    if (action === 'chat-jump') return jumpToChatMessage(id);
    if (action === 'chat-jump-latest') return scrollChatToBottom();
    if (action === 'chat-reply') return beginChatReply(id);
    if (action === 'chat-edit') return beginChatEdit(id);
    if (action === 'chat-delete') return deleteChatMessage(id);
    if (action === 'chat-cancel-context') return cancelChatContext();
    if (action === 'chat-format') return applyChatFormat(button.dataset.mark || 'bold');
    if (action === 'chat-suggest') return acceptChatSuggestion(Number(button.dataset.index));
    if (action === 'character') return openCharacter(id);
    if (action === 'gallery-open') {
      const rosterRow = (state.roster.data?.roster || []).find((row) => Number(row.character?.id) === Number(id));
      return openCharacter(id, { hideWish: true, rosterRow });
    }
    if (action === 'collections-open') {
      state.collections.openId = null;
      return setView('collections', { navKey: 'collections' });
    }
    if (action === 'collections-back') return setView('roster', { navKey: 'roster' });
    if (action === 'wishlist-open') return setView('wishlist', { navKey: 'search' });
    if (action === 'wishlist-back') return setView('search', { navKey: 'search' });
    if (action === 'wishlist-toggle') {
      const result = await api(`/wishlist/${Number(id)}`, { method: 'POST' });
      toast(result.wishlisted ? 'Added to your wishlist.' : 'Removed from your wishlist.', 'success');
      if (state.bootstrap) state.bootstrap.wishlistCount = result.wishlisted
        ? (state.bootstrap.wishlistCount || 0) + 1
        : Math.max(0, (state.bootstrap.wishlistCount || 0) - 1);
      // Keep every heart on screen in sync (roster, collections, search) without
      // rebuilding the grid, so the scroll position never jumps.
      const syncHeart = (el) => {
        if (!el || el.dataset?.refreshCharacter) return;
        el.classList?.toggle?.('on', result.wishlisted);
        el.setAttribute?.('aria-pressed', result.wishlisted ? 'true' : 'false');
        el.setAttribute?.('aria-label', result.wishlisted ? 'Remove from wishlist' : 'Add to wishlist');
        if (button === el) button.classList?.toggle?.('on', result.wishlisted);
      };
      syncHeart(button);
      document.querySelectorAll?.(`[data-action="wishlist-toggle"][data-id="${Number(id)}"]`)?.forEach?.(syncHeart);
      const markRow = (row) => {
        if (!row) return;
        const charId = Number(row.character?.id ?? row.id);
        if (charId !== Number(id)) return;
        row.wishlisted = result.wishlisted;
        if (row.character) row.character.wishlisted = result.wishlisted;
      };
      (state.roster.data?.roster || []).forEach(markRow);
      (Array.isArray(state.search.result?.characters) ? state.search.result.characters : []).forEach((char) => {
        if (Number(char.id) === Number(id)) char.wishlisted = result.wishlisted;
      });
      if (state.view === 'wishlist') return setView('wishlist', { navKey: 'search' });
      if (state.view === 'search') return refreshCurrent();
      if (button.dataset.refreshCharacter) return openCharacter(Number(id));
      return;
    }
    if (action === 'wishlist-remove') {
      const result = await api(`/wishlist/${Number(id)}`, { method: 'POST' });
      toast('Removed from your wishlist.', 'success');
      if (state.bootstrap) state.bootstrap.wishlistCount = Math.max(0, (state.bootstrap.wishlistCount || 0) - 1);
      return setView('wishlist', { navKey: 'search' });
    }
    if (action === 'collection-open') {
      state.collections.openId = Number(id);
      return renderCollections();
    }
    if (action === 'collection-back') {
      state.collections.openId = null;
      return renderCollections();
    }
    if (action === 'collections-manage') {
      state.collections.edit = null;
      if (!state.collections.list.length) await reloadCollections();
      return openManageCollections();
    }
    if (action === 'coll-create') return createCollection();
    if (action === 'coll-edit') {
      if (!state.collections.list.length) await reloadCollections();
      return startCollectionEdit(id);
    }
    if (action === 'coll-delete') return deleteCollection(id);
    if (action === 'coll-save') return saveCollectionEdit();
    if (action === 'coll-cancel') {
      state.collections.edit = null;
      return openManageCollections();
    }
    if (action === 'coll-pick-color') {
      const color = button.dataset.color;
      const nameInput = $('#coll-edit-name');
      if (state.collections.edit) {
        if (nameInput) state.collections.edit.name = nameInput.value;
        state.collections.edit.color = color;
      } else {
        if (nameInput) state.collections.draftName = nameInput.value;
        state.collections.draftColor = color;
      }
      // in-place swatch update — no modal reopen/flicker
      button.parentElement?.querySelectorAll('.coll-swatch').forEach((sw) => sw.classList.toggle('active', sw === button));
      return;
    }
    if (action === 'coll-box-color') return openCollColorPicker(id);
    if (action === 'coll-apply-color') {
      await api(`/collections/${id}`, { method: 'PUT', body: { color: button.dataset.color } });
      await reloadCollections();
      closeModal();
      if (state.view === 'collections') renderCollections();
      toast('Collection color updated.');
      return;
    }
    if (action === 'coll-tag-select') {
      syncCollName();
      selectRarityForCollection(button.dataset.rarity || '');
      return;
    }
    if (action === 'coll-toggle-char') {
      const edit = state.collections.edit;
      if (!edit) return;
      const charId = Number(id);
      if (edit.selected.has(charId)) edit.selected.delete(charId);
      else edit.selected.add(charId);
      button.classList.toggle('picking-on', edit.selected.has(charId));
      const count = $('#coll-sel-count');
      if (count) count.textContent = String(edit.selected.size);
      return;
    }
    if (action === 'coll-clear-sel') {
      const edit = state.collections.edit;
      if (!edit) return;
      syncCollName();
      edit.selected.clear();
      syncCollPicker();
      return;
    }
    if (action === 'search-rarity') {
      state.search.rarity = button.dataset.rarity || '';
      state.search.page = 1;
      return loadSearch();
    }
    if (action === 'search-page') {
      state.search.page = Math.max(1, Number(button.dataset.page) || 1);
      return loadSearch();
    }
    if (action === 'summon-switch') {
      state.summonBannerId = Number(button.dataset.id) || null;
      const picked = (state.summon?.banners || []).find((entry) => entry.id === state.summonBannerId);
      if (picked) state.summonKind = picked.kind;
      return renderSummon();
    }
    if (action === 'summon-tier') {
      button.disabled = true;
      const data = await api(`/summon/tier/${id}`, { method: 'POST' });
      openSummonResults({ results: [data] });
      await loadBootstrap().catch(() => {});
      if (state.view === 'standard') {
        state.summon = await api('/summon');
        renderStandard();
      }
      return;
    }
    if (action === 'summon-banner') {
      button.disabled = true;
      const data = await api(`/summon/banner/${id}`, { method: 'POST', body: { count: Number(button.dataset.count) } });
      openSummonResults(data);
      await loadBootstrap().catch(() => {});
      if (state.view === 'summon') {
        state.summon = await api('/summon');
        renderSummon();
      }
      return;
    }
    if (action === 'claim-daily') {
      const data = await api('/earn/login', { method: 'POST' });
      const reward = data.reward || {};
      const parts = [
        reward.yen ? currencyExact(reward.yen, 'yen') : '',
        reward.ken ? currencyExact(reward.ken, 'ken') : ''
      ].filter(Boolean);
      toast(`Daily secured: +${parts.join(' + ')}.`, 'success');
      await loadBootstrap().catch(() => {});
      if (state.view === 'dashboard') {
        state.dashboard = await api('/dashboard');
        renderDashboard();
      } else if (state.view === 'work') {
        state.work = await api('/earn');
        renderWork();
      }
      return;
    }
    if (action === 'claim-weekly') {
      const data = await api('/earn/weekly', { method: 'POST' });
      const reward = data.reward || {};
      toast(`Weekly supply: +${currencyExact(reward.yen, 'yen')} + ${currencyExact(reward.ken, 'ken')}.`, 'success');
      await refreshRosterOrDashboard();
      return;
    }
    if (action === 'guess-start') return startGuess();
    if (action === 'guess-refresh') return setView('guess', { navKey: 'guess' });
    if (action === 'guess-answer') return answerGuess(button.dataset.index);
    if (action === 'marathon-start') return startMarathonRun();
    if (action === 'marathon-answer') return answerMarathonQuestion(button.dataset.index);
    if (action === 'mp-answer') return answerLobbyQuestion(button.dataset.index);
    if (action === 'mp-open') return joinLobbyByCode(button.dataset.code);
    if (action === 'mp-refresh') return refreshLobbies(true);
    if (action === 'mp-ante') return setMpAnte(Number(button.dataset.value));
    if (action === 'mp-anime-pick') return pickMpAnime(button.dataset.id, button.dataset.title);
    if (action === 'mp-anime-remove') return unpickMpAnime(button.dataset.id);
    if (action === 'mp-start') return startLobbyRoom();
    if (action === 'mp-reset') return resetLobbyRoom();
    if (action === 'mp-leave') return leaveLobbyRoom();
    if (action === 'mp-copy') {
      const code = state.mp?.lobby?.lobby?.code;
      if (!code) return;
      try {
        await navigator.clipboard.writeText(code);
        toast(`Room code ${code} copied.`, 'success');
      } catch (_) {
        toast(`Room code: ${code}`, 'info');
      }
      return;
    }
    if (action === 'feed-all') return openFeedAllConfirm();
    if (action === 'rest-all') {
      const result = await api('/roster/rest-all', { method: 'POST' });
      toast(result.count ? `Rest started for ${result.count} character${result.count === 1 ? '' : 's'} — energy lands when the timer ends.` : 'No character can rest right now.');
      await refreshRosterOrDashboard();
      return;
    }
    if (action === 'roster-feed') {
      const result = await api(`/roster/${id}/feed`, { method: 'POST' });
      toast(`Fed character for ${currencyExact(result.cost, 'yen')}.`, 'success');
      await refreshRosterOrDashboard();
      if ($('.modal')) closeModal();
      return;
    }
    if (action === 'roster-rest') {
      const result = await api(`/roster/${id}/rest`, { method: 'POST' });
      toast(`Rest started — energy lands in ${clock((result.restEndsAt || 0) - serverNow())}.`, 'success');
      await refreshRosterOrDashboard();
      if ($('.modal')) closeModal();
      return;
    }
    if (action === 'roster-levelup') {
      const result = await api(`/roster/${id}/levelup`, { method: 'POST' });
      toast(`Character reached level ${result.level}.`, 'success');
      await refreshRosterOrDashboard();
      // if the popup came from My Characters, reopen it with fresh numbers
      const fresh = (state.roster.data?.roster || []).find((row) => Number(row.id) === Number(id));
      if (fresh && $('.modal-char')) return openCharacter(fresh.character.id, { hideWish: true, rosterRow: fresh });
      closeModal();
      return;
    }
    if (action === 'roster-select-toggle') {
      state.roster.selecting = !state.roster.selecting;
      if (!state.roster.selecting) state.roster.selected.clear();
      return renderRoster();
    }
    if (action === 'roster-select') {
      const selectedId = Number(id);
      if (state.roster.selected.has(selectedId)) state.roster.selected.delete(selectedId);
      else state.roster.selected.add(selectedId);
      return renderRoster();
    }
    if (action === 'roster-select-all') {
      const rows = filteredRosterRows();
      const allSelected = rows.length > 0 && rows.every((row) => state.roster.selected.has(Number(row.id)));
      for (const row of rows) {
        const selectedId = Number(row.id);
        if (allSelected) state.roster.selected.delete(selectedId);
        else state.roster.selected.add(selectedId);
      }
      return renderRoster();
    }
    if (action === 'roster-sell-selected') {
      const ids = [...state.roster.selected];
      if (!ids.length) return;
      const rows = (state.roster.data?.roster || []).filter((row) => state.roster.selected.has(Number(row.id)));
      const value = rows.reduce((sum, row) => sum + Number(row.sellValue || 0), 0);
      const confirmed = await confirmDialog(`Retire ${ids.length} character${ids.length === 1 ? '' : 's'}? This cannot be undone.`, {
        eyebrow: 'SELL CHARACTERS',
        title: 'Retire for Yen?',
        detail: `YOU RECEIVE ${currencyExact(value, 'yen')}`,
        confirmLabel: 'SELL',
        danger: true
      });
      if (!confirmed) return;
      button.disabled = true;
      const result = await api('/roster/sell-many', { method: 'POST', body: { ids } });
      toast(`Retired ${result.count} character${result.count === 1 ? '' : 's'} for ${currencyExact(result.value, 'yen')}.`, 'success');
      state.roster.selecting = false;
      state.roster.selected.clear();
      await refreshRosterOrDashboard();
      return;
    }
    if (action === 'roster-sell') {
      const sellRow = (state.roster.data?.roster || []).find((item) => Number(item.id) === Number(id));
      const sellValue = Number(sellRow?.sellValue || 0);
      const confirmed = await confirmDialog('Retire this character permanently? This cannot be undone.', {
        eyebrow: 'SELL CHARACTER',
        title: 'Retire for Yen?',
        detail: sellValue ? `YOU RECEIVE ${currencyExact(sellValue, 'yen')}` : '',
        confirmLabel: 'SELL',
        danger: true
      });
      if (!confirmed) return;
      const result = await api(`/roster/${id}/sell`, { method: 'POST' });
      toast(`Character retired for ${currencyExact(result.value, 'yen')}.`);
      await refreshRosterOrDashboard();
      closeModal();
      return;
    }
    if (action === 'buy-slots') {
      const result = await api('/roster/slots/buy', { method: 'POST' });
      toast(`Roster expanded to ${result.slots} slots.`, 'success');
      await refreshRosterOrDashboard();
      return;
    }
    if (action === 'roster-filter') {
      state.roster.filter = button.dataset.filter || 'all';
      return renderRoster();
    }
    if (action === 'needs-filter') {
      state.needs.filter = button.dataset.filter || 'all';
      return renderNeeds();
    }
    if (action === 'needs-rarity') {
      const value = button.dataset.rarity || '';
      state.needs.rarity = state.needs.rarity === value ? '' : value;
      return renderNeeds();
    }
    if (action === 'needs-search-clear') {
      state.needs.q = '';
      renderNeeds();
      $('#needs-search-input')?.focus();
      return;
    }
    if (action === 'feed-all-confirm') {
      button.disabled = true;
      const result = await api('/roster/feed-all', { method: 'POST' });
      toast(result.count ? `Fed ${result.count} character${result.count === 1 ? '' : 's'} for ${currencyExact(result.cost, 'yen')}.` : 'Everyone is already fed.', 'success');
      closeModal();
      await refreshRosterOrDashboard();
      return;
    }
    if (action === 'auction-slot') {
      state.auctions.slot = Number(button.dataset.slot) || 1;
      renderAuctions();
      return;
    }
    if (action === 'auction-bid') return openAuctionBid(id, true);
    if (action === 'auction-custom') return openAuctionBid(id, false);
    if (action === 'auction-select') {
      const auction = state.auctions.data?.auctions?.find((item) => Number(item.id) === Number(id));
      if (auction) return openAuctionBid(id, false);
      return;
    }
    if (action === 'market-tab') {
      state.market.tab = button.dataset.tab || 'browse';
      renderMarket();
      return;
    }
    if (action === 'market-sort') {
      state.market.sort = button.dataset.sort || 'ending';
      renderMarket();
      return;
    }
    if (action === 'market-rarity') {
      state.market.rarity = button.dataset.rarity || '';
      renderMarket();
      return;
    }
    if (action === 'market-refresh') {
      await reloadMarket();
      return;
    }
    if (action === 'market-offer-open') {
      openMarketOffer(Number(id));
      return;
    }
    if (action === 'market-fill') {
      fillMarketOffer(button.dataset.mode);
      return;
    }
    if (action === 'market-sell-toggle') {
      const rosterId = Number(id);
      if (!rosterId) return;
      const limit = marketFeeInfo().maxBatch;
      if (state.market.sell.ids.has(rosterId)) state.market.sell.ids.delete(rosterId);
      else if (state.market.sell.ids.size < limit) state.market.sell.ids.add(rosterId);
      else { toast(`Up to ${limit} characters per listing batch.`, 'error'); return; }
      const on = state.market.sell.ids.has(rosterId);
      button.classList.toggle('on', on);
      const mark = button.querySelector('.mkt-pick-mark');
      if (mark) mark.innerHTML = on ? icon('check') : '';
      const counter = $('#mkt-sel-count');
      if (counter) counter.textContent = `${state.market.sell.ids.size}/${limit}`;
      updateMarketSellUI();
      return;
    }
    if (action === 'market-duration') {
      state.market.sell.hours = Number(button.dataset.hours) || 24;
      $$('.mkt-duration').forEach((el) => el.classList.toggle('active', Number(el.dataset.hours) === state.market.sell.hours));
      updateMarketSellUI();
      return;
    }
    if (action === 'market-suggest') {
      suggestMarketAsk(button.dataset.mode);
      return;
    }
    if (action === 'market-sell-clear') {
      state.market.sell.ids.clear();
      renderMarket();
      return;
    }
    if (action === 'market-list-submit') {
      await submitMarketList(button);
      return;
    }
    if (action === 'market-withdraw') {
      openMarketConfirm('withdraw', Number(id), 'Withdraw this offer?', 'Your escrowed funds will be returned to your wallet immediately. The seller will be notified.', 'WITHDRAW OFFER', true);
      return;
    }
    if (action === 'market-cancel-listing') {
      openMarketConfirm('cancel-listing', Number(id), 'Cancel this listing?', 'The lot leaves the floor and every pending offer is refunded to its buyer. Your opening fee is not returned.', 'CANCEL LISTING', true);
      return;
    }
    if (action === 'market-accept') {
      openMarketConfirm('accept', Number(id), 'Accept this offer?', 'The buyer pays the escrowed amount, the character transfers immediately, and all other offers are refunded. This cannot be undone.', 'ACCEPT & TRANSFER');
      return;
    }
    if (action === 'market-reject') {
      openMarketConfirm('reject', Number(id), 'Decline this offer?', 'The buyer\'s escrowed funds are returned and their offer is closed. The listing stays open.', 'DECLINE OFFER', true);
      return;
    }
    if (action === 'market-confirm') {
      const kind = button.dataset.kind;
      button.disabled = true;
      try {
        if (kind === 'accept') {
          const result = await api(`/market/offers/${Number(id)}/accept`, { method: 'POST' });
          closeModal();
          applyMarketResult(result, 'Offer accepted — character transferred and payment released.');
          await loadBootstrap().catch(() => {});
        } else if (kind === 'reject') {
          const result = await api(`/market/offers/${Number(id)}/reject`, { method: 'POST' });
          closeModal();
          applyMarketResult(result, 'Offer declined — buyer escrow refunded.');
        } else if (kind === 'withdraw') {
          const result = await api(`/market/offers/${Number(id)}`, { method: 'DELETE' });
          closeModal();
          applyMarketResult(result, 'Offer withdrawn — escrow refunded.');
          await loadBootstrap().catch(() => {});
        } else if (kind === 'cancel-listing') {
          const result = await api(`/market/listings/${Number(id)}`, { method: 'DELETE' });
          closeModal();
          applyMarketResult(result, 'Listing cancelled — pending offers refunded.');
        }
      } catch (error) {
        toast(error.message, 'error');
        if (button.isConnected) button.disabled = false;
      }
      return;
    }
    if (action === 'gamble-open') return openGamble(button.dataset.game);
    if (action === 'trivia-open') return openTrivia();
  if (action === 'drops-open') return setView('drops', { navKey: 'arcade' });
  if (action === 'drops-back') return setView('arcade', { navKey: 'arcade' });
if (action === 'drops-older') return loadOlderDrops();
  if (action === 'drop-claim') return claimDrop(Number(button.dataset.id));
    if (action === 'trivia-start') return startTrivia(button.dataset.difficulty || 'easy');
    if (action === 'trivia-answer') return answerTrivia(button.dataset.token, button.dataset.index);
    if (action === 'reflex-open') return openReflex();
    if (action === 'reflex-start') return startReflex();
    if (action === 'work-open-picker') return openWorkPicker(button.dataset.kind);
    if (action === 'work-pick-char') {
      const kind = button.dataset.kind;
      const hidden = $(`#${kind}-form input[name="rosterId"]`);
      if (hidden) {
        hidden.value = button.dataset.id;
        hidden.dataset.name = button.dataset.label || '';
        hidden.dataset.rarity = button.dataset.rarity || '';
        hidden.dataset.level = button.dataset.level || '';
      }
      setWorkSelected(kind, { name: button.dataset.label || '', rarity: button.dataset.rarity || '', level: button.dataset.level || '', img: button.dataset.img || '' });
      closeModal();
      if (kind === 'quest') syncQuestReadout(); else syncIdleReadout();
      return;
    }
    if (action === 'claim-quest') {
      const result = await api(`/earn/quests/${id}/claim`, { method: 'POST' });
      toast(result.success ? `Quest cleared: +${currencyExact(result.yen, 'yen')}.` : 'Quest failed. No reward.', result.success ? 'success' : 'error');
      await loadBootstrap().catch(() => {});
      await refreshRosterOrDashboard();
      return;
    }
    if (action === 'claim-idle') {
      const result = await api(`/earn/idle/${id}/claim`, { method: 'POST' });
      toast(`Shift complete: +${currencyExact(result.yen, 'yen')}.`, 'success');
      await loadBootstrap().catch(() => {});
      await refreshRosterOrDashboard();
      return;
    }
    if (action === 'import-open') return openImport();
    if (action === 'import-add') return openImportAdd();
    if (action === 'import-tab') {
      state.importTab = button.dataset.tab === 'id' ? 'id' : 'name';
      return renderImportAddBody();
    }
    if (action === 'anilist-pick') return previewAnilistMedia(Number(button.dataset.id), button);
    if (action === 'anilist-type') {
      const type = button.dataset.type === 'MANGA' ? 'MANGA' : button.dataset.type === 'ANIME' ? 'ANIME' : 'ALL';
      state.anilistSearch = { ...(state.anilistSearch || {}), type };
      renderImportAddBody();
      if (state.anilistSearch.q) return runAnilistSearch(state.anilistSearch.q);
      return;
    }
    if (action === 'import-clear') {
      state.import.q = '';
      state.import.page = 1;
      return loadImportList(true);
    }
    if (action === 'search-clear') {
      state.search.q = '';
      state.search.rarity = '';
      state.search.page = 1;
      return loadSearch();
    }
    if (action === 'import-more') {
      state.import.page += 1;
      return loadImportList(false);
    }
    if (action === 'focus-search') {
      await setView('search', { navKey: 'search' });
      $('#search-input')?.focus();
      return;
    }
  } catch (error) {
    if (error.code === 'COOLDOWN') {
      toast(`Cooldown active: ${clock(error.remaining)} remaining.`, 'error');
    } else {
      toast(error.message, 'error');
    }
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

async function refreshRosterOrDashboard() {
  await loadBootstrap().catch(() => {});
  if (state.view === 'dashboard') {
    const [dashboard, roster, earnData] = await Promise.all([api('/dashboard'), api('/roster'), api('/earn')]);
    state.dashboard = dashboard;
    state.roster.data = roster;
    state.work = earnData;
    renderDashboard();
  } else if (state.view === 'roster' || state.view === 'needs' || state.view === 'work') {
    state.roster.data = await api('/roster');
    if (state.view === 'work') {
      state.work = await api('/earn');
      renderWork();
    } else if (state.view === 'needs') {
      renderNeeds();
    } else {
      renderRoster();
    }
  } else if (state.view === 'collections') {
    const [roster, collections] = await Promise.all([api('/roster'), api('/collections')]);
    state.roster.data = roster;
    state.collections.list = collections.collections || [];
    renderCollections();
  } else if (state.view === 'auctions') {
    state.auctions.data = await api('/auctions');
    renderAuctions();
  } else if (state.view === 'market') {
    await reloadMarket();
  }
}

function bindEvents() {
  document.addEventListener('click', (event) => {
    if (state.chat.suggestions.open && !event.target.closest('.chat-compose')) closeChatSuggestions();
    const authMode = event.target.closest('[data-auth-mode]');
    if (authMode) {
      state.loginMode = authMode.dataset.authMode;
      setLoginError('');
      updateAuthMode();
      return;
    }
    const nav = event.target.closest('[data-nav]');
    if (nav) {
      event.preventDefault();
      const view = nav.dataset.view;
      const options = { navKey: nav.dataset.nav || view };
      if (nav.dataset.filter) options.filter = nav.dataset.filter;
      if (nav.dataset.tab) options.tab = nav.dataset.tab;
      if (nav.dataset.scroll) options.scroll = nav.dataset.scroll;
      setNavOpen(false);
      setView(view, options);
      return;
    }
    const target = event.target.closest('[data-action]');
    if (!target) return;
    event.preventDefault();
    handleAction(target);
  });

  document.addEventListener('submit', async (event) => {
    if (event.target.id === 'chat-form') {
      event.preventDefault();
      await submitChat();
      return;
    }
    if (event.target.id === 'auth-form') {
      event.preventDefault();
      const username = $('#auth-username').value.trim();
      const password = $('#auth-password').value;
      const displayName = $('#auth-display')?.value.trim();
      setLoginError('');
      const submit = $('#auth-submit');
      if (submit) { submit.disabled = true; }
      try {
        const data = await api(`/auth/${state.loginMode === 'register' ? 'register' : 'login'}`, {
          method: 'POST',
          auth: false,
          body: state.loginMode === 'register' ? { username, password, displayName } : { username, password }
        });
        enterApp(data);
      } catch (error) {
        setLoginError(error.message);
      } finally {
        if (submit) submit.disabled = false;
      }
      return;
    }
    if (event.target.id === 'search-form') {
      event.preventDefault();
      state.search.q = $('#search-input')?.value.trim() || '';
      state.search.page = 1;
      await loadSearch();
      return;
    }
    if (event.target.id === 'needs-search-form') {
      event.preventDefault();
      state.needs.q = $('#needs-search-input')?.value.trim() || '';
      renderNeeds();
      const input = $('#needs-search-input');
      if (input) { input.focus(); input.setSelectionRange(input.value.length, input.value.length); }
      return;
    }
    if (event.target.id === 'market-search-form') {
      event.preventDefault();
      state.market.q = $('#market-search')?.value.trim() || '';
      filterMarketCards(state.market.q);
      return;
    }
    if (event.target.id === 'market-offer-form') {
      event.preventDefault();
      await submitMarketOffer(event.target);
      return;
    }
    if (event.target.id === 'quest-form') {
      event.preventDefault();
      const form = new FormData(event.target);
      const rosterId = Number(form.get('rosterId'));
      if (!rosterId) { toast('Pick a character first.', 'error'); return; }
      try {
        await api('/earn/quests/start', { method: 'POST', body: { rosterId, difficulty: form.get('difficulty') } });
        toast('Quest deployed.', 'success');
        state.work = await api('/earn');
        renderWork();
      } catch (error) { toast(error.message, 'error'); }
      return;
    }
    if (event.target.id === 'idle-form') {
      event.preventDefault();
      const form = new FormData(event.target);
      const rosterId = Number(form.get('rosterId'));
      if (!rosterId) { toast('Pick a character first.', 'error'); return; }
      try {
        await api('/earn/idle/start', { method: 'POST', body: { rosterId, hours: Number(form.get('hours')) } });
        toast('Idle shift started.', 'success');
        state.work = await api('/earn');
        renderWork();
      } catch (error) { toast(error.message, 'error'); }
      return;
    }
    if (event.target.id === 'bid-form') {
      event.preventDefault();
      const form = new FormData(event.target);
      await submitBid(event.target.dataset.id, Number(form.get('amount')));
      return;
    }
    if (event.target.id === 'exchange-form') {
      event.preventDefault();
      const form = new FormData(event.target);
      const mode = String(form.get('mode') || 'buy');
      const amount = Math.max(0, Math.trunc(Number(form.get('amount'))));
      const submit = $('#exchange-submit');
      if (submit) submit.disabled = true;
      try {
        const data = mode === 'sell'
          ? await api('/exchange/sell', { method: 'POST', body: { amount } })
          : await api('/exchange', { method: 'POST', body: { amount: amount * 100000 } });
        updateUser(data.user);
        paintAccountWallet();
        // Receipt first, so the result is on screen immediately.
        showExchangePopup(mode, amount, data);
        // The summon page gates its pull buttons on the live Ken balance, so
        // repaint it in the background instead of making the player re-navigate.
        if (state.view === 'summon' || state.view === 'standard') softRefreshCurrent();
        loadBootstrap().catch(() => {});
      } catch (error) {
        toast(error.message, 'error');
        syncExchangeReadout();
      }
      return;
    }
    if (event.target.id === 'mp-create-form') {
      event.preventDefault();
      const submit = event.target.querySelector('button[type="submit"]');
      if (submit) submit.disabled = true;
      await createLobbyFromForm(event.target);
      if (submit) submit.disabled = false;
      return;
    }
    if (event.target.id === 'mp-join-form') {
      event.preventDefault();
      const code = new FormData(event.target).get('code');
      await joinLobbyByCode(code);
      return;
    }
    if (event.target.id === 'mp-settings-form') {
      event.preventDefault();
      await saveMpSettings();
      return;
    }
    if (event.target.id === 'gamble-form') {
      event.preventDefault();
      const form = new FormData(event.target);
      const game = event.target.dataset.game;
      try {
        const data = await api(`/earn/${game}`, { method: 'POST', body: { bet: Number(form.get('bet')), choice: game === 'dice' ? Number(form.get('choice')) : form.get('choice') } });
        toast(data.won ? `${game === 'dice' ? `Rolled ${data.roll}` : data.flip}: +${currencyExact(data.payout, 'yen')}` : `${game === 'dice' ? `Rolled ${data.roll}` : data.flip}: lost ${currencyExact(form.get('bet'), 'yen')}`, data.won ? 'success' : 'error');
        closeModal();
        await loadBootstrap().catch(() => {});
      } catch (error) { toast(error.message, 'error'); }
      return;
    }
    if (event.target.id === 'anilist-search-form') {
      event.preventDefault();
      return runAnilistSearch(new FormData(event.target).get('q'));
    }
    if (event.target.id === 'anilist-form') {
      event.preventDefault();
      const mediaId = Number(new FormData(event.target).get('mediaId'));
      const submit = event.target.querySelector('button[type="submit"]');
      if (submit) { submit.disabled = true; submit.innerHTML = 'LOOKING UP…'; }
      try {
        const media = await api(`/anilist/media/${mediaId}`);
        state.importPreview = media;
        const addBody = $('#import-add-body');
        if (addBody) {
          addBody.innerHTML = importPreviewHtml(media);
          hydrateIcons(addBody);
        }
      } catch (error) {
        toast(error.message, 'error');
        if (submit) { submit.disabled = false; submit.innerHTML = `${icon('search')} LOOK UP ANIME`; }
      }
      return;
    }
    if (event.target.id === 'anilist-import-form') {
      event.preventDefault();
      const mediaId = Number(new FormData(event.target).get('mediaId'));
      startImport(mediaId, state.importPreview?.title || '');
      return;
    }
    if (event.target.id === 'import-search-form') {
      event.preventDefault();
      state.import.q = $('#import-search-input')?.value.trim() || '';
      state.import.page = 1;
      await loadImportList(true);
    }
  });

  document.addEventListener('change', (event) => {
    if (event.target.id === 'quest-difficulty') { syncQuestReadout(); return; }
    if (event.target.id === 'idle-hours') { syncIdleReadout(); return; }
    if (event.target.id === 'mp-settings-form' || event.target.closest('#mp-settings-form')) {
      saveMpSettings();
      return;
    }
    if (event.target.matches('#exchange-form select[name="mode"]') || event.target.matches('#exchange-form input[name="amount"]')) {
      syncExchangeReadout();
      return;
    }
  });

  document.addEventListener('input', (event) => {
    if (event.target.id === 'chat-search-input') {
      state.chat.search.q = event.target.value;
      clearTimeout(state.chat.searchTimer);
      const value = event.target.value;
      state.chat.searchTimer = setTimeout(() => runChatSearch(value), 280);
      return;
    }
    if (event.target.id === 'mp-anime-q') {
      clearTimeout(state.mpAnimeTimer);
      const value = event.target.value;
      state.mpAnimeTimer = setTimeout(() => searchMpAnime(value), 260);
      return;
    }
    if (event.target.matches('[data-mp-rounds-input]')) {
      const label = event.target.closest('form')?.querySelector('[data-mp-rounds]');
      if (label) label.textContent = event.target.value;
      clearTimeout(state.mpRoundsTimer);
      state.mpRoundsTimer = setTimeout(() => {
        if (mpState().lobby?.lobby.isHost) saveMpSettings();
      }, 400);
      return;
    }
    if (event.target.matches('.gm-ante-input')) {
      const amount = Math.max(0, Math.min(1000000, Math.trunc(Number(event.target.value) || 0)));
      mpState().ante = amount;
      const label = event.target.closest('label')?.querySelector('[data-mp-ante]');
      if (label) label.textContent = num(amount);
      document.querySelectorAll('.gm-ante-chip').forEach((chip) => chip.classList.toggle('active', Number(chip.dataset.value) === amount));
      return;
    }
    if (event.target.id === 'exchange-amount') {
      syncExchangeReadout();
      return;
    }
    if (event.target.id === 'market-search') {
      state.market.q = event.target.value.trim();
      filterMarketCards(state.market.q);
      return;
    }
    if (event.target.id === 'market-sell-search') {
      const q = event.target.value.trim().toLowerCase();
      state.market.sell.q = event.target.value.trim();
      let visible = 0;
      $$('#market-sell-grid .mkt-pick').forEach((tile) => {
        const show = !q || String(tile.dataset.name || '').includes(q);
        tile.style.display = show ? '' : 'none';
        if (show) visible++;
      });
      const empty = $('#market-sell-empty');
      if (empty) empty.style.display = visible ? 'none' : '';
      return;
    }
    if (['mkt-ask-yen', 'mkt-ask-ken'].includes(event.target.id)) {
      const key = event.target.id === 'mkt-ask-yen' ? 'yen' : 'ken';
      state.market.sell.ask[key] = event.target.value;
      updateMarketSellUI();
      return;
    }
    if (['offer-yen', 'offer-ken'].includes(event.target.id)) {
      updateOfferLive();
      return;
    }
    if (event.target.id === 'work-quest-search' || event.target.id === 'work-idle-search') {
      const isQuest = event.target.id === 'work-quest-search';
      const q = event.target.value.trim().toLowerCase();
      const grid = $(isQuest ? '#work-quest-pick' : '#work-idle-pick');
      if (!grid) return;
      let visible = 0;
      grid.querySelectorAll('.work-tile').forEach((tile) => {
        const show = !q || String(tile.dataset.name || '').includes(q);
        tile.style.display = show ? '' : 'none';
        if (show) visible++;
      });
      const empty = $(isQuest ? '#work-quest-empty' : '#work-idle-empty');
      if (empty) empty.style.display = visible ? 'none' : '';
      return;
    }
    if (event.target.id === 'coll-pick-search') {
      const q = event.target.value.trim().toLowerCase();
      const grid = $('#coll-pick-grid');
      if (!grid) return;
      let visible = 0;
      grid.querySelectorAll('.coll-pick').forEach((tile) => {
        const show = !q || String(tile.dataset.name || '').includes(q);
        tile.style.display = show ? '' : 'none';
        if (show) visible++;
      });
      const empty = $('#coll-pick-empty');
      if (empty) empty.style.display = visible ? 'none' : '';
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { closeModal(); setNavOpen(false); }
    if (event.key === '/' && state.token && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      event.preventDefault();
      setView('search', { navKey: 'search' }).then(() => $('#search-input')?.focus());
    }
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[role="button"][data-action]')) {
      event.preventDefault();
      handleAction(event.target);
    }
  });

  document.addEventListener('error', (event) => {
    if (event.target?.tagName === 'IMG' && event.target.src !== PLACEHOLDER) {
      event.target.src = PLACEHOLDER;
    }
  }, true);

  window.addEventListener('focus', () => {
    if (!state.token) return;
    loadBootstrap().catch(() => {});
  });

  window.addEventListener('resize', () => {
    if (window.innerWidth > 900) setNavOpen(false);
  });
}

function startTicker() {
  setInterval(() => {
    $$('[data-ends]').forEach((element) => {
      element.textContent = clock(Number(element.dataset.ends) - serverNow());
    });
    $$('[data-progress-start]').forEach((element) => {
      const start = Number(element.dataset.progressStart);
      const end = Number(element.dataset.progressEnd);
      if (end > start) element.style.width = `${percent(serverNow() - start, end - start)}%`;
    });
  }, 1000);
}

// ===== Live content updates =====
// The server publishes its build stamp; when it moves past the stamp this page
// was served with, offer a one-click reload instead of a blocking modal.
const CLIENT_BUILD = String(document.querySelector('meta[name="oshi-build"]')?.content || '').trim();
let updateWatchTimer = null;
let updatePromptShown = false;

function showUpdateChip(info) {
  if (updatePromptShown) return;
  updatePromptShown = true;
  const host = $('.top-actions');
  if (!host) return;
  const chip = document.createElement('button');
  chip.id = 'update-chip';
  chip.className = 'update-chip';
  chip.type = 'button';
  chip.title = info?.notes || 'A new build is live on the server.';
  chip.innerHTML = `${icon('refresh')} <span>UPDATE READY · RELOAD</span>`;
  chip.addEventListener('click', () => window.location.reload());
  host.insertBefore(chip, host.firstChild);
}

async function checkForUpdate() {
  if (!state.token) return;
  try {
    const data = await api('/version');
    if (!data?.build || !CLIENT_BUILD || data.build === CLIENT_BUILD) return;
    showUpdateChip({ notes: data.shellNotes || '' });
  } catch (_) {
    // Never disturb the player over a failed version probe.
  }
}

function startUpdateWatch() {
  if (updateWatchTimer) return;
  checkForUpdate();
  updateWatchTimer = setInterval(checkForUpdate, 5 * 60 * 1000);
  window.addEventListener('focus', checkForUpdate);
}

// ===== Presence heartbeat =====
// Online state on the moderation console is driven by this ping: idle players
// make no other API calls, so without it an open tab would drop offline.
function beatPresence() {
  if (!state.token) return;
  api('/ping').then((data) => {
    if (data?.upkeepReceipt) showUpkeepReceipt(data.upkeepReceipt);
  }).catch(() => {});
}

function startPresencePing() {
  if (!state.pingTimer) state.pingTimer = setInterval(beatPresence, 10000);
  if (!state.pingBound) {
    state.pingBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      beatPresence();
      if (state.token) checkForUpdate();
    });
  }
  beatPresence();
}

function stopPresencePing() {
  if (!state.pingTimer) return;
  clearInterval(state.pingTimer);
  state.pingTimer = null;
}

// Called by the desktop shell before it exits (and Android onDestroy), so the
// moderator sees the player drop immediately instead of after the TTL.
window.oshiLeave = async () => {
  if (!state.token) return;
  try {
    await api('/ping?bye=1');
  } catch (_) {
    /* best effort */
  }
};

// ===== Native shell updater =====
// When the desktop shell finds a newer GitHub release it locks the game behind
// this unskippable overlay: download progress, then INSTALL & RESTART (shows
// "Installing update, please wait..." while the shell quits into NSIS).
function initShellUpdater() {
  const shell = window.oshiShell;
  const overlay = $('#update-overlay');
  if (!shell || !overlay || typeof shell.onUpdateState !== 'function') return;
  const titleEl = $('#update-title');
  const msgEl = $('#update-message');
  const barEl = $('#update-bar');
  const pctEl = $('#update-percent');
  const actionEl = $('#update-action');
  let current = { status: 'idle', version: '' };
  let busy = false;

  function render(state) {
    if (!state || !state.status || state.status === 'idle') {
      overlay.classList.add('hidden');
      return;
    }
    current = state;
    const version = state.version ? ` (v${state.version})` : '';
    overlay.classList.remove('hidden', 'is-installing', 'is-error');
    overlay.dataset.status = state.status;
    const pct = Math.max(0, Math.min(100, Number(state.percent) || 0));
    barEl.style.width = `${pct}%`;
    actionEl.classList.add('hidden');

    if (state.status === 'available' || state.status === 'downloading') {
      titleEl.textContent = 'Downloading update';
      msgEl.textContent = `A new version${version} of Oshi Oshi is required. The game stays locked until the update is finished.`;
      pctEl.classList.remove('hidden');
      pctEl.textContent = state.status === 'downloading' ? `${Math.round(pct)}%` : 'STARTING…';
    } else if (state.status === 'downloaded') {
      titleEl.textContent = 'Update ready';
      msgEl.textContent = `Version${version} has been downloaded. Install it now to keep playing — the game will restart automatically.`;
      pctEl.classList.remove('hidden');
      pctEl.textContent = '100%';
      actionEl.textContent = 'INSTALL & RESTART';
      actionEl.classList.remove('hidden');
    } else if (state.status === 'installing') {
      titleEl.textContent = 'Installing update';
      msgEl.textContent = 'Please wait — do not close the game. It will restart automatically when installation finishes.';
      pctEl.classList.remove('hidden');
      pctEl.textContent = 'INSTALLING…';
      overlay.classList.add('is-installing');
    } else if (state.status === 'error') {
      titleEl.textContent = 'Update failed';
      msgEl.textContent = state.error || 'The update could not be downloaded. Check your connection and try again.';
      actionEl.textContent = 'RETRY UPDATE';
      actionEl.classList.remove('hidden');
      overlay.classList.add('is-error');
    } else {
      overlay.classList.add('hidden');
    }
  }

  actionEl.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    const status = overlay.dataset.status;
    try {
      if (status === 'downloaded') {
        render({ status: 'installing', version: current.version });
        const ok = await shell.installUpdate?.();
        if (!ok) render({ status: 'error', version: current.version, error: 'Could not start the installer. Close and reopen the game to try again.' });
      } else if (status === 'error') {
        render({ status: 'available', version: current.version });
        const ok = await shell.retryUpdate?.();
        if (!ok) render({ status: 'error', version: current.version, error: 'Could not reach the update server. Check your connection and try again.' });
      }
    } catch (error) {
      render({ status: 'error', version: current.version, error: error?.message || 'Update failed.' });
    } finally {
      busy = false;
    }
  });

  shell.onUpdateState(render);
  shell.updateState?.().then(render).catch(() => {});
}

async function init() {
  hydrateIcons();
  bindEvents();
  // Window controls only exist inside the desktop shell (never in a browser).
  const shell = window.oshiShell;
  if (shell) {
    document.body.classList.add('shell-desktop');
    const canMin = typeof shell.minimize === 'function';
    const canQuit = typeof shell.quit === 'function';
    $('#top-min')?.classList.toggle('hidden', !canMin);
    $('#top-quit')?.classList.toggle('hidden', !canQuit);
    const loginControls = $('#login-window-controls');
    if (loginControls) {
      loginControls.classList.toggle('hidden', !(canMin || canQuit));
      $('.shell-minimize', loginControls)?.classList.toggle('hidden', !canMin);
      $('.shell-quit', loginControls)?.classList.toggle('hidden', !canQuit);
    }
    initShellUpdater();
  }
  updateAuthMode();
  startTicker();
  await loadSpotlight();
  // The native shells serve their own cache policy; registering a service
  // worker there would pin stale assets and defeat live updates.
  if ('serviceWorker' in navigator && !window.oshiShell) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
  startUpdateWatch();
}

document.addEventListener('DOMContentLoaded', init);
