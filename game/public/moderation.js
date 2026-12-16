'use strict';
/* Oshi Oshi Moderation Console client. Talks to /api/moderation/* with a
   short-lived token issued by the moderation password, and keeps a live SSE
   feed open while the Overview section is visible. */

const APP_KEY = 'oshi-oshi-native-client-2026-v1'; // same key the native shells send

const state = {
  token: sessionStorage.getItem('oshi_mod_token') || '',
  section: 'overview',
  overview: null,
  // Background media removals: id -> task from /moderation/media/removals
  mediaRemovals: {},
  removalSig: '',
  removalTimer: null,
  removalRunning: new Set(),
  removalReported: new Set(),
  players: { q: '', sort: 'worth', page: 1, total: 0, pages: 1, list: [] },
  dossier: null,
  dossierTab: 'account',
  announcements: { list: [], kinds: [], totalPlayers: 0 },
  annEdit: null,
  chat: { list: [], busy: false },
  catalog: { tab: 'media', q: '', type: 'ALL', source: 'ALL', rarity: '', page: 1, pages: 1, total: 0, items: [], recent: false },
  banners: null,
  economy: null,
  monitor: null,
  drops: null,
  dropsTimer: null,
  gameConfig: null,
  gsSaved: null,
  gsDirty: false,
  gsCategory: 'rewards',
  db: null,
  settings: null,
  logs: { logs: [], events: [] },
  es: null,
  poll: null
};

const SECTIONS = {
  overview: ['SYSTEM TELEMETRY', 'Overview & Live'],
  players: ['ACCOUNT CONTROL', 'Players'],
  announcements: ['BROADCAST UPLINK', 'Announcements'],
  chat: ['OPEN FREQUENCY', 'Global Chat'],
  catalog: ['ARCHIVE DATABASE', 'Anime & Manga DB'],
  banners: ['SUMMON PROTOCOL', 'Banners & Pity'],
  economy: ['MARKET & MATCHES', 'Economy & Matches'],
  monitor: ['EYES ON SERVER', 'Watch & Monitor'],
  drops: ['CHARACTER DROPS', 'Live Drops'],
  gamesettings: ['GLOBAL TUNING', 'Game Settings'],
  database: ['PERSISTENCE LAYER', 'Database'],
  server: ['HOST CONFIGURATION', 'Server Controls'],
  logs: ['DIAGNOSTICS', 'Logs']
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[char]));
}
// Attribute-context escaping (kept as an alias so templates can read clearly).
function attr(value) {
  return esc(value);
}
function num(value) { return new Intl.NumberFormat('en-US').format(Math.round(Number(value) || 0)); }
function bytes(value) {
  const n = Number(value) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1073741824) return `${(n / 1048576).toFixed(1)} MB`;
  return `${(n / 1073741824).toFixed(2)} GB`;
}
function timeAgo(stamp) {
  const diff = Math.max(0, Date.now() - Number(stamp || 0));
  if (diff < 60000) return 'just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}h ago`;
  return `${Math.floor(diff / 86400000)}d ago`;
}
function clock(ms) {
  const total = Math.max(0, Math.floor(Number(ms) || 0));
  const d = Math.floor(total / 86400000);
  const h = Math.floor((total % 86400000) / 3600000);
  const m = Math.floor((total % 3600000) / 60000);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m ${Math.floor((total % 60000) / 1000)}s`;
}
function currency(value, type = 'yen') {
  return type === 'ken' ? `${num(value)} KEN` : `¥${num(value)}`;
}
function initials(value) {
  const text = String(value || 'M').trim();
  const parts = text.split(/[\s_-]+/).filter(Boolean);
  return (parts.length > 1 ? parts[0][0] + parts[1][0] : text.slice(0, 2)).toUpperCase();
}
function debounce(fn, ms = 280) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

// ===== transport =====
async function api(path, options = {}) {
  const headers = {
    Accept: 'application/json',
    'X-Oshi-App-Key': APP_KEY,
    'X-Oshi-Client': 'electron'
  };
  if (state.token) headers['X-Moderation-Token'] = state.token;
  if (options.raw) {
    headers['Content-Type'] = 'application/octet-stream';
  } else if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  let response;
  try {
    response = await fetch(`/api${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.raw ? options.body : (options.body !== undefined ? JSON.stringify(options.body) : undefined)
    });
  } catch (_) {
    throw new Error('Cannot reach the game server.');
  }
  if (response.status === 401) {
    lockConsole('Moderation session expired. Sign in again.');
    throw new Error('Session expired.');
  }
  let data = null;
  const text = await response.text();
  if (text) { try { data = JSON.parse(text); } catch (_) { data = null; } }
  if (!response.ok) {
    const error = new Error(data?.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function toast(message, kind = '') {
  const root = $('#mod-toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `mod-toast ${kind}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

// ===== modal / confirm =====
function closeModal() { $('#modal-root').innerHTML = ''; }

function openModal(html) {
  const root = $('#modal-root');
  root.innerHTML = `<div class="confirm-overlay"><div class="confirm-card">${html}</div></div>`;
  $('.confirm-overlay', root).addEventListener('click', (event) => {
    if (event.target.classList.contains('confirm-overlay')) closeModal();
  });
  hydrateIcons(root);
  return root;
}
function hydrateIcons(root = document) {
  // icons are already inline <svg><use>; nothing to swap, kept for symmetry
  void root;
}

function confirmBox(message, options = {}) {
  return new Promise((resolve) => {
    const root = $('#modal-root');
    root.innerHTML = `
      <div class="confirm-overlay">
        <div class="confirm-card" role="alertdialog" aria-modal="true">
          <p class="eyebrow">${esc(options.eyebrow || 'CONFIRM ACTION')}</p>
          <h3>${esc(options.title || 'Are you sure?')}</h3>
          <p>${esc(message)}</p>
          ${options.detail ? `<p class="mono" style="margin-top:8px;color:var(--muted-2);font-size:11px">${esc(options.detail)}</p>` : ''}
          <div class="confirm-actions">
            <button class="btn btn-ghost" data-no>CANCEL</button>
            <button class="btn ${options.danger ? 'btn-danger' : 'btn-primary'}" data-yes>${esc(options.confirmLabel || 'CONFIRM')}</button>
          </div>
        </div>
      </div>`;
    const finish = (value) => { root.innerHTML = ''; resolve(value); };
    $('[data-yes]', root).addEventListener('click', () => finish(true));
    $('[data-no]', root).addEventListener('click', () => finish(false));
    $('.confirm-overlay', root).addEventListener('click', (event) => {
      if (event.target.classList.contains('confirm-overlay')) finish(false);
    });
    $('[data-yes]', root).focus();
  });
}

// ===== markdown (announcements preview) =====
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
      `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  return out.replace(/\u0001(\d+)\u0001/g, (_, i) => `<code>${codes[Number(i)]}</code>`);
}
function renderMarkdown(text) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let para = [], list = '', listItems = [], quote = [], fenced = false, code = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${mdInline(para.join('\n')).replace(/\n/g, '<br>')}</p>`); para = []; } };
  const flushList = () => { if (list) { out.push(`<${list}>${listItems.map((i) => `<li>${mdInline(i)}</li>`).join('')}</${list}>`); list = ''; listItems = []; } };
  const flushQuote = () => { if (quote.length) { out.push(`<blockquote>${quote.map(mdInline).join('<br>')}</blockquote>`); quote = []; } };
  const flushAll = () => { flushPara(); flushList(); flushQuote(); };
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (/^\s*```/.test(line)) {
      if (fenced) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = []; fenced = false; }
      else { flushAll(); fenced = true; }
      continue;
    }
    if (fenced) { code.push(raw); continue; }
    if (!line.trim()) { flushAll(); continue; }
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    if (heading) { flushAll(); out.push(`<h${heading[1].length + 2}>${mdInline(heading[2])}</h${heading[1].length + 2}>`); continue; }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(line.trim())) { flushAll(); out.push('<hr>'); continue; }
    const quoted = /^>\s?(.*)$/.exec(line);
    if (quoted) { flushPara(); flushList(); quote.push(quoted[1]); continue; }
    const bullet = /^[-*]\s+(.+)$/.exec(line);
    if (bullet) { flushPara(); flushQuote(); if (list !== 'ul') { flushList(); list = 'ul'; } listItems.push(bullet[1]); continue; }
    const ordered = /^\d+\.\s+(.+)$/.exec(line);
    if (ordered) { flushPara(); flushQuote(); if (list !== 'ol') { flushList(); list = 'ol'; } listItems.push(ordered[1]); continue; }
    if (list || quote.length) flushAll();
    para.push(line);
  }
  if (fenced && code.length) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  flushAll();
  return out.join('') || '<p>Nothing here yet.</p>';
}

// ===== auth =====
async function unlock(password) {
  const data = await api('/moderation/login', { method: 'POST', body: { password } });
  state.token = data.token;
  sessionStorage.setItem('oshi_mod_token', data.token);
  sessionStorage.setItem('oshi_mod_expires', String(data.expiresAt || 0));
  enterConsole();
}

function lockConsole(message = '') {
  state.token = '';
  sessionStorage.removeItem('oshi_mod_token');
  sessionStorage.removeItem('oshi_mod_expires');
  stopStream();
  clearInterval(state.poll);
  state.poll = null;
  stopRemovalPoll();
  stopDropsAdminPoll();
  state.mediaRemovals = {};
  state.removalSig = '';
  $('#mod-app').classList.add('hidden');
  $('#mod-login').classList.remove('hidden');
  if (message) $('#mod-login-error').textContent = message;
}

async function restoreSession() {
  if (!state.token) return false;
  try {
    const data = await api('/moderation/session');
    return Boolean(data.valid);
  } catch (_) {
    return false;
  }
}

function enterConsole() {
  $('#mod-login').classList.add('hidden');
  $('#mod-app').classList.remove('hidden');
  $('#mod-login-error').textContent = '';
  goto(state.section || 'overview');
  startStream();
}

// ===== navigation =====
function goto(section) {
  if (!SECTIONS[section]) section = 'overview';
  state.section = section;
  $$('.mod-link').forEach((btn) => btn.classList.toggle('active', btn.dataset.section === section));
  const [eyebrow, title] = SECTIONS[section];
  $('#mod-eyebrow').textContent = eyebrow;
  $('#mod-title').textContent = title;
  $('#mod-main').innerHTML = `<div class="panel"><div class="panel-body"><div class="empty"><span class="spin"></span><br><br>Loading ${esc(title.toLowerCase())}…</div></div></div>`;
  loadSection(section);
}

async function loadSection(section) {
  try {
    if (section === 'overview') await loadOverview();
    else if (section === 'players') await loadPlayers();
    else if (section === 'announcements') await loadAnnouncements();
    else if (section === 'chat') await loadChat();
    else if (section === 'catalog') await loadCatalog();
    else if (section === 'banners') await loadBanners();
    else if (section === 'economy') await loadEconomy();
    else if (section === 'monitor') await loadMonitor();
    else if (section === 'drops') await loadDrops();
    else if (section === 'gamesettings') await loadGameSettings();
    else if (section === 'database') await loadDb();
    else if (section === 'server') await loadSettings();
    else if (section === 'logs') await loadLogs();
  } catch (error) {
    $('#mod-main').innerHTML = `<div class="panel"><div class="panel-body"><div class="empty"><strong>Could not load this section.</strong>${esc(error.message)}</div></div></div>`;
  }
  // Re-attach to a removal still running when we come back to the section.
  if (runningRemovalCount()) ensureRemovalPoll();
}

// ===== SSE live feed =====
function startStream() {
  if (state.es) return;
  try {
    const es = new EventSource(`/api/moderation/stream?token=${encodeURIComponent(state.token)}`);
    state.es = es;
    es.addEventListener('open', () => setLive(true));
    es.addEventListener('close', () => setLive(false));
    es.addEventListener('snapshot', (event) => {
      try {
        const data = JSON.parse(event.data);
        state.liveOnline = data.online || [];
        state.liveEvents = data.events || [];
        state.liveLogs = data.logs || [];
        if (state.section === 'overview') renderOverviewLive(); else if (state.section === 'monitor') renderMonitorLive();
      } catch (_) {}
    });
    es.addEventListener('event', (event) => {
      try {
        const entry = JSON.parse(event.data);
        state.liveEvents = [entry, ...(state.liveEvents || [])].slice(0, 150);
        if (state.section === 'overview') renderOverviewLive(); else if (state.section === 'monitor') renderMonitorLive();
      } catch (_) {}
    });
    es.addEventListener('presence', (event) => {
      try {
        state.liveOnline = JSON.parse(event.data) || [];
        if (state.section === 'overview') renderOverviewLive(); else if (state.section === 'monitor') renderMonitorLive();
        paintOnlineChip();
      } catch (_) {}
    });
    es.addEventListener('log', (event) => {
      try {
        state.liveLogs = [JSON.parse(event.data), ...(state.liveLogs || [])].slice(0, 100);
        if (state.section === 'overview') renderOverviewLive(); else if (state.section === 'monitor') renderMonitorLive();
      } catch (_) {}
    });
    es.onerror = () => setLive(false);
  } catch (_) {
    setLive(false);
  }
}

function stopStream() {
  if (state.es) { try { state.es.close(); } catch (_) {} state.es = null; }
  setLive(false);
}

function setLive(on) {
  $('#mod-live-dot').classList.toggle('on', Boolean(on));
  $('#mod-live-label').textContent = on ? 'LIVE FEED' : 'RECONNECTING…';
}

function paintOnlineChip() {
  const count = (state.liveOnline || []).length;
  const chip = $('#mod-online-chip');
  if (chip) chip.textContent = `${count} ONLINE`;
}

// ===== overview =====
async function loadOverview() {
  const data = await api('/moderation/overview');
  state.overview = data;
  if (!state.liveOnline) state.liveOnline = data.online || [];
  if (!state.liveEvents) state.liveEvents = [];
  if (!state.liveLogs) state.liveLogs = [];
  $('#mod-uptime').textContent = `UP ${clock(data.uptimeSec * 1000)}`;
  paintOnlineChip();

  const o = data;
  $('#mod-main').innerHTML = `
    <div class="grid grid-4">
      <div class="metric is-hot"><div class="metric-label"><span>Players</span><span>USERS</span></div><div class="metric-value">${num(o.users.total)}</div><div class="metric-sub">${num(o.users.banned)} BANNED · ${num(o.users.muted)} MUTED</div></div>
      <div class="metric is-good"><div class="metric-label"><span>Online now</span><span>LIVE</span></div><div class="metric-value" id="ov-online">${num(o.onlineCount)}</div><div class="metric-sub">ACTIVE IN LAST 2 MIN</div></div>
      <div class="metric"><div class="metric-label"><span>Catalogue</span><span>ARCHIVE</span></div><div class="metric-value">${num(o.catalog.totalMedia)}<small> titles</small></div><div class="metric-sub">${num(o.catalog.animeCount)} ANIME · ${num(o.catalog.mangaCount)} MANGA</div></div>
      <div class="metric"><div class="metric-label"><span>Characters</span><span>INDEX</span></div><div class="metric-value">${num(o.catalog.totalCharacters)}</div><div class="metric-sub">${num(o.catalog.rarities.Legendary || 0)} LEGENDARY · ${num(o.catalog.rarities.Epic || 0)} EPIC</div></div>
      <div class="metric is-warn"><div class="metric-label"><span>Yen in circulation</span><span>ECONOMY</span></div><div class="metric-value">${num(o.users.totalYen)}</div><div class="metric-sub">${o.net24h.yen >= 0 ? '+' : ''}${num(o.net24h.yen)} LAST 24H</div></div>
      <div class="metric is-warn"><div class="metric-label"><span>Ken in circulation</span><span>ECONOMY</span></div><div class="metric-value">${num(o.users.totalKen)}</div><div class="metric-sub">${o.net24h.ken >= 0 ? '+' : ''}${num(o.net24h.ken)} LAST 24H</div></div>
      <div class="metric"><div class="metric-label"><span>Database</span><span>DISK</span></div><div class="metric-value">${bytes(o.db.sizeBytes)}</div><div class="metric-sub">WAL ${bytes(o.db.walBytes)} · SEED ${bytes(o.db.seedBytes)}</div></div>
      <div class="metric"><div class="metric-label"><span>Process</span><span>NODE</span></div><div class="metric-value">${o.memoryMb}<small> MB</small></div><div class="metric-sub">HEAP ${o.heapMb} MB · UP ${clock(o.uptimeSec * 1000)}</div></div>
    </div>

    <div class="grid grid-3">
      <div class="panel" style="grid-column: span 2">
        <div class="panel-head"><h3>Live action feed</h3><span class="chip cyan">REAL-TIME</span></div>
        <div class="panel-body tight"><div class="feed" id="ov-feed"></div></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Who is online</h3><span class="chip green" id="ov-online-count">${num(o.onlineCount)}</span></div>
        <div class="panel-body"><div class="online-list" id="ov-online-list"></div></div>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Live server activity</h3><span class="chip">${num(o.active.roster)} ROSTER</span></div>
        <div class="panel-body">
          <div class="kv-grid">
            <div class="kv"><span>Active roster</span><strong>${num(o.active.roster)}</strong></div>
            <div class="kv"><span>Runaways</span><strong>${num(o.active.runaway)}</strong></div>
            <div class="kv"><span>Auctions</span><strong>${num(o.active.auctions)}</strong></div>
            <div class="kv"><span>Market listings</span><strong>${num(o.active.listings)}</strong></div>
            <div class="kv"><span>Guess lobbies</span><strong>${num(o.active.lobbies)}</strong></div>
            <div class="kv"><span>Quests / Idle</span><strong>${num(o.active.quests)} / ${num(o.active.idle)}</strong></div>
            <div class="kv"><span>Chat messages</span><strong>${num(o.active.chatMessages)}</strong></div>
            <div class="kv"><span>Announcements</span><strong>${num(o.active.announcements)}</strong></div>
          </div>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Server console</h3><button class="btn btn-ghost btn-sm" data-goto="logs">OPEN LOGS</button></div>
        <div class="panel-body tight"><div class="feed" id="ov-logs"></div></div>
      </div>
    </div>`;
  renderOverviewLive();
}

function renderOverviewLive() {
  const feed = $('#ov-feed');
  if (feed) {
    const items = state.liveEvents || [];
    feed.innerHTML = items.length ? items.slice(0, 60).map(eventRow).join('')
      : '<div class="empty">No events yet. Actions appear here the moment they happen.</div>';
  }
  const logs = $('#ov-logs');
  if (logs) {
    const rows = (state.liveLogs || []).slice(0, 30);
    logs.innerHTML = rows.length ? rows.map((log) => `
      <div class="feed-item">
        <span class="feed-icon ${log.level === 'error' ? 'k-error' : ''}">${log.level === 'error' ? '!' : 'i'}</span>
        <div class="feed-body"><p style="font-family:var(--mono);font-size:11px">${esc(log.message).slice(0, 300)}</p><span>${timeAgo(log.ts)}</span></div>
      </div>`).join('') : '<div class="empty">Console is quiet.</div>';
  }
  const list = $('#ov-online-list');
  if (list) {
    const online = state.liveOnline || [];
    list.innerHTML = online.length ? online.map((item) => `
      <div class="online-card">
        <span class="online-avatar">${esc(initials(item.displayName))}</span>
        <div class="online-main">
          <strong>${esc(item.displayName)}</strong>
          <span>@${esc(item.username)} · LVL ${num(item.level)} · ${esc(item.platform || 'app')}</span>
        </div>
        <button class="btn btn-danger btn-xs" data-kick-online="${esc(item.userId)}">KICK</button>
      </div>
      <div class="cell-sub" style="padding:0 3px 4px">${esc(item.ip || '')} · ${esc(item.lastAction || '')} · ${timeAgo(item.lastSeen)}</div>`).join('')
      : '<div class="empty">Nobody is connected right now.</div>';
    const count = $('#ov-online-count');
    if (count) count.textContent = num(online.length);
    const metric = $('#ov-online');
    if (metric) metric.textContent = num(online.length);
  }
}

function eventRow(entry) {
  const kind = String(entry.kind || 'system');
  const glyph = {
    summon: 'S', moderation: 'M', announcement: 'A', transfer: '$', gift: '+',
    error: '!', account: 'U', login: 'L', market: '$', auction: 'B', import: 'I',
    presence: 'O', chat: '#', notification: 'N', quest: 'Q', daily: 'D',
    weekly: 'W', exchange: 'X', runaway: '!', care: '+', level: '^',
    gamble: '%', guess: '?', trivia: '?', reflex: '!', idle: 'T', chest: '*'
  }[kind] || '•';
  const who = entry.displayName || entry.username;
  return `
    <div class="feed-item">
      <span class="feed-icon k-${esc(kind)}">${glyph}</span>
      <div class="feed-body">
        <p>${who ? `<strong>${esc(who)}</strong> · ` : ''}${esc(entry.message || kind)}</p>
        <span>${esc(kind.toUpperCase())}${entry.platform ? ` · ${esc(entry.platform)}` : ''} · ${timeAgo(entry.ts)}</span>
      </div>
    </div>`;
}

// ===== players =====
async function loadPlayers() {
  const { q, sort, page } = state.players;
  const data = await api(`/moderation/players?q=${encodeURIComponent(q)}&sort=${encodeURIComponent(sort)}&page=${page}&limit=40`);
  state.players.list = data.players || [];
  state.players.total = data.total;
  state.players.pages = data.pages;
  renderPlayers();
  if (state.dossier) loadDossier(state.dossier.player.id, true);
}

function renderPlayers() {
  const { list, q, sort, page, pages, total } = state.players;
  $('#mod-main').innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <h3>Player directory</h3>
        <span class="chip">${num(total)} TOTAL</span>
      </div>
      <div class="panel-body">
        <div class="toolbar">
          <input class="input grow" id="pl-search" placeholder="Search username, display name or id…" value="${esc(q)}">
          <select class="input" id="pl-sort" style="width:auto">
            <option value="worth" ${sort === 'worth' ? 'selected' : ''}>NET WORTH</option>
            <option value="online" ${sort === 'online' ? 'selected' : ''}>ONLINE FIRST</option>
            <option value="power" ${sort === 'power' ? 'selected' : ''}>POWER</option>
            <option value="newest" ${sort === 'newest' ? 'selected' : ''}>NEWEST</option>
          </select>
        </div>
      </div>
      <div class="table-wrap">
        <table class="mod-table">
          <thead><tr><th>Player</th><th>Status</th><th class="num">Level</th><th class="num">Roster</th><th class="num">Power</th><th class="num">Net worth</th><th>Last seen</th></tr></thead>
          <tbody>
            ${list.length ? list.map((p) => `
              <tr class="clickable" data-player="${esc(p.id)}">
                <td>
                  <div class="cell-main">
                    <span class="dot ${p.online ? 'on' : ''} ${p.isBanned ? 'banned' : ''} ${p.isMuted ? 'muted-dot' : ''}"></span>
                    <div><strong>${esc(p.displayName)}</strong><div class="cell-sub">@${esc(p.username)}</div></div>
                  </div>
                </td>
                <td>${p.isBanned ? '<span class="chip red">BANNED</span>' : p.isMuted ? '<span class="chip gold">MUTED</span>' : p.online ? `<span class="chip green">${esc((p.platform || 'app').toUpperCase())}</span>` : '<span class="chip">OFFLINE</span>'}</td>
                <td class="num">${num(p.level)}</td>
                <td class="num">${num(p.rosterCount)}/${num(p.rosterSlots)}</td>
                <td class="num">${num(p.power)}</td>
                <td class="num">${currency(p.totalWorth)}</td>
                <td class="cell-sub">${timeAgo(p.lastSeen)}</td>
              </tr>`).join('') : '<tr><td colspan="7"><div class="empty">No players match that search.</div></td></tr>'}
          </tbody>
        </table>
      </div>
      <div class="pager">
        <span>PAGE ${num(page)} / ${num(pages)}</span>
        <div class="row">
          <button class="btn btn-ghost btn-sm" id="pl-prev" ${page <= 1 ? 'disabled' : ''}>PREV</button>
          <button class="btn btn-ghost btn-sm" id="pl-next" ${page >= pages ? 'disabled' : ''}>NEXT</button>
        </div>
      </div>
    </div>
    <div id="dossier-slot"></div>`;
  if (state.dossier) renderDossier();
}

async function loadDossier(userId, keepScroll = false) {
  state.dossier = { player: { id: userId } };
  const data = await api(`/moderation/players/${encodeURIComponent(userId)}`);
  state.dossier = data;
  if (state.section === 'players') {
    renderDossier();
    if (!keepScroll) $('#dossier-slot')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function renderDossier() {
  const slot = $('#dossier-slot');
  if (!slot || !state.dossier) return;
  const d = state.dossier;
  const p = d.player;
  const tabs = [
    ['account', 'ACCOUNT'], ['roster', 'ROSTER'], ['pity', 'PITY'],
    ['cooldowns', 'COOLDOWNS'], ['economy', 'TRANSACTIONS'], ['activity', 'ACTIVITY'], ['summons', 'SUMMON LOG']
  ];
  slot.innerHTML = `
    <div class="panel" style="margin-top:16px; border-color: rgba(76,215,246,.24)">
      <div class="panel-head">
        <div class="row">
          <span class="online-avatar">${esc(initials(p.displayName))}</span>
          <div>
            <h3>${esc(p.displayName)} <span class="cell-sub">@${esc(p.username)}</span></h3>
            <div class="cell-sub">${esc(p.id)}</div>
          </div>
        </div>
        <div class="row">
          ${p.isBanned ? '<span class="chip red">BANNED</span>' : (p.isMuted ?? (Number(p.mutedUntil || 0) === -1 || Number(p.mutedUntil || 0) > Date.now())) ? '<span class="chip gold">MUTED</span>' : p.online ? '<span class="chip green">ONLINE</span>' : '<span class="chip">OFFLINE</span>'}
          <button class="btn btn-ghost btn-sm" data-dossier-close>CLOSE</button>
        </div>
      </div>
      <div class="panel-body">
        <div class="tabs" style="margin-bottom:14px">
          ${tabs.map(([id, label]) => `<button class="tab ${state.dossierTab === id ? 'active' : ''}" data-dossier-tab="${id}">${label}</button>`).join('')}
        </div>
        <div id="dossier-body">${dossierTabHtml(d, state.dossierTab)}</div>
      </div>
    </div>`;
}

function dossierTabHtml(d, tab) {
  const p = d.player;
  if (tab === 'account') {
    const mutedUntil = Number(p.mutedUntil || 0);
    // Server sends isMuted; the fallback keeps the buttons correct even if an
    // older cached response omits it (the original grayed-out UNMUTE bug).
    const isMuted = p.isMuted ?? (mutedUntil === -1 || mutedUntil > Date.now());
    const mutedLabel = mutedUntil === -1 ? 'PERMANENT' : mutedUntil > Date.now() ? new Date(mutedUntil).toLocaleString() : 'NOT MUTED';
    return `
      <div class="detail-grid">
        <form class="stack" id="dossier-account-form">
          <div class="grid grid-2">
            <label class="field"><span>DISPLAY NAME</span><input class="input" name="displayName" value="${esc(p.displayName)}" maxlength="30"></label>
            <label class="field"><span>USERNAME</span><input class="input" name="username" value="${esc(p.username)}" pattern="[A-Za-z0-9_]{3,20}"></label>
            <label class="field"><span>YEN</span><input class="input" name="yen" type="number" min="0" value="${p.yen}"></label>
            <label class="field"><span>KEN</span><input class="input" name="ken" type="number" min="0" value="${p.ken}"></label>
            <label class="field"><span>LEVEL</span><input class="input" name="level" type="number" min="1" max="100" value="${p.level}"></label>
            <label class="field"><span>EXP</span><input class="input" name="exp" type="number" min="0" value="${p.exp}"></label>
            <label class="field"><span>ROSTER SLOTS</span><input class="input" name="rosterSlots" type="number" min="1" value="${p.rosterSlots}"></label>
            <label class="field"><span>RESET PASSWORD (OPTIONAL)</span><input class="input" name="password" type="password" placeholder="leave blank to keep"></label>
          </div>
          <div class="row">
            <button class="btn btn-primary" type="submit">SAVE ACCOUNT</button>
            <span class="cell-sub">MUTE: ${esc(mutedLabel)}</span>
          </div>
        </form>
        <div class="stack">
          <div class="panel"><div class="panel-head"><h3>Stats</h3></div><div class="panel-body">
            <div class="kv-grid">
              <div class="kv"><span>Power</span><strong>${num(d.stats?.power)}</strong></div>
              <div class="kv"><span>Characters</span><strong>${num(d.stats?.count)}</strong></div>
              <div class="kv"><span>Sessions</span><strong>${num(p.activeSessions)}</strong></div>
              <div class="kv"><span>Joined</span><strong>${new Date(p.createdAt).toLocaleDateString()}</strong></div>
            </div>
          </div></div>
          <div class="panel">
            <div class="panel-head"><h3>Chat mute</h3><span class="chip ${isMuted ? 'gold' : ''}">${isMuted ? (mutedUntil === -1 ? 'MUTED FOREVER' : 'MUTED') : 'NOT MUTED'}</span></div>
            <div class="panel-body stack">
              <p class="cell-sub" style="line-height:1.55">Mute only blocks sending messages in Global Chat. The player can still sign in, summon, trade, bid and play everything else. Timed mutes end by themselves; "forever" lasts until you unmute.</p>
              <div class="row">
                <button class="btn btn-ghost btn-sm" data-dossier-act="mute" ${isMuted ? 'disabled' : ''}>MUTE 24H</button>
                <button class="btn btn-ghost btn-sm" data-dossier-act="mute-forever" ${mutedUntil === -1 ? 'disabled' : ''}>MUTE FOREVER</button>
                <button class="btn btn-gold btn-sm" data-dossier-act="unmute" ${!isMuted ? 'disabled' : ''}>UNMUTE</button>
              </div>
            </div>
          </div>
          <div class="panel"><div class="panel-head"><h3>Moderation actions</h3></div><div class="panel-body stack">
            <div class="row">
              <button class="btn btn-ghost btn-sm" data-dossier-act="kick">FORCE LOGOUT</button>
            </div>
            <div class="row">
              <button class="btn btn-gold btn-sm" data-dossier-act="notify">SEND NOTIFICATION</button>
              <button class="btn btn-danger btn-sm" data-dossier-act="ban">${p.isBanned ? 'UNBAN' : 'BAN ACCOUNT'}</button>
              <button class="btn btn-danger btn-sm" data-dossier-act="delete">DELETE PLAYER</button>
            </div>
          </div></div>
        </div>
      </div>`;
  }

  if (tab === 'roster') {
    return `
      <div class="row-between" style="margin-bottom:12px">
        <span class="cell-sub">${d.roster.length} character(s)</span>
        <button class="btn btn-primary btn-sm" data-dossier-act="give-char">${'+ GIVE CHARACTER'}</button>
      </div>
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>Character</th><th>Rarity</th><th class="num">Lv</th><th class="num">Stars</th><th class="num">Hunger</th><th class="num">Energy</th><th>Status</th><th></th></tr></thead>
        <tbody>
          ${d.roster.length ? d.roster.map((row) => `
            <tr>
              <td><div class="cell-main"><div><strong>${esc(row.character?.name || 'Unknown')}</strong><div class="cell-sub">${esc(row.character?.animeTitle || '')}</div></div></div></td>
              <td><span class="tag ${esc(row.rarity)}">${esc(row.rarity)}</span></td>
              <td class="num">${num(row.level)}</td>
              <td class="num">${num(row.stars)}</td>
              <td class="num">${num(row.hunger)}</td>
              <td class="num">${num(row.energy)}</td>
              <td>${row.busy ? `<span class="chip gold">${esc(String(row.busy.kind).toUpperCase())}</span>` : `<span class="chip ${row.status === 'runaway' ? 'red' : 'green'}">${esc(String(row.status || 'active').toUpperCase())}</span>`}</td>
              <td>
                <div class="row" style="gap:5px;justify-content:flex-end">
                  <button class="btn btn-ghost btn-xs" data-roster-edit="${row.id}">EDIT</button>
                  <button class="btn btn-danger btn-xs" data-roster-remove="${row.id}">REMOVE</button>
                </div>
              </td>
            </tr>`).join('') : '<tr><td colspan="8"><div class="empty">No characters owned.</div></td></tr>'}
        </tbody>
      </table></div>`;
  }

  if (tab === 'pity') {
    return `
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>Banner</th><th class="num">Pulls</th><th class="num">Legendary pity</th><th class="num">Hard pity</th><th>Guarantee</th><th></th></tr></thead>
        <tbody>
          ${d.pity.length ? d.pity.map((row) => `
            <tr>
              <td>${esc(row.title || `Banner #${row.banner_id}`)} <span class="cell-sub">${row.active ? 'ACTIVE' : 'INACTIVE'}</span></td>
              <td class="num">${num(row.pulls)}</td>
              <td class="num">${num(row.legendary_pity)}</td>
              <td class="num">${num(row.hard_pity)}</td>
              <td>${row.guaranteed_featured ? '<span class="chip gold">ARMED</span>' : '<span class="chip">NONE</span>'}</td>
              <td><button class="btn btn-ghost btn-xs" data-pity-reset="${row.banner_id}">RESET</button></td>
            </tr>`).join('') : '<tr><td colspan="6"><div class="empty">No pity tracked yet.</div></td></tr>'}
        </tbody>
      </table></div>
      <div class="row" style="margin-top:12px"><button class="btn btn-ghost btn-sm" data-dossier-act="pity-reset-all">RESET ALL PITY</button></div>`;
  }

  if (tab === 'cooldowns') {
    const daily = d.daily || {};
    return `
      <div class="detail-grid">
        <div class="panel"><div class="panel-head"><h3>Reset cooldowns</h3></div><div class="panel-body">
          <div class="row">
            <button class="btn btn-ghost btn-sm" data-cooldown="daily">DAILY CLAIM</button>
            <button class="btn btn-ghost btn-sm" data-cooldown="weekly">WEEKLY CLAIM</button>
            <button class="btn btn-ghost btn-sm" data-cooldown="guess">GUESS</button>
            <button class="btn btn-ghost btn-sm" data-cooldown="marathon">GAUNTLET</button>
            <button class="btn btn-ghost btn-sm" data-cooldown="reflex">REFLEX</button>
            <button class="btn btn-ghost btn-sm" data-cooldown="mp">MULTIPLAYER</button>
            <button class="btn btn-ghost btn-sm" data-cooldown="pulls">PULL TIERS</button>
            <button class="btn btn-primary btn-sm" data-cooldown="all">RESET EVERYTHING</button>
          </div>
        </div></div>
        <div class="panel"><div class="panel-head"><h3>Collections & wishlist</h3></div><div class="panel-body">
          <div class="mini-list">
            ${d.collections.length ? d.collections.map((c) => `<div class="mini-row"><strong>${esc(c.name)}</strong><span>${esc(c.color || '')}</span></div>`).join('') : '<div class="empty">No collections.</div>'}
            ${d.wishlist.length ? d.wishlist.map((w) => `<div class="mini-row"><strong>${esc(w.name_full)}</strong><span>${esc(w.rarity)}</span></div>`).join('') : ''}
          </div>
        </div></div>
      </div>`;
  }

  if (tab === 'economy') {
    return `
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>When</th><th>Currency</th><th class="num">Amount</th><th>Reason</th></tr></thead>
        <tbody>
          ${d.transactions.length ? d.transactions.map((t) => `
            <tr><td class="cell-sub">${timeAgo(t.created_at)}</td><td>${esc(t.currency)}</td>
            <td class="num" style="color:${t.amount >= 0 ? 'var(--green)' : 'var(--red)'}">${t.amount >= 0 ? '+' : ''}${num(t.amount)}</td>
            <td class="cell-sub">${esc(t.reason)}</td></tr>`).join('') : '<tr><td colspan="4"><div class="empty">No transactions.</div></td></tr>'}
        </tbody>
      </table></div>`;
  }

  if (tab === 'activity') {
    return `<div class="mini-list">${d.activity.length ? d.activity.map((a) => `
      <div class="mini-row"><div><strong>${esc(a.message)}</strong><div class="cell-sub">${esc(a.kind)}</div></div><span>${timeAgo(a.created_at)}</span></div>`).join('') : '<div class="empty">No activity.</div>'}</div>`;
  }

  return `<div class="table-wrap"><table class="mod-table">
    <thead><tr><th>When</th><th>Character</th><th>Rarity</th><th>Source</th><th class="num">Cost</th></tr></thead>
    <tbody>
      ${d.summonLog.length ? d.summonLog.map((s) => `
        <tr><td class="cell-sub">${timeAgo(s.created_at)}</td><td>${esc(s.name_full || `#${s.character_id}`)}</td>
        <td><span class="tag ${esc(s.rarity)}">${esc(s.rarity)}</span></td><td class="cell-sub">${esc(s.source)}</td><td class="num">${num(s.cost)}</td></tr>`).join('') : '<tr><td colspan="5"><div class="empty">No summons.</div></td></tr>'}
    </tbody>
  </table></div>`;
}

// ===== announcements =====
async function loadAnnouncements() {
  const data = await api('/moderation/announcements');
  state.announcements = { list: data.announcements || [], kinds: data.kinds || [], totalPlayers: data.totalPlayers || 0 };
  renderAnnouncements();
}

function renderAnnouncements() {
  const { list, kinds, totalPlayers } = state.announcements;
  const editing = state.annEdit;
  $('#mod-main').innerHTML = `
    <div class="panel">
      <div class="panel-head"><h3>${editing ? (editing.id ? 'Edit announcement' : 'New announcement') : 'Published announcements'}</h3>
        <div class="row">${editing ? '<button class="btn btn-ghost btn-sm" data-ann-cancel>CANCEL</button>' : `<button class="btn btn-primary btn-sm" data-ann-new>${'+ NEW ANNOUNCEMENT'}</button>`}</div>
      </div>
      <div class="panel-body">
        ${editing ? `
          <div class="detail-grid">
            <form class="stack" id="ann-form">
              <label class="field"><span>TITLE</span><input class="input" name="title" maxlength="140" value="${esc(editing.title || '')}" required minlength="3"></label>
              <div class="row">
                <label class="field" style="flex:1"><span>KIND</span>
                  <select class="input" name="kind">${kinds.map((k) => `<option value="${k}" ${editing.kind === k ? 'selected' : ''}>${k.toUpperCase()}</option>`).join('')}</select>
                </label>
                <label class="field" style="flex:0 0 auto"><span>PINNED</span>
                  <select class="input" name="pinned"><option value="0" ${editing.pinned ? '' : 'selected'}>NO</option><option value="1" ${editing.pinned ? 'selected' : ''}>YES</option></select>
                </label>
              </div>
              <label class="field"><span>BODY — MARKDOWN (# headings, **bold**, - lists)</span>
                <textarea name="body" rows="12" required>${esc(editing.body || '')}</textarea>
              </label>
              <div class="row">
                <button class="btn btn-primary" type="submit">${editing.id ? 'SAVE CHANGES' : 'PUBLISH ANNOUNCEMENT'}</button>
                <span class="cell-sub">Appears on the in-game Announcements page with a red rail dot.</span>
              </div>
            </form>
            <div class="panel"><div class="panel-head"><h3>Live preview</h3><span class="chip">RENDERED</span></div>
              <div class="panel-body"><div class="md-preview" id="ann-preview">${renderMarkdown(editing.body || '')}</div></div>
            </div>
          </div>` : `
          <div class="table-wrap"><table class="mod-table">
            <thead><tr><th>Title</th><th>Kind</th><th>Status</th><th class="num">Reads</th><th>Updated</th><th></th></tr></thead>
            <tbody>
              ${list.length ? list.map((a) => `
                <tr>
                  <td><div class="cell-main"><div><strong>${esc(a.title)}</strong><div class="cell-sub">${esc(a.author || 'MODERATION')}</div></div></div></td>
                  <td><span class="chip ${a.kind === 'alert' ? 'red' : a.kind === 'event' ? 'gold' : a.kind === 'info' ? 'purple' : 'cyan'}">${esc(String(a.kind).toUpperCase())}</span></td>
                  <td>${a.pinned ? '<span class="chip gold">PINNED</span>' : '<span class="chip">LIVE</span>'}${a.edited ? '<span class="chip">EDITED</span>' : ''}</td>
                  <td class="num">${num(a.reads)} / ${num(totalPlayers)}</td>
                  <td class="cell-sub">${timeAgo(a.updatedAt)}</td>
                  <td><div class="row" style="gap:5px;justify-content:flex-end">
                    <button class="btn btn-ghost btn-xs" data-ann-edit="${a.id}">EDIT</button>
                    <button class="btn btn-danger btn-xs" data-ann-delete="${a.id}">DELETE</button>
                  </div></td>
                </tr>`).join('') : '<tr><td colspan="6"><div class="empty">No announcements yet.</div></td></tr>'}
            </tbody>
          </table></div>`}
      </div>
    </div>`;
}

// ===== chat =====
async function loadChat() {
  const data = await api('/moderation/chat?limit=120');
  state.chat.list = data.messages || [];
  renderChat();
}

function renderChat() {
  const list = state.chat.list;
  $('#mod-main').innerHTML = `
    <div class="panel">
      <div class="panel-head"><h3>Broadcast to Global Chat</h3><span class="chip purple">SEEN BY EVERYONE</span></div>
      <div class="panel-body">
        <form class="row" id="broadcast-form">
          <input class="input grow" name="body" placeholder="Official notice — markdown supported (**bold**, # heading)…" maxlength="2000" required>
          <button class="btn btn-primary" type="submit">BROADCAST</button>
        </form>
      </div>
    </div>
    <div class="panel">
      <div class="panel-head"><h3>Message log</h3><span class="chip">${num(list.length)} ROWS</span></div>
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>Author</th><th>Message</th><th>Type</th><th>When</th><th></th></tr></thead>
        <tbody>
          ${list.length ? list.map((m) => `
            <tr ${m.deleted ? 'style="opacity:.5"' : ''}>
              <td><div class="cell-main"><div><strong>${esc(m.displayName)}</strong><div class="cell-sub">@${esc(m.username)}</div></div></div></td>
              <td>${m.deleted ? '<em class="muted">deleted</em>' : esc(m.body).slice(0, 220)}</td>
              <td>${m.isSystem === 2 ? '<span class="chip purple">BROADCAST</span>' : m.isSystem ? '<span class="chip gold">RECEIPT</span>' : m.editedAt ? '<span class="chip">EDITED</span>' : '<span class="chip">NORMAL</span>'}</td>
              <td class="cell-sub">${timeAgo(m.createdAt)}</td>
              <td><div class="row" style="gap:5px;justify-content:flex-end">
                ${m.deleted ? '' : `<button class="btn btn-ghost btn-xs" data-chat-del="${m.id}">SOFT DELETE</button>`}
                <button class="btn btn-danger btn-xs" data-chat-purge="${m.id}">PURGE</button>
              </div></td>
            </tr>`).join('') : '<tr><td colspan="5"><div class="empty">No chat messages.</div></td></tr>'}
        </tbody>
      </table></div>
    </div>`;
}

// ===== catalog =====
async function loadCatalog() {
  const c = state.catalog;
  if (c.tab === 'media') {
    const data = await api(`/moderation/media?q=${encodeURIComponent(c.q)}&type=${c.type}&source=${c.source}&recent=${c.recent ? 1 : 0}&page=${c.page}&limit=30`);
    state.catalog.items = data.items || [];
    state.catalog.pages = data.pages || 1;
    state.catalog.total = data.total || 0;
  } else {
    const data = await api(`/moderation/characters?q=${encodeURIComponent(c.q)}&rarity=${encodeURIComponent(c.rarity)}&page=${c.page}&limit=30`);
    state.catalog.items = data.items || [];
    state.catalog.pages = data.pages || 1;
    state.catalog.total = data.total || 0;
  }
  renderCatalog();
}

// ===== Background media removal =====
// DELETE answers 202 immediately and the work continues on the server; we poll
// progress here so the console (and the whole game) stay interactive.
function stopRemovalPoll() {
  if (state.removalTimer) {
    clearInterval(state.removalTimer);
    state.removalTimer = null;
  }
}

function ensureRemovalPoll() {
  if (state.removalTimer) return;
  state.removalTimer = setInterval(pollRemovals, 1500);
  pollRemovals();
}

function runningRemovalCount() {
  return Object.values(state.mediaRemovals).filter((task) => task.status === 'running').length;
}

async function startMediaRemoval(id) {
  const numeric = Number(id);
  const where = state.catalog.items.find((item) => Number(item.id) === numeric);
  let result = null;
  try {
    result = await api(`/moderation/media/${numeric}`, { method: 'DELETE' });
  } catch (error) {
    toast(error.message, 'error');
    return;
  }
  const task = (result && result.removal) || {
    id: numeric,
    title: (where && where.title) || `#${numeric}`,
    status: 'running',
    phase: 'queued',
    total: 0,
    processed: 0,
    startedAt: Date.now()
  };
  state.mediaRemovals[numeric] = task;
  state.removalRunning.add(numeric);
  state.removalSig = '';
  toast(`Removing "${task.title}" in the background — you can keep working.`, 'success');
  if (state.section === 'catalog') renderCatalog();
  ensureRemovalPoll();
}

async function pollRemovals() {
  if (!state.token) return stopRemovalPoll();
  let data = null;
  try {
    data = await api('/moderation/media/removals');
  } catch (_) {
    return;
  }
  const list = (data && data.removals) || [];
  const sig = list.map((task) => `${task.id}:${task.status}:${task.phase}`).join('|');
  const isRunning = new Set(list.filter((task) => task.status === 'running').map((task) => Number(task.id)));

  for (const task of list) {
    const key = Number(task.id);
    const sat = `${task.status}:${key}`;
    if (task.status === 'done' && !state.removalReported.has(sat)) {
      state.removalReported.add(sat);
      toast(`Removed "${task.title}" — ${task.removedChars} orphan characters deleted, ${task.repointed} re-pointed.`, 'success');
      if (state.section === 'catalog') loadCatalog();
    } else if (task.status === 'error' && !state.removalReported.has(sat)) {
      state.removalReported.add(sat);
      toast(`Could not remove "${task.title}": ${task.error || 'unknown error'}`, 'error');
      if (state.section === 'catalog') loadCatalog();
    }
  }

  if (sig !== state.removalSig) {
    state.removalSig = sig;
    state.mediaRemovals = {};
    for (const task of list) state.mediaRemovals[Number(task.id)] = task;
    state.removalRunning = isRunning;
    if (state.section === 'catalog') renderCatalog();
  } else {
    state.removalRunning = isRunning;
  }

  for (const task of list) {
    if (task.status === 'done') state.removalReported.add(`done:${Number(task.id)}`);
    if (task.status === 'error') state.removalReported.add(`error:${Number(task.id)}`);
  }

  if (!isRunning.size) {
    stopRemovalPoll();
    if (state.section === 'catalog') loadCatalog();
  }
}

function runningRemovalHtml() {
  const count = runningRemovalCount();
  if (!count) return '';
  return `<div class="removal-banner"><span class="spin"></span><div><strong>${count === 1 ? 'A title is' : `${count} titles are`} being removed in the background.</strong><span>The archive stays fully usable — this list refreshes when the work finishes.</span></div></div>`;
}

// REMOVE button, or a live progress chip while that title is being removed.
function mediaActionCell(item) {
  const task = state.mediaRemovals[Number(item.id)];
  if (task && task.status === 'running') {
    const pct = task.total ? ` ${Math.round((task.processed / task.total) * 100)}%` : '';
    return `<span class="chip gold removal-chip"><span class="spin"></span>${esc(task.phase || 'starting')}${pct}</span>`;
  }
  if (task && task.status === 'error') {
    return `<span class="chip red" title="${attr(task.error || '')}">FAILED</span>`;
  }
  return `<button class="btn btn-danger btn-xs" data-media-del="${attr(item.id)}">REMOVE</button>`;
}

function renderCatalog() {
  const c = state.catalog;
  const isMedia = c.tab === 'media';
  $('#mod-main').innerHTML = `
    <div class="tabs">
      <button class="tab ${isMedia ? 'active' : ''}" data-cat-tab="media">ANIME & MANGA</button>
      <button class="tab ${!isMedia ? 'active' : ''}" data-cat-tab="characters">CHARACTERS</button>
      ${isMedia ? `<button class="tab ${c.recent ? 'active' : ''}" data-cat-recent="1" title="Only titles added in the last 30 days, newest first">RECENTLY ADDED</button>` : ''}
      <button class="tab" data-act="rebuild-index">REBUILD SEARCH INDEX</button>
      <button class="tab" data-act="import-media">IMPORT FROM ANILIST</button>
    </div>
    <div class="panel">
      <div class="panel-head"><h3>${isMedia ? (c.recent ? 'Recently added titles' : 'Media catalogue') : 'Character catalogue'}</h3><span class="chip ${c.recent ? 'green' : ''}">${num(c.total)} ${c.recent ? 'ADDED 30D' : 'TOTAL'}</span></div>
      <div class="panel-body">
        <div class="toolbar">
          <input class="input grow" id="cat-search" placeholder="${isMedia ? 'Search title or AniList media id…' : 'Search character name or id…'}" value="${esc(c.q)}">
          ${isMedia ? `
            <select class="input" id="cat-type" style="width:auto">
              <option value="ALL" ${c.type === 'ALL' ? 'selected' : ''}>ALL TYPES</option>
              <option value="ANIME" ${c.type === 'ANIME' ? 'selected' : ''}>ANIME</option>
              <option value="MANGA" ${c.type === 'MANGA' ? 'selected' : ''}>MANGA</option>
            </select>
            <select class="input" id="cat-source" style="width:auto">
              <option value="ALL" ${c.source === 'ALL' ? 'selected' : ''}>ALL SOURCES</option>
              <option value="anilist" ${c.source === 'anilist' ? 'selected' : ''}>ANILIST</option>
              <option value="dataset" ${c.source === 'dataset' ? 'selected' : ''}>DATASET</option>
            </select>` : `
            <select class="input" id="cat-rarity" style="width:auto">
              <option value="">ALL RARITIES</option>
              ${['Common', 'Rare', 'Epic', 'Legendary'].map((r) => `<option value="${r}" ${c.rarity === r ? 'selected' : ''}>${r.toUpperCase()}</option>`).join('')}
            </select>`}
        </div>
        ${isMedia ? runningRemovalHtml() : ''}
      </div>
      <div class="table-wrap"><table class="mod-table">
        <thead>${isMedia
          ? '<tr><th>Title</th><th>Type</th><th>Format</th><th class="num">Year</th><th class="num">Chars</th><th>Source</th><th>Added</th><th></th></tr>'
          : '<tr><th>Character</th><th>Rarity</th><th>Source title</th><th class="num">Owned</th><th class="num">Favs</th><th></th></tr>'}</thead>
        <tbody>
          ${c.items.length ? (isMedia ? c.items.map((m) => `
            <tr class="${state.mediaRemovals[Number(m.id)]?.status === 'running' ? 'is-removing' : ''}">
              <td><div class="cell-main"><div><strong>${esc(m.title)}</strong><div class="cell-sub">#${num(m.id)} · ${esc(m.romaji || '')}</div></div></div></td>
              <td>${m.mediaType === 'MANGA' ? '<span class="chip purple">MANGA</span>' : '<span class="chip cyan">ANIME</span>'}</td>
              <td class="cell-sub">${esc(m.format || '—')}</td>
              <td class="num">${m.seasonYear || '—'}</td>
              <td class="num">${num(m.charCount || 0)}</td>
              <td><span class="chip ${m.source === 'anilist' ? 'cyan' : ''}">${esc(String(m.source || 'dataset').toUpperCase())}</span></td>
              <td class="cell-sub">${m.importedAt ? timeAgo(m.importedAt) : '?'}</td>
              <td>${mediaActionCell(m)}</td>
            </tr>`).join('') : c.items.map((ch) => `
            <tr>
              <td><div class="cell-main"><div><strong>${esc(ch.name)}</strong><div class="cell-sub">#${num(ch.id)}</div></div></div></td>
              <td><span class="tag ${esc(ch.rarity)}">${esc(ch.rarity)}</span></td>
              <td class="cell-sub">${esc(ch.animeTitle || '—')}</td>
              <td class="num">${num(ch.ownedCount)}</td>
              <td class="num">${num(ch.favourites)}</td>
              <td><div class="row" style="gap:5px;justify-content:flex-end">
                <button class="btn btn-ghost btn-xs" data-char-edit="${ch.id}">RARITY</button>
                <button class="btn btn-danger btn-xs" data-char-del="${ch.id}">DELETE</button>
              </div></td>
            </tr>`).join(''))
          : `<tr><td colspan="${isMedia ? 8 : 6}"><div class="empty">Nothing matches that filter.</div></td></tr>`}
        </tbody>
      </table></div>
      <div class="pager">
        <span>PAGE ${num(c.page)} / ${num(c.pages)}</span>
        <div class="row">
          <button class="btn btn-ghost btn-sm" id="cat-prev" ${c.page <= 1 ? 'disabled' : ''}>PREV</button>
          <button class="btn btn-ghost btn-sm" id="cat-next" ${c.page >= c.pages ? 'disabled' : ''}>NEXT</button>
        </div>
      </div>
    </div>`;
}

// ===== character picker (type a name, pick from live results) =====
function characterPickerHtml(id, label = 'FEATURED CHARACTER — TYPE TO SEARCH') {
  return `
    <label class="field"><span>${esc(label)}</span>
      <input class="input" id="${id}" autocomplete="off" placeholder="e.g. Frieren, Gojo, Lelouch…">
      <input type="hidden" name="characterId" id="${id}-id" value="">
      <div class="char-pick-list" id="${id}-list"></div>
    </label>`;
}

function wireCharacterPicker(id) {
  const input = $(`#${id}`);
  const list = $(`#${id}-list`);
  const hidden = $(`#${id}-id`);
  if (!input || !list) return;
  const search = debounce(async () => {
    const q = input.value.trim();
    if (q.length < 1) { list.innerHTML = ''; return; }
    try {
      const data = await api(`/moderation/characters?q=${encodeURIComponent(q)}&limit=8`);
      const items = data.items || [];
      list.innerHTML = items.length ? items.map((ch) => `
        <button type="button" class="char-pick-item" data-pick-id="${ch.id}" data-pick-input="${id}" data-pick-name="${esc(ch.name)}">
          <span class="tag ${esc(ch.rarity)}">${esc(ch.rarity)}</span>
          <strong>${esc(ch.name)}</strong>
          <span class="cell-sub">${esc(ch.animeTitle || '')}</span>
        </button>`).join('')
        : '<div class="char-pick-empty">No character matches that name.</div>';
    } catch (error) {
      list.innerHTML = `<div class="char-pick-empty">${esc(error.message)}</div>`;
    }
  }, 250);
  input.addEventListener('input', () => {
    if (hidden) hidden.value = '';
    search();
  });
}

// ===== banners & pity =====
async function loadBanners() {
  const data = await api('/moderation/economy');
  state.economy = data;
  renderBanners();
}

function renderBanners() {
  const e = state.economy;
  if (!e) return;
  const cost = e.cost || { single: 1, ten: 10 };
  const live = (e.banners || []).filter((b) => b.active);
  const history = (e.banners || []).filter((b) => !b.active).slice(0, 10);
  const queue = e.queue || [];
  const pity = e.pity || [];

  $('#mod-main').innerHTML = `
    <div class="row">
      <button class="btn btn-ghost btn-sm" data-act="rotate-banners">ROTATE BOTH SLOTS NOW</button>
      <button class="btn btn-primary btn-sm" data-act="new-banner">CREATE CUSTOM BANNER</button>
      <button class="btn btn-gold btn-sm" data-act="queue-banner">QUEUE BANNER</button>
      <span class="chip gold">BOTH SLOTS CHARGE ${cost.single} / ${cost.ten} KEN</span>
    </div>

    <div class="grid grid-2">
      ${live.length ? live.map((b) => `
        <div class="panel">
          <div class="panel-head">
            <h3>Slot ${num(b.slot || 1)} · ${esc(b.title)}</h3>
            <span class="chip green">ACTIVE</span>
          </div>
          <div class="panel-body stack">
            <div class="row">
              <span class="chip gold">KEN ${cost.single} / ${cost.ten}</span>
              <span class="chip cyan">ENDS ${new Date(b.ends_at).toLocaleDateString()}</span>
              <span class="cell-sub">${new Date(b.ends_at).toLocaleTimeString()}</span>
            </div>
            <div class="cell-sub">${esc(b.subtitle || '')}</div>
            <div class="mini-list">
              ${(b.featured || []).map((f) => `<div class="mini-row"><span class="tag ${esc(f.rarity)}">${esc(f.rarity)}</span><strong>${esc(f.name)}</strong><span>${esc(f.animeTitle || '')}</span></div>`).join('') || '<div class="cell-sub">No featured character.</div>'}
            </div>
          </div>
        </div>`).join('') : '<div class="empty">No live banner — the scheduler will roll one on the next tick.</div>'}
    </div>

    <div class="panel">
      <div class="panel-head"><h3>Queue — goes live when a slot frees up</h3><span class="chip ${queue.length ? 'gold' : ''}">${queue.length} WAITING</span></div>
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>Slot</th><th>Title</th><th>Featured</th><th class="num">Days</th><th>Queued</th><th></th></tr></thead>
        <tbody>
          ${queue.length ? queue.map((q) => `
            <tr>
              <td><span class="chip">${num(q.slot)}</span></td>
              <td><strong>${esc(q.title || 'Untitled')}</strong></td>
              <td>${(q.featured || []).map((f) => esc(f.name)).join(', ') || '?'}</td>
              <td class="num">${num(q.days)}</td>
              <td class="cell-sub">${timeAgo(q.created_at)}</td>
              <td><div class="row" style="gap:5px;justify-content:flex-end">
                <button class="btn btn-primary btn-xs" data-queue-live="${q.id}">GO LIVE NOW</button>
                <button class="btn btn-danger btn-xs" data-queue-del="${q.id}">CANCEL</button>
              </div></td>
            </tr>`).join('') : '<tr><td colspan="6"><div class="empty">Nothing queued. Queueing a banner makes it take over automatically when the current one ends.</div></td></tr>'}
        </tbody>
      </table></div>
    </div>

    <div class="panel">
      <div class="panel-head"><h3>Pity progress — live banners</h3><span class="chip cyan">${pity.length} TRACKED</span></div>
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>Player</th><th>Banner</th><th class="num">Pulls</th><th class="num">Soft</th><th class="num">Hard</th><th>Guarantee</th></tr></thead>
        <tbody>
          ${pity.length ? pity.map((p) => `
            <tr>
              <td><strong>${esc(p.display_name || p.username)}</strong><div class="cell-sub">@${esc(p.username)}</div></td>
              <td class="cell-sub">${esc(p.title || 'Banner #' + p.banner_id)}</td>
              <td class="num">${num(p.pulls)}</td>
              <td class="num">${num(p.legendary_pity)} / 90</td>
              <td class="num">${num(p.hard_pity)} / 90</td>
              <td>${p.guaranteed_featured ? '<span class="chip gold">ARMED</span>' : '<span class="chip">-</span>'}</td>
            </tr>`).join('') : '<tr><td colspan="6"><div class="empty">Nobody has pulled on the live banners yet.</div></td></tr>'}
        </tbody>
      </table></div>
    </div>

    <div class="panel">
      <div class="panel-head"><h3>Retired banners</h3><span class="chip">${history.length}</span></div>
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>Slot</th><th>Title</th><th>Featured</th><th>Ended</th></tr></thead>
        <tbody>
          ${history.length ? history.map((b) => `
            <tr>
              <td><span class="chip">${num(b.slot || 1)}</span></td>
              <td><strong>${esc(b.title)}</strong></td>
              <td class="cell-sub">${(b.featured || []).map((f) => esc(f.name)).join(', ') || '?'}</td>
              <td class="cell-sub">${new Date(b.ends_at).toLocaleString()}</td>
            </tr>`).join('') : '<tr><td colspan="4"><div class="empty">No retired banners yet.</div></td></tr>'}
        </tbody>
      </table></div>
    </div>`;
}

// ===== economy & matches =====
async function loadEconomy() {
  const data = await api('/moderation/economy');
  state.economy = data;
  renderEconomy();
}

function renderEconomy() {
  const e = state.economy;
  if (!e) return;
  const auctions = e.auctions || [];
  const listings = e.listings || [];
  const lobbies = e.lobbies || [];
  const pulls = e.recentPulls || [];
  const tx = e.transactions || [];

  $('#mod-main').innerHTML = `
    <div class="grid grid-4">
      <div class="metric is-warn"><div class="metric-label"><span>Auctions live</span><span>HOUSE</span></div><div class="metric-value">${num(auctions.filter((a) => a.status === 'active').length)}</div><div class="metric-sub">${num(auctions.length)} TOTAL RECORDS</div></div>
      <div class="metric is-hot"><div class="metric-label"><span>Market listings</span><span>OPEN</span></div><div class="metric-value">${num(listings.filter((l) => l.status === 'open').length)}</div><div class="metric-sub">${num(listings.length)} TOTAL RECORDS</div></div>
      <div class="metric is-good"><div class="metric-label"><span>Guess lobbies</span><span>LIVE</span></div><div class="metric-value">${num(lobbies.length)}</div><div class="metric-sub">OPEN ROOMS</div></div>
      <div class="metric"><div class="metric-label"><span>Logged pulls</span><span>FEED</span></div><div class="metric-value">${num(pulls.length)}</div><div class="metric-sub">MOST RECENT BATCH</div></div>
    </div>

    <div class="panel">
      <div class="panel-head"><h3>Auctions</h3><span class="chip gold">${auctions.length}</span></div>
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>Character</th><th>Slot</th><th class="num">Current bid</th><th>Bidder</th><th>Status</th><th>Ends</th><th></th></tr></thead>
        <tbody>
          ${auctions.length ? auctions.map((a) => `
            <tr>
              <td><strong>${esc(a.name_full || 'Character #' + a.character_id)}</strong></td>
              <td class="cell-sub">${a.slot || '?'}</td>
              <td class="num">${currency(a.current_bid)}</td>
              <td class="cell-sub">${esc(a.bidder_username || '?')}</td>
              <td>${a.status === 'active' ? '<span class="chip green">ACTIVE</span>' : `<span class="chip">${esc(a.status)}</span>`}</td>
              <td class="cell-sub">${new Date(a.ends_at).toLocaleString()}</td>
              <td><div class="row" style="gap:5px;justify-content:flex-end">
                ${a.status === 'active' ? `<button class="btn btn-ghost btn-xs" data-auction-settle="${a.id}">SETTLE</button>
                <button class="btn btn-danger btn-xs" data-auction-cancel="${a.id}">CANCEL</button>` : ''}
              </div></td>
            </tr>`).join('') : '<tr><td colspan="7"><div class="empty">No auctions.</div></td></tr>'}
        </tbody>
      </table></div>
    </div>

    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Market listings</h3><span class="chip">${listings.length}</span></div>
        <div class="table-wrap"><table class="mod-table">
          <thead><tr><th>Character</th><th>Seller</th><th class="num">Ask</th><th></th></tr></thead>
          <tbody>
            ${listings.length ? listings.map((l) => `
              <tr><td><strong>${esc(l.name_full || 'Character #' + l.character_id)}</strong></td>
              <td class="cell-sub">${esc(l.seller_username || '?')}</td>
              <td class="num">${l.currency === 'ken' ? currency(l.ask, 'ken') : currency(l.ask)}</td>
              <td><button class="btn btn-danger btn-xs" data-listing-cancel="${l.id}" style="float:right">CANCEL</button></td></tr>`).join('') : '<tr><td colspan="4"><div class="empty">No listings.</div></td></tr>'}
          </tbody>
        </table></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Guess lobbies</h3><span class="chip">${lobbies.length}</span></div>
        <div class="table-wrap"><table class="mod-table">
          <thead><tr><th>Code</th><th>Mode</th><th class="num">Players</th><th class="num">Pot</th><th>Status</th><th></th></tr></thead>
          <tbody>
            ${lobbies.length ? lobbies.map((l) => `
              <tr><td class="mono">${esc(l.code)}</td><td class="cell-sub">${esc(l.mode || '')}</td>
              <td class="num">${num(l.player_count || l.players || 0)}</td><td class="num">${currency(l.pot || 0)}</td>
              <td><span class="chip ${l.status === 'active' ? 'cyan' : ''}">${esc(l.status)}</span></td>
              <td><button class="btn btn-danger btn-xs" data-lobby-close="${esc(l.code)}" style="float:right">CLOSE</button></td></tr>`).join('') : '<tr><td colspan="6"><div class="empty">No lobbies.</div></td></tr>'}
          </tbody>
        </table></div>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Recent pulls</h3><span class="chip cyan">${pulls.length}</span></div>
        <div class="table-wrap"><table class="mod-table">
          <thead><tr><th>Player</th><th>Character</th><th>Rarity</th><th class="num">Cost</th><th>When</th></tr></thead>
          <tbody>
            ${pulls.length ? pulls.slice(0, 20).map((s) => `
              <tr>
                <td><strong>${esc(s.display_name || s.username || '?')}</strong></td>
                <td class="cell-sub">${esc(s.name_full || 'Character #' + s.character_id)}</td>
                <td><span class="tag ${esc(s.rarity || 'Common')}">${esc(s.rarity || 'Common')}</span>${s.featured ? ' <span class="chip gold">FEATURED</span>' : ''}</td>
                <td class="num">${num(s.cost)} ${esc(String(s.currency || '').toUpperCase())}</td>
                <td class="cell-sub">${timeAgo(s.created_at)}</td>
              </tr>`).join('') : '<tr><td colspan="5"><div class="empty">No pulls logged.</div></td></tr>'}
          </tbody>
        </table></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Transaction ledger</h3><span class="chip">${tx.length}</span></div>
        <div class="table-wrap"><table class="mod-table">
          <thead><tr><th>Player</th><th>Currency</th><th class="num">Amount</th><th>Reason</th><th>When</th></tr></thead>
          <tbody>
            ${tx.length ? tx.slice(0, 20).map((t) => `
              <tr>
                <td><strong>${esc(t.display_name || t.username || '?')}</strong></td>
                <td class="cell-sub">${esc(String(t.currency || '').toUpperCase())}</td>
                <td class="num" style="color:${Number(t.amount) >= 0 ? 'var(--green, #4ade80)' : 'var(--red, #f87171)'}">${Number(t.amount) >= 0 ? '+' : ''}${num(t.amount)}</td>
                <td class="cell-sub">${esc(t.reason || '')}</td>
                <td class="cell-sub">${timeAgo(t.created_at)}</td>
              </tr>`).join('') : '<tr><td colspan="5"><div class="empty">No transactions.</div></td></tr>'}
          </tbody>
        </table></div>
      </div>
    </div>`;
}

// ===== watch & monitor =====
async function loadMonitor() {
  const data = await api('/moderation/monitor');
  state.monitor = data;
  renderMonitor();
}

function renderMonitor() {
  const m = state.monitor;
  if (!m) return;
  const growth = m.growth || {};
  const pulls = m.pulls24h || {};
  const spend = {};
  (m.spend24h || []).forEach((row) => { spend[row.currency] = Number(row.total) || 0; });
  const sessions = m.activeSessions || [];
  const errors = m.errors || [];

  $('#mod-main').innerHTML = `
    <div class="grid grid-4">
      <div class="metric is-good"><div class="metric-label"><span>Accounts</span><span>TOTAL</span></div><div class="metric-value">${num(growth.total)}</div><div class="metric-sub">${num(growth.last7d)} NEW LAST 7D</div></div>
      <div class="metric is-hot"><div class="metric-label"><span>Active 24h</span><span>DAU</span></div><div class="metric-value">${num(growth.active24h)}</div><div class="metric-sub">${num(m.online.length)} ONLINE NOW</div></div>
      <div class="metric is-warn"><div class="metric-label"><span>Pulls 24h</span><span>GACHA</span></div><div class="metric-value">${num(pulls.total)}</div><div class="metric-sub">${num(pulls.legendaries)} LEG · ${num(pulls.epics)} EPIC</div></div>
      <div class="metric"><div class="metric-label"><span>Spent 24h</span><span>OUTFLOW</span></div><div class="metric-value">${num(spend.yen || 0)}<small> Y</small></div><div class="metric-sub">${num(spend.ken || 0)} KEN</div></div>
    </div>

    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Top players by net worth</h3><span class="chip gold">RICH LIST</span></div>
        <div class="table-wrap"><table class="mod-table">
          <thead><tr><th>#</th><th>Player</th><th class="num">Level</th><th class="num">Roster</th><th class="num">Yen</th><th class="num">Ken</th></tr></thead>
          <tbody>
            ${(m.topPlayers || []).length ? m.topPlayers.map((p, index) => `
              <tr>
                <td class="cell-sub">${index + 1}</td>
                <td><div class="cell-main"><span class="dot ${Date.now() - (p.last_seen || 0) < 120000 ? 'on' : ''}"></span><div><strong>${esc(p.display_name)}</strong><div class="cell-sub">@${esc(p.username)}</div></div></div></td>
                <td class="num">${num(p.level)}</td>
                <td class="num">${num(p.roster_count)}</td>
                <td class="num">${num(p.yen)}</td>
                <td class="num">${num(p.ken)}</td>
              </tr>`).join('') : '<tr><td colspan="6"><div class="empty">No players yet.</div></td></tr>'}
          </tbody>
        </table></div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>New accounts</h3><span class="chip green">SIGN-UPS</span></div>
        <div class="table-wrap"><table class="mod-table">
          <thead><tr><th>Player</th><th class="num">Level</th><th>Joined</th><th>Last seen</th></tr></thead>
          <tbody>
            ${(m.newAccounts || []).length ? m.newAccounts.slice(0, 12).map((u) => `
              <tr>
                <td><div class="cell-main"><span class="dot ${Date.now() - (u.last_seen || 0) < 120000 ? 'on' : ''}"></span><div><strong>${esc(u.display_name)}</strong><div class="cell-sub">@${esc(u.username)}</div></div></div></td>
                <td class="num">${num(u.level)}</td>
                <td class="cell-sub">${timeAgo(u.created_at)}</td>
                <td class="cell-sub">${timeAgo(u.last_seen)}</td>
              </tr>`).join('') : '<tr><td colspan="4"><div class="empty">No accounts.</div></td></tr>'}
          </tbody>
        </table></div>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Live sessions</h3><span class="chip cyan">${sessions.length}</span></div>
        <div class="table-wrap"><table class="mod-table">
          <thead><tr><th>Player</th><th>Signed in</th><th>Expires</th></tr></thead>
          <tbody>
            ${sessions.length ? sessions.slice(0, 12).map((s) => `
              <tr>
                <td><strong>${esc(s.display_name || s.username)}</strong><div class="cell-sub">@${esc(s.username)}</div></td>
                <td class="cell-sub">${timeAgo(s.created_at)}</td>
                <td class="cell-sub">${timeAgo(s.expires_at)}</td>
              </tr>`).join('') : '<tr><td colspan="3"><div class="empty">No live sessions.</div></td></tr>'}
          </tbody>
        </table></div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>Server errors</h3><span class="chip ${errors.length ? 'red' : 'green'}">${errors.length}</span></div>
        <div class="panel-body tight table-wrap" style="max-height:320px;overflow-y:auto">
          <table class="mod-table">
            <tbody>
              ${errors.length ? errors.map((e) => `
                <tr><td style="font-family:var(--mono);font-size:11px;overflow-wrap:anywhere">${esc(e.message).slice(0, 400)}</td><td class="cell-sub">${timeAgo(e.ts)}</td></tr>`).join('') : '<tr><td><div class="empty">No errors captured.</div></td></tr>'}
            </tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Live action feed</h3><span class="chip cyan">REAL-TIME</span></div>
        <div class="panel-body tight"><div class="feed" id="mon-feed"></div></div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Who is online</h3><span class="chip green" id="mon-online-count">${num((m.online || []).length)}</span></div>
        <div class="panel-body"><div class="online-list" id="mon-online-list"></div></div>
      </div>
    </div>`;
  renderMonitorLive();
}

function renderMonitorLive() {
  const feed = $('#mon-feed');
  if (feed) {
    const items = state.liveEvents || [];
    feed.innerHTML = items.length ? items.slice(0, 60).map(eventRow).join('')
      : '<div class="empty">No events yet. Actions appear here the moment they happen.</div>';
  }
  const list = $('#mon-online-list');
  if (list) {
    const online = state.liveOnline || [];
    list.innerHTML = online.length ? online.map((item) => `
      <div class="online-card">
        <span class="online-avatar">${esc(initials(item.displayName))}</span>
        <div class="online-main">
          <strong>${esc(item.displayName)}</strong>
          <span>@${esc(item.username)} · LVL ${num(item.level)} · ${esc(item.platform || 'app')}</span>
        </div>
        <button class="btn btn-danger btn-xs" data-kick-online="${esc(item.userId)}">KICK</button>
      </div>
      <div class="cell-sub" style="padding:0 3px 4px">${esc(item.ip || '')} · ${esc(item.lastAction || '')} · ${timeAgo(item.lastSeen)}</div>`).join('')
      : '<div class="empty">Nobody is connected right now.</div>';
  }
}

// ===== database =====
// ===== character drops (Karuta-style live event) =====
async function loadDrops() {
  const data = await api('/moderation/drops');
  state.drops = data;
  renderDropsAdmin();
  startDropsAdminPoll();
}

// The console keeps the drops section live (metrics + history) without
// re-rendering the settings form, so typed values are never clobbered.
function stopDropsAdminPoll() {
  if (state.dropsTimer) {
    clearInterval(state.dropsTimer);
    state.dropsTimer = null;
  }
}

function startDropsAdminPoll() {
  if (state.dropsTimer) return;
  state.dropsTimer = setInterval(async () => {
    if (state.section !== 'drops' || !state.token) { stopDropsAdminPoll(); return; }
    const active = document.activeElement;
    if (active && ['INPUT', 'SELECT', 'TEXTAREA'].includes(active.tagName) && active.closest('#mod-main')) return;
    try {
      const data = await api('/moderation/drops');
      if (state.section !== 'drops') return;
      state.drops = data;
      paintDropsAdminLive(data);
    } catch (_) {
      /* transient: next tick retries */
    }
  }, 3000);
}

function paintDropsAdminLive(data) {
  const stats = data.stats || {};
  const history = data.history || [];
  const nextIn = Math.max(0, Math.round(((data.nextSpawnAt || 0) - (data.serverTime || Date.now())) / 1000));
  const claimRate = stats.total ? Math.round(((stats.claimed || 0) / stats.total) * 100) : 0;
  const setText = (id, text) => { const el = document.getElementById(id); if (el) el.textContent = text; };
  setText('drops-stat-active', num(stats.active || 0));
  setText('drops-stat-next', `NEXT IN ${nextIn}S`);
  setText('drops-stat-claimed', num(stats.claimed || 0));
  setText('drops-stat-rate', `${claimRate}% CLAIM RATE`);
  setText('drops-stat-expired', num(stats.expired || 0));
  setText('drops-history-count', `${num(history.length)} ROWS`);
  const body = document.getElementById('drops-history-body');
  if (body) body.innerHTML = dropsHistoryRows(history);
}

function dropsHistoryRows(history) {
  return history.length ? history.map((row) => `
    <tr>
      <td><div class="cell-main"><div><strong>${esc(row.name)}</strong><div class="cell-sub">#${num(row.characterId)}</div></div></div></td>
      <td><span class="tag ${esc(row.rarity)}">${esc(row.rarity)}</span></td>
      <td>${row.status === 'active' ? '<span class="chip cyan">LIVE</span>' : row.status === 'claimed' ? '<span class="chip green">CLAIMED</span>' : '<span class="chip">EXPIRED</span>'}</td>
      <td class="cell-sub">${row.pickedBy ? esc(row.pickedBy.displayName || row.pickedBy.username) : '—'}</td>
      <td class="cell-sub">${timeAgo(row.createdAt)}</td>
    </tr>`).join('') : '<tr><td colspan="5"><div class="empty">No drops yet.</div></td></tr>';
}

function renderDropsAdmin() {
  const d = state.drops;
  if (!d) return;
  const s = d.settings;
  const stats = d.stats || {};
  const history = d.history || [];
  const nextIn = Math.max(0, Math.round(((d.nextSpawnAt || 0) - (d.serverTime || Date.now())) / 1000));
  const claimRate = stats.total ? Math.round(((stats.claimed || 0) / stats.total) * 100) : 0;

  $('#mod-main').innerHTML = `
    <div class="grid grid-4">
      <div class="metric"><div class="metric-label"><span>Live drops</span><span>ACTIVE</span></div><div class="metric-value" id="drops-stat-active">${num(stats.active || 0)}</div><div class="metric-sub" id="drops-stat-next">NEXT IN ${nextIn}S</div></div>
      <div class="metric is-good"><div class="metric-label"><span>Claimed</span><span>WON</span></div><div class="metric-value" id="drops-stat-claimed">${num(stats.claimed || 0)}</div><div class="metric-sub" id="drops-stat-rate">${claimRate}% CLAIM RATE</div></div>
      <div class="metric"><div class="metric-label"><span>Expired</span><span>MISSED</span></div><div class="metric-value" id="drops-stat-expired">${num(stats.expired || 0)}</div><div class="metric-sub">${num(s.claimSec)}S CLAIM WINDOW</div></div>
      <div class="metric"><div class="metric-label"><span>Interval</span><span>GAP</span></div><div class="metric-value">${num(s.minGapSec)}-${num(s.maxGapSec)}s</div><div class="metric-sub">${s.enabled ? 'AUTO DROPS ON' : 'AUTO DROPS PAUSED'}</div></div>
    </div>

    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Drop settings</h3><span class="chip ${s.enabled ? 'green' : ''}">${s.enabled ? 'RUNNING' : 'PAUSED'}</span></div>
        <div class="panel-body stack">
          <div class="row-between">
            <div><strong>Automatic drops</strong><div class="cell-sub">Drops keep falling 24/7 (even with nobody online) unless paused here.</div></div>
            <div class="row">
              <select class="input" id="drops-enabled" style="width:auto"><option value="1" ${s.enabled ? 'selected' : ''}>ON</option><option value="0" ${s.enabled ? '' : 'selected'}>OFF</option></select>
              <button class="btn ${s.enabled ? 'btn-ghost' : 'btn-primary'}" data-act="toggle-drops">${s.enabled ? 'PAUSE DROPS' : 'RESUME DROPS'}</button>
            </div>
          </div>
          <div class="grid grid-3">
            <label class="field"><span>MIN GAP (SEC)</span><input class="input" id="drops-min" type="number" min="1" max="3600" value="${num(s.minGapSec)}"></label>
            <label class="field"><span>MAX GAP (SEC)</span><input class="input" id="drops-max" type="number" min="1" max="3600" value="${num(s.maxGapSec)}"></label>
            <label class="field"><span>CLAIM WINDOW (SEC)</span><input class="input" id="drops-claim" type="number" min="3" max="120" value="${num(s.claimSec)}"></label>
          </div>
          <label class="field"><span>PLAYER CLAIM COOLDOWN (SEC, 0 = NONE)</span><input class="input" id="drops-cooldown" type="number" min="0" max="3600" value="${num(s.playerCooldownSec)}"></label>
          <div class="grid grid-4">
            <label class="field"><span>COMMON %</span><input class="input" id="drops-common" type="number" step="0.01" min="0" max="100" value="${Number(s.chances.Common)}"></label>
            <label class="field"><span>RARE %</span><input class="input" id="drops-rare" type="number" step="0.01" min="0" max="100" value="${Number(s.chances.Rare)}"></label>
            <label class="field"><span>EPIC %</span><input class="input" id="drops-epic" type="number" step="0.01" min="0" max="100" value="${Number(s.chances.Epic)}"></label>
            <label class="field"><span>LEGENDARY %</span><input class="input" id="drops-legendary" type="number" step="0.01" min="0" max="100" value="${Number(s.chances.Legendary)}"></label>
          </div>
          <p class="cell-sub">Chances must total 100% and are rolled fresh for every drop. The gap is the random delay between drops; the claim window is how long each drop stays grabbable.</p>
          <div class="row">
            <button class="btn btn-primary" data-act="save-drops">SAVE DROP SETTINGS</button>
            <button class="btn btn-ghost" data-act="refresh-drops">REFRESH</button>
          </div>
        </div>
      </div>

      <div class="panel">
        <div class="panel-head"><h3>Drop a character now</h3><span class="chip gold">MANUAL</span></div>
        <div class="panel-body stack">
          <p class="cell-sub">Spawns immediately for every connected player, even when automatic drops are paused. It also resets the next automatic drop timer.</p>
          ${characterPickerHtml('pick-drop', 'DROP CHARACTER — TYPE TO SEARCH')}
          <button class="btn btn-gold" data-act="drop-now">DROP CHARACTER NOW</button>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panel-head"><h3>Drop history</h3><div class="row"><span class="chip" id="drops-history-count">${num(history.length)} ROWS</span><button class="btn btn-ghost btn-sm" data-act="clear-drops">DELETE HISTORY</button></div></div>
      <div class="table-wrap"><table class="mod-table">
        <thead><tr><th>Character</th><th>Rarity</th><th>Status</th><th>Picked by</th><th>When</th></tr></thead>
        <tbody id="drops-history-body">${dropsHistoryRows(history)}</tbody>
      </table></div>
    </div>`;
  wireCharacterPicker('pick-drop');
}

// ===== Game Settings (every tunable value in the game) =====
const GS_RARITIES = ['Common', 'Rare', 'Epic', 'Legendary'];
const GS_QUEST_KEYS = ['easy', 'normal', 'hard', 'extreme'];
const GS_TRIVIA_KEYS = ['easy', 'medium', 'hard'];
const GS_IDLE_KEYS = ['1', '4', '8'];

function gsClone(value) {
  return JSON.parse(JSON.stringify(value));
}

function gsGetPath(obj, path) {
  return path.split('.').reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

function gsSetPath(obj, path, value) {
  const keys = path.split('.');
  let cur = obj;
  for (let i = 0; i < keys.length - 1; i += 1) {
    const key = keys[i];
    if (cur[key] === undefined || cur[key] === null || typeof cur[key] !== 'object') {
      cur[key] = /^\d+$/.test(keys[i + 1]) ? [] : {};
    }
    cur = cur[key];
  }
  cur[keys[keys.length - 1]] = value;
}

function gsInput(path, value, opts = {}) {
  const type = opts.type || 'num';
  if (type === 'bool') {
    return `<select class="input" data-gs-path="${esc(path)}" data-gs-type="bool">
      <option value="1" ${value ? 'selected' : ''}>ON</option>
      <option value="0" ${value ? '' : 'selected'}>OFF</option>
    </select>`;
  }
  if (type === 'text') {
    return `<input class="input" data-gs-path="${esc(path)}" data-gs-type="text" autocomplete="off" value="${esc(value)}">`;
  }
  if (type === 'list') {
    return `<input class="input" data-gs-path="${esc(path)}" data-gs-type="list" autocomplete="off" value="${esc((value || []).join(', '))}">`;
  }
  const step = opts.step || (type === 'int' ? '1' : 'any');
  return `<input class="input" data-gs-path="${esc(path)}" data-gs-type="${type}" type="number" step="${step}" value="${Number(value)}">`;
}

function gsField(path, label, value, opts = {}) {
  return `<label class="field gs-field"><span>${esc(label)}</span>${gsInput(path, value, opts)}${opts.hint ? `<em class="gs-hint">${esc(opts.hint)}</em>` : ''}</label>`;
}

function gsRow(title, cells) {
  return `<div class="gs-row">
    <div class="gs-row-title">${esc(title)}</div>
    <div class="gs-row-fields">${cells.join('')}</div>
  </div>`;
}

function gsGroup(title, hint, body, cols = 4) {
  return `<section class="gs-group">
    <div class="gs-group-head">
      <h3>${esc(title)}</h3>
      ${hint ? `<p class="cell-sub">${esc(hint)}</p>` : ''}
    </div>
    <div class="gs-grid gs-grid-${cols}">${body}</div>
  </section>`;
}

function gsCategories(s) {
  const rarities = GS_RARITIES;
  const categories = [];

  categories.push({
    id: 'rewards',
    label: 'Rewards',
    blurb: 'Daily login streak and weekly supply payouts',
    html: `${gsGroup('Daily login rewards', '7-day cycle. Every day pays Yen, EN and Ken - set a currency to 0 to skip it.', s.rewards.daily.map((row, i) => gsRow(`Day ${row.day}`, [
      gsField(`rewards.daily.${i}.yen`, 'Yen', row.yen, { type: 'num' }),
      gsField(`rewards.daily.${i}.en`, 'EN', row.en, { type: 'num' }),
      gsField(`rewards.daily.${i}.ken`, 'Ken', row.ken, { type: 'num' })
    ])).join(''), 1)}
    ${gsGroup('Weekly supply', 'Claimed once per UTC week.', [
      gsField('rewards.weekly.yen', 'Yen', s.rewards.weekly.yen, { type: 'num' }),
      gsField('rewards.weekly.en', 'EN', s.rewards.weekly.en, { type: 'num' }),
      gsField('rewards.weekly.ken', 'Ken', s.rewards.weekly.ken, { type: 'num' })
    ].join(''), 3)}`
  });

  categories.push({
    id: 'summon',
    label: 'Summon',
    blurb: 'Standard pull tiers, Ken banner prices, odds and pity',
    html: `${gsGroup('Standard summon tiers', 'Cost is in Yen. Cooldown is in minutes. Rarity weights are relative percentages per pull (0 removes that rarity).', s.summon.tiers.map((tier, i) => gsRow(tier.name, [
      gsField(`summon.tiers.${i}.name`, 'Name', tier.name, { type: 'text' }),
      gsField(`summon.tiers.${i}.cost`, 'Cost (Yen)', tier.cost, { type: 'num' }),
      gsField(`summon.tiers.${i}.cooldownMin`, 'Cooldown (min)', tier.cooldownMin, { type: 'num' }),
      ...rarities.map((rarity) => gsField(`summon.tiers.${i}.weights.${rarity}`, `${rarity} %`, tier.weights[rarity], { type: 'num' }))
    ])).join(''), 1)}
    ${gsGroup('Ken banner summon', 'Both banner slots charge Ken. Soft pity rolls the featured chance; losing it arms hard pity for a guaranteed featured. Normal pulls use the rates below.', [
      gsField('summon.banner.singleCost', 'Single pull (Ken)', s.summon.banner.singleCost, { type: 'num' }),
      gsField('summon.banner.tenCost', 'Ten pull (Ken)', s.summon.banner.tenCost, { type: 'num' }),
      gsField('summon.banner.softLimit', 'Soft pity pulls', s.summon.banner.softLimit, { type: 'int' }),
      gsField('summon.banner.hardLimit', 'Hard pity pulls', s.summon.banner.hardLimit, { type: 'int' }),
      gsField('summon.banner.featuredChance', 'Featured win %', s.summon.banner.featuredChance, { type: 'num' }),
      gsField('summon.banner.tenPullGuarantee', '10-pull Epic+ guarantee', s.summon.banner.tenPullGuarantee, { type: 'bool' }),
      ...rarities.map((rarity) => gsField(`summon.banner.rates.${rarity}`, `${rarity} %`, s.summon.banner.rates[rarity], { type: 'num' }))
    ].join(''), 5)}`
  });

  categories.push({
    id: 'needs',
    label: 'Needs & Rarity',
    blurb: 'Hunger, energy, trust drift, feeding, resting and rarity economy',
    html: `${gsGroup('Hunger, energy & trust', 'Drain rates are per hour (a full bar drains over that many hours). Trust drift is per hour: zero-bar / low (< threshold) / mid / high (>= threshold) values. Feeding and resting restore the listed amounts.', [
      gsField('needs.hungerHours', 'Hunger hours to empty', s.needs.hungerHours, { type: 'num' }),
      gsField('needs.energyHours', 'Energy hours to empty', s.needs.energyHours, { type: 'num' }),
      gsField('needs.lowThreshold', 'Low threshold', s.needs.lowThreshold, { type: 'num' }),
      gsField('needs.highThreshold', 'High threshold', s.needs.highThreshold, { type: 'num' }),
      gsField('needs.trustZeroPerHour', 'Trust loss /h (zero bar)', s.needs.trustZeroPerHour, { type: 'num' }),
      gsField('needs.trustLowPerHour', 'Trust loss /h (low)', s.needs.trustLowPerHour, { type: 'num' }),
      gsField('needs.trustMidPerHour', 'Trust loss /h (mid)', s.needs.trustMidPerHour, { type: 'num' }),
      gsField('needs.trustHighPerHour', 'Trust gain /h (high)', s.needs.trustHighPerHour, { type: 'num' }),
      gsField('needs.restMinutes', 'Rest duration (min)', s.needs.restMinutes, { type: 'num' }),
      gsField('needs.restEnergy', 'Rest energy restore', s.needs.restEnergy, { type: 'num' }),
      gsField('needs.restTrust', 'Rest trust restore', s.needs.restTrust, { type: 'num' }),
      gsField('needs.feedRestore', 'Feed hunger restore', s.needs.feedRestore, { type: 'num' }),
      gsField('needs.feedTrust', 'Feed trust gain', s.needs.feedTrust, { type: 'num' }),
      gsField('needs.upkeepTrustLoss', 'Upkeep shortfall trust loss', s.needs.upkeepTrustLoss, { type: 'num' })
    ].join(''), 4)}
    ${gsGroup('Rarity values', 'Feed cost and upkeep are in Yen. Sell is the instant-sell value. Base power feeds combat/rating. Need multiplier scales how fast that rarity drains hunger and energy.', rarities.map((rarity) => gsRow(rarity, [
      gsField(`rarity.${rarity}.feed`, 'Feed cost (Yen)', s.rarity[rarity].feed, { type: 'num' }),
      gsField(`rarity.${rarity}.upkeep`, 'Upkeep (Yen)', s.rarity[rarity].upkeep, { type: 'num' }),
      gsField(`rarity.${rarity}.sell`, 'Sell value (Yen)', s.rarity[rarity].sell, { type: 'num' }),
      gsField(`rarity.${rarity}.basePower`, 'Base power', s.rarity[rarity].basePower, { type: 'num' }),
      gsField(`rarity.${rarity}.needMult`, 'Need multiplier', s.rarity[rarity].needMult, { type: 'num' })
    ])).join(''), 1)}`
  });

  categories.push({
    id: 'work',
    label: 'Work',
    blurb: 'Expedition quests, idle shifts, limits and modifiers',
    html: `${gsGroup('Expedition quests', 'Duration is in minutes. Energy is spent on deploy. Reward and EXP are paid on success; consolation % is paid on failure.', GS_QUEST_KEYS.map((key) => gsRow(`${key[0].toUpperCase()}${key.slice(1)}`, [
      gsField(`work.quests.${key}.durationMin`, 'Duration (min)', s.work.quests[key].durationMin, { type: 'num' }),
      gsField(`work.quests.${key}.energy`, 'Energy', s.work.quests[key].energy, { type: 'num' }),
      gsField(`work.quests.${key}.reward`, 'Reward (Yen)', s.work.quests[key].reward, { type: 'num' }),
      gsField(`work.quests.${key}.exp`, 'EXP', s.work.quests[key].exp, { type: 'num' }),
      gsField(`work.quests.${key}.chance`, 'Base chance %', s.work.quests[key].chance, { type: 'num' })
    ])).join(''), 1)}
    ${gsGroup('Idle shifts', 'Fixed-duration shifts. Duration in minutes; reward is paid in Yen and EXP on claim, with the rarity bonus below added on top.', GS_IDLE_KEYS.map((key) => gsRow(`${key} hour`, [
      gsField(`work.idle.${key}.label`, 'Label', s.work.idle[key].label, { type: 'text' }),
      gsField(`work.idle.${key}.durationMin`, 'Duration (min)', s.work.idle[key].durationMin, { type: 'num' }),
      gsField(`work.idle.${key}.energy`, 'Energy', s.work.idle[key].energy, { type: 'num' }),
      gsField(`work.idle.${key}.yen`, 'Reward (Yen)', s.work.idle[key].yen, { type: 'num' }),
      gsField(`work.idle.${key}.exp`, 'EXP', s.work.idle[key].exp, { type: 'num' })
    ])).join(''), 1)}
    ${gsGroup('Idle rarity bonus', 'Percent added to an idle shift payout and EXP based on the character rarity (Common 0% = base shift rewards).', [
      gsField('work.idleRarityBonus.Common', 'Common +%', s.work.idleRarityBonus.Common, { type: 'num' }),
      gsField('work.idleRarityBonus.Rare', 'Rare +%', s.work.idleRarityBonus.Rare, { type: 'num' }),
      gsField('work.idleRarityBonus.Epic', 'Epic +%', s.work.idleRarityBonus.Epic, { type: 'num' }),
      gsField('work.idleRarityBonus.Legendary', 'Legendary +%', s.work.idleRarityBonus.Legendary, { type: 'num' })
    ].join(''), 4)}
    ${gsGroup('Limits & modifiers', 'Maximum active quests / idle shifts per player, failed-quest consolation %, the rarity bonus added per rarity tier to quest success chance, and the chance clamp bounds.', [
      gsField('work.caps.quests', 'Max active quests', s.work.caps.quests, { type: 'int' }),
      gsField('work.caps.idle', 'Max active idle shifts', s.work.caps.idle, { type: 'int' }),
      gsField('work.consolationPct', 'Quest fail consolation %', s.work.consolationPct, { type: 'num' }),
      gsField('work.rarityChanceBonus', 'Rarity chance bonus / tier', s.work.rarityChanceBonus, { type: 'num' }),
      gsField('work.minChance', 'Min quest chance %', s.work.minChance, { type: 'num' }),
      gsField('work.maxChance', 'Max quest chance %', s.work.maxChance, { type: 'num' })
    ].join(''), 3)}`
  });

  categories.push({
    id: 'arcade',
    label: 'Arcade',
    blurb: 'Trivia, target decryption, reflex grid, gamble, gauntlet and multiplayer guess',
    html: `${gsGroup('Anime Trivia', 'Payout and cooldown per difficulty (cooldown in seconds).', GS_TRIVIA_KEYS.map((key) => gsRow(`${key[0].toUpperCase()}${key.slice(1)}`, [
      gsField(`arcade.trivia.${key}.yen`, 'Reward (Yen)', s.arcade.trivia[key].yen, { type: 'num' }),
      gsField(`arcade.trivia.${key}.exp`, 'EXP', s.arcade.trivia[key].exp, { type: 'num' }),
      gsField(`arcade.trivia.${key}.cooldownSec`, 'Cooldown (sec)', s.arcade.trivia[key].cooldownSec, { type: 'num' })
    ])).join(''), 1)}
    ${gsGroup('Target Decryption (guess the character)', 'Cooldown in seconds, reward in Yen/EXP, session length in minutes, minimum AniList favourites for a character to be eligible.', [
      gsField('arcade.guess.cooldownSec', 'Cooldown (sec)', s.arcade.guess.cooldownSec, { type: 'num' }),
      gsField('arcade.guess.yen', 'Reward (Yen)', s.arcade.guess.yen, { type: 'num' }),
      gsField('arcade.guess.exp', 'EXP', s.arcade.guess.exp, { type: 'num' }),
      gsField('arcade.guess.sessionMin', 'Session (min)', s.arcade.guess.sessionMin, { type: 'num' }),
      gsField('arcade.guess.minFavourites', 'Min favourites', s.arcade.guess.minFavourites, { type: 'int' })
    ].join(''), 5)}
    ${gsGroup('Reflex Grid', 'Reward = min(max Yen, base Yen + hits x per-hit Yen). Cooldown and round duration in seconds.', [
      gsField('arcade.reflex.cooldownSec', 'Cooldown (sec)', s.arcade.reflex.cooldownSec, { type: 'num' }),
      gsField('arcade.reflex.durationSec', 'Round duration (sec)', s.arcade.reflex.durationSec, { type: 'num' }),
      gsField('arcade.reflex.targets', 'Targets', s.arcade.reflex.targets, { type: 'int' }),
      gsField('arcade.reflex.maxYen', 'Max reward (Yen)', s.arcade.reflex.maxYen, { type: 'num' }),
      gsField('arcade.reflex.baseYen', 'Base reward (Yen)', s.arcade.reflex.baseYen, { type: 'num' }),
      gsField('arcade.reflex.perHitYen', 'Per-hit reward (Yen)', s.arcade.reflex.perHitYen, { type: 'num' }),
      gsField('arcade.reflex.exp', 'EXP', s.arcade.reflex.exp, { type: 'num' })
    ].join(''), 4)}
    ${gsGroup('Gamble', 'Bet limits in Yen. Dice pays bet x multiplier on a correct face; coin pays bet x multiplier.', [
      gsField('arcade.gamble.minBet', 'Min bet (Yen)', s.arcade.gamble.minBet, { type: 'num' }),
      gsField('arcade.gamble.maxBet', 'Max bet (Yen)', s.arcade.gamble.maxBet, { type: 'num' }),
      gsField('arcade.gamble.diceMultiplier', 'Dice multiplier', s.arcade.gamble.diceMultiplier, { type: 'num', step: '0.1' }),
      gsField('arcade.gamble.coinMultiplier', 'Coin multiplier', s.arcade.gamble.coinMultiplier, { type: 'num', step: '0.1' })
    ].join(''), 4)}
    ${gsGroup('Guess Gauntlet (solo marathon)', 'Rounds, cooldown (min), session length (min), per-correct payout, per-wrong penalty, perfect-run bonus and EXP.', [
      gsField('arcade.marathon.rounds', 'Rounds', s.arcade.marathon.rounds, { type: 'int' }),
      gsField('arcade.marathon.cooldownMin', 'Cooldown (min)', s.arcade.marathon.cooldownMin, { type: 'num' }),
      gsField('arcade.marathon.sessionMin', 'Session (min)', s.arcade.marathon.sessionMin, { type: 'num' }),
      gsField('arcade.marathon.correctYen', 'Correct (Yen)', s.arcade.marathon.correctYen, { type: 'num' }),
      gsField('arcade.marathon.wrongYen', 'Wrong penalty (Yen)', s.arcade.marathon.wrongYen, { type: 'num' }),
      gsField('arcade.marathon.perfectYen', 'Perfect bonus (Yen)', s.arcade.marathon.perfectYen, { type: 'num' }),
      gsField('arcade.marathon.expPerCorrect', 'EXP / correct', s.arcade.marathon.expPerCorrect, { type: 'num' }),
      gsField('arcade.marathon.expFinisher', 'Finisher EXP', s.arcade.marathon.expFinisher, { type: 'num' })
    ].join(''), 4)}
    ${gsGroup('Multiplayer Guess', 'Round timer and reveal pause in ms (the reveal pause shows who answered correctly before the next round). Ante cap in Yen. Lobby TTL and reward cooldown in minutes; stale player timeout also in minutes.', [
      gsField('arcade.multiplayer.roundMs', 'Round timer (ms)', s.arcade.multiplayer.roundMs, { type: 'num' }),
      gsField('arcade.multiplayer.revealMs', 'Reveal pause (ms)', s.arcade.multiplayer.revealMs, { type: 'num' }),
      gsField('arcade.multiplayer.maxPlayers', 'Max players', s.arcade.multiplayer.maxPlayers, { type: 'int' }),
      gsField('arcade.multiplayer.minRounds', 'Min rounds', s.arcade.multiplayer.minRounds, { type: 'int' }),
      gsField('arcade.multiplayer.maxRounds', 'Max rounds', s.arcade.multiplayer.maxRounds, { type: 'int' }),
      gsField('arcade.multiplayer.lives', 'Lives', s.arcade.multiplayer.lives, { type: 'int' }),
      gsField('arcade.multiplayer.maxAnte', 'Max ante (Yen)', s.arcade.multiplayer.maxAnte, { type: 'num' }),
      gsField('arcade.multiplayer.lobbyTtlMin', 'Lobby TTL (min)', s.arcade.multiplayer.lobbyTtlMin, { type: 'num' }),
      gsField('arcade.multiplayer.stalePlayerMin', 'Stale player (min)', s.arcade.multiplayer.stalePlayerMin, { type: 'num' }),
      gsField('arcade.multiplayer.rewardCooldownMin', 'Reward cooldown (min)', s.arcade.multiplayer.rewardCooldownMin, { type: 'num' }),
      gsField('arcade.multiplayer.winnerYen', 'Winner (Yen)', s.arcade.multiplayer.winnerYen, { type: 'num' }),
      gsField('arcade.multiplayer.winnerExp', 'Winner EXP', s.arcade.multiplayer.winnerExp, { type: 'num' }),
      gsField('arcade.multiplayer.participantYen', 'Participant (Yen)', s.arcade.multiplayer.participantYen, { type: 'num' }),
      gsField('arcade.multiplayer.participantExp', 'Participant EXP', s.arcade.multiplayer.participantExp, { type: 'num' })
    ].join(''), 4)}`
  });

  categories.push({
    id: 'market',
    label: 'Market',
    blurb: 'Listing fees, durations, price caps, Ken exchange rate and auction starting bids',
    html: `${gsGroup('Listing fees', 'Fee = max(min fee, base by rarity + value x fee % + hour steps x step fee). Fee % is a percentage of total listing value.', [
      ...rarities.map((rarity) => gsField(`market.feeBases.${rarity}`, `${rarity} base fee (Yen)`, s.market.feeBases[rarity], { type: 'num' })),
      gsField('market.feePercent', 'Fee % of value', s.market.feePercent, { type: 'num', step: '0.1' }),
      gsField('market.hourStepFee', 'Hour step fee (Yen)', s.market.hourStepFee, { type: 'num' }),
      gsField('market.minFee', 'Minimum fee (Yen)', s.market.minFee, { type: 'num' }),
      gsField('market.hourStepHours', 'Hours per step', s.market.hourStepHours, { type: 'num' })
    ].join(''), 4)}
    ${gsGroup('Listing limits & exchange', 'Duration options are comma-separated hours (the first is the minimum, the last is the maximum). Price caps apply per currency. Ken exchange rate is how many Yen one Ken costs.', [
      gsField('market.hourOptions', 'Duration options (hours)', s.market.hourOptions, { type: 'list' }),
      gsField('market.maxBatch', 'Max characters / listing', s.market.maxBatch, { type: 'int' }),
      gsField('market.maxPrice.yen', 'Max Yen price', s.market.maxPrice.yen, { type: 'num' }),
      gsField('market.maxPrice.en', 'Max EN price', s.market.maxPrice.en, { type: 'num' }),
      gsField('market.maxPrice.ken', 'Max Ken price', s.market.maxPrice.ken, { type: 'num' }),
      gsField('market.kenRate', 'Ken exchange rate (Yen)', s.market.kenRate, { type: 'num' })
    ].join(''), 4)}
    ${gsGroup('Auction starting bids', 'First bid required when a character is listed at auction, per rarity.', rarities.map((rarity) => gsField(`market.auctionStart.${rarity}`, `${rarity} (Yen)`, s.market.auctionStart[rarity], { type: 'num' })).join(''), 4)}`
  });

  return categories;
}

async function loadGameSettings() {
  const data = await api('/moderation/game-config');
  state.gameConfig = data;
  state.gsSaved = gsClone(data.settings);
  state.gsDirty = false;
  renderGameSettings();
}

function gsRefreshDirty() {
  if (!state.gameConfig) return false;
  const dirty = JSON.stringify(state.gameConfig.settings) !== JSON.stringify(state.gsSaved);
  state.gsDirty = dirty;
  const chip = $('#gs-dirty');
  if (chip) {
    chip.textContent = dirty ? 'UNSAVED CHANGES' : 'SYNCED';
    chip.classList.toggle('gold', dirty);
  }
  return dirty;
}

function gsOnEdit(event) {
  const el = event.target.closest('[data-gs-path]');
  if (!el || !state.gameConfig) return;
  const path = el.dataset.gsPath;
  const type = el.dataset.gsType;
  let value;
  if (type === 'bool') value = el.value === '1';
  else if (type === 'text') value = el.value;
  else if (type === 'list') {
    value = el.value.split(',').map((part) => Number(part.trim())).filter((n) => Number.isFinite(n) && n > 0);
  } else {
    if (el.value === '') return; // keep the previous value while the field is empty
    const n = Number(el.value);
    if (!Number.isFinite(n)) return;
    value = type === 'int' ? Math.round(n) : n;
  }
  gsSetPath(state.gameConfig.settings, path, value);
  gsRefreshDirty();
}

function renderGameSettings() {
  const data = state.gameConfig;
  if (!data) return;
  const categories = gsCategories(data.settings);
  if (!categories.some((cat) => cat.id === state.gsCategory)) state.gsCategory = categories[0].id;
  const active = categories.find((cat) => cat.id === state.gsCategory);
  const dirty = JSON.stringify(data.settings) !== JSON.stringify(state.gsSaved);
  state.gsDirty = dirty;

  $('#mod-main').innerHTML = `
    <div class="panel">
      <div class="panel-body stack">
        <div class="row-between wrap">
          <div>
            <p class="eyebrow">LIVE GAME TUNING // APPLIES TO ALL PLAYERS</p>
            <h3 style="margin:4px 0 2px">Game Settings</h3>
            <p class="cell-sub" style="max-width:760px">Every tunable value in Oshi Oshi: rewards, summon prices and chances, need drain rates, rarity economy, work rewards, arcade payouts and market fees. Changes apply on save; out-of-range values are clamped safely by the server.</p>
          </div>
          <div class="row wrap">
            <span class="chip ${dirty ? 'gold' : ''}" id="gs-dirty">${dirty ? 'UNSAVED CHANGES' : 'SYNCED'}</span>
            <button class="btn btn-ghost" data-act="gs-reload">RELOAD</button>
            <button class="btn btn-primary" data-act="gs-save">SAVE ALL CHANGES</button>
            <button class="btn btn-ghost" data-act="gs-reset">RESET TO DEFAULTS</button>
          </div>
        </div>
        <div class="gs-tabs">${categories.map((cat) => `<button class="gs-tab ${cat.id === active.id ? 'active' : ''}" data-gs-cat="${cat.id}">${esc(cat.label)}</button>`).join('')}</div>
      </div>
    </div>
    <div class="panel gs-panel">
      <div class="panel-head"><h3>${esc(active.label)}</h3><span class="chip">${esc(active.blurb)}</span></div>
      <div class="panel-body stack gs-body">${active.html}</div>
    </div>`;
}

async function loadDb() {
  const data = await api('/moderation/db');
  state.db = data;
  renderDb();
}

function renderDb() {
  const d = state.db;
  $('#mod-main').innerHTML = `
    <div class="grid grid-4">
      <div class="metric"><div class="metric-label"><span>Database</span><span>SIZE</span></div><div class="metric-value">${bytes(d.sizeBytes)}</div><div class="metric-sub">${esc(d.path.split(/[\\/]/).slice(-2).join('/'))}</div></div>
      <div class="metric"><div class="metric-label"><span>Write-ahead log</span><span>WAL</span></div><div class="metric-value">${bytes(d.walBytes)}</div><div class="metric-sub">SHM ${bytes(d.shmBytes)}</div></div>
      <div class="metric ${d.seedAvailable ? 'is-good' : 'is-bad'}"><div class="metric-label"><span>Seed snapshot</span><span>SEED</span></div><div class="metric-value">${d.seedAvailable ? bytes(d.seedBytes) : 'MISSING'}</div><div class="metric-sub">${d.seedAvailable ? 'FIRST-BOOT HYDRATION READY' : 'NO SEED.DB.GZ'}</div></div>
      <div class="metric"><div class="metric-label"><span>Tables</span><span>SCHEMA</span></div><div class="metric-value">${num(d.tables.length)}</div><div class="metric-sub">${num(d.backups.length)} BACKUPS ON DISK</div></div>
    </div>

    <div class="panel">
      <div class="panel-head"><h3>Maintenance</h3><span class="chip gold">DESTRUCTIVE OPS TAKE A BACKUP FIRST</span></div>
      <div class="panel-body stack">
        <p class="cell-sub" style="line-height:1.55">These operate on the live <span class="mono">game.db</span> on the server. <strong>CHECKPOINT WAL &amp; VACUUM</strong> flushes the write-ahead log and compacts the file (safe, do it when idle). <strong>CREATE BACKUP NOW</strong> writes a timestamped copy to the server's backups folder. <strong>DOWNLOAD LIVE .DB</strong> pulls the whole database to your PC. <strong>RESTORE UPLOAD</strong> replaces the live database with a .db file you pick — this disconnects players. <strong>RUN WIPE</strong> deletes only the chosen scope (chat / logs / players / full seed reset). The tables and backup panels below are read-only status.</p>
        <div class="row">
          <button class="btn btn-ghost btn-sm" data-act="checkpoint">CHECKPOINT WAL & VACUUM</button>
          <button class="btn btn-ghost btn-sm" data-act="backup">CREATE BACKUP NOW</button>
          <a class="btn btn-primary btn-sm" href="/api/moderation/db/download?token=${encodeURIComponent(state.token)}" id="db-download">DOWNLOAD LIVE .DB</a>
        </div>
        <div class="row" style="align-items:flex-end">
          <label class="field" style="flex:1"><span>RESTORE FROM AN UPLOADED .DB FILE</span>
            <input class="input" type="file" id="db-restore-file" accept=".db,application/octet-stream">
          </label>
          <button class="btn btn-gold btn-sm" data-act="restore">RESTORE UPLOAD</button>
        </div>
        <div class="row" style="align-items:flex-end">
          <label class="field" style="flex:1"><span>WIPE SCOPE</span>
            <select class="input" id="db-wipe-scope">
              <option value="chat">CHAT — all messages and reads</option>
              <option value="logs">LOGS — activity, transactions, notifications, summon log</option>
              <option value="players">PLAYERS — every account, roster and progression</option>
              <option value="seed">FULL RESET — restore the clean seed.db.gz catalogue</option>
            </select>
          </label>
          <button class="btn btn-danger btn-sm" data-act="wipe">RUN WIPE</button>
        </div>
      </div>
    </div>

    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Tables</h3><span class="chip">${d.tables.length}</span></div>
        <div class="panel-body tight table-wrap" style="max-height:420px;overflow-y:auto">
          <table class="mod-table">
            <thead><tr><th>Table</th><th class="num">Rows</th></tr></thead>
            <tbody>${d.tables.map((t) => `<tr><td class="mono">${esc(t.name)}</td><td class="num">${num(t.rows)}</td></tr>`).join('')}</tbody>
          </table>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Backups</h3><span class="chip">${d.backups.length}</span></div>
        <div class="panel-body tight table-wrap" style="max-height:420px;overflow-y:auto">
          <table class="mod-table">
            <thead><tr><th>File</th><th class="num">Size</th><th>Created</th></tr></thead>
            <tbody>${d.backups.length ? d.backups.map((b) => `<tr><td class="mono" style="font-size:10px">${esc(b.name)}</td><td class="num">${bytes(b.sizeBytes)}</td><td class="cell-sub">${timeAgo(b.mtime)}</td></tr>`).join('') : '<tr><td colspan="3"><div class="empty">No backups yet.</div></td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>`;
}

// ===== server settings =====
async function loadSettings() {
  const data = await api('/moderation/settings');
  state.settings = data;
  const version = await api('/version').catch(() => null);
  renderSettings(data, version);
}

function renderSettings(s, version) {
  $('#mod-main').innerHTML = `
    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Server switches</h3></div>
        <div class="panel-body stack">
          <div class="row-between">
            <div><strong>Maintenance mode</strong><div class="cell-sub">Blocks every player API call with your notice. Moderation stays open.</div></div>
            <select class="input" id="set-maintenance" style="width:auto"><option value="0" ${s.maintenanceMode ? '' : 'selected'}>OFF</option><option value="1" ${s.maintenanceMode ? 'selected' : ''}>ON</option></select>
          </div>
          <label class="field"><span>MAINTENANCE NOTICE</span><input class="input" id="set-maintenance-msg" value="${esc(s.maintenanceMessage)}" maxlength="300"></label>
          <div class="divider" style="height:1px;background:var(--line)"></div>
          <div class="row-between">
            <div><strong>Registrations</strong><div class="cell-sub">Close sign-ups while the server is invite-only.</div></div>
            <select class="input" id="set-reg" style="width:auto"><option value="1" ${s.registrationsOpen ? 'selected' : ''}>OPEN</option><option value="0" ${s.registrationsOpen ? '' : 'selected'}>CLOSED</option></select>
          </div>
          <button class="btn btn-primary" data-act="save-settings">SAVE SWITCHES</button>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Client update channel</h3><span class="chip cyan">${version ? esc(version.build) : '—'}</span></div>
        <div class="panel-body stack">
          <label class="field"><span>MINIMUM WINDOWS SHELL</span><input class="input" id="set-min-pc" value="${esc(s.shellMinPc)}" placeholder="1.0.0"></label>
          <label class="field"><span>MINIMUM ANDROID SHELL</span><input class="input" id="set-min-android" value="${esc(s.shellMinAndroid)}" placeholder="1.0.0"></label>
          <label class="field"><span>UPDATE NOTES</span><textarea class="input" id="set-notes" rows="3" maxlength="500">${esc(s.shellNotes)}</textarea></label>
          <div class="row-between">
            <div><strong>Critical update</strong><div class="cell-sub">Forces a blocking restart prompt on old shells.</div></div>
            <select class="input" id="set-critical" style="width:auto"><option value="0" ${s.shellCritical ? '' : 'selected'}>NO</option><option value="1" ${s.shellCritical ? 'selected' : ''}>YES</option></select>
          </div>
          <button class="btn btn-primary" data-act="save-settings">SAVE UPDATE CHANNEL</button>
          <div class="cell-sub" style="line-height:1.55">This is the server-side gate for native shells (Windows .exe / Android app). Set the minimum shell version that may keep playing: older installs get a blocking UPDATE REQUIRED prompt with the notes above (forced when Critical = YES). Clients poll <span class="mono">/api/version</span> every 5 minutes and on focus, so a new build stamp shows the UPDATE READY chip. It does not push installers itself — publish those on GitHub Releases.</div>
        </div>
      </div>
    </div>`;
}

// ===== logs =====
async function loadLogs() {
  const [logs, events] = await Promise.all([
    api('/moderation/logs?limit=150'),
    api('/moderation/events?limit=150')
  ]);
  state.logs = { logs: logs.logs || [], events: events.events || [] };
  renderLogs();
}

function renderLogs() {
  const { logs, events } = state.logs;
  $('#mod-main').innerHTML = `
    <div class="grid grid-2">
      <div class="panel">
        <div class="panel-head"><h3>Server console</h3><span class="chip ${logs.some((l) => l.level === 'error') ? 'red' : 'green'}">${logs.filter((l) => l.level === 'error').length} ERRORS</span></div>
        <div class="panel-body tight table-wrap" style="max-height:70vh;overflow-y:auto">
          <table class="mod-table">
            <thead><tr><th>Level</th><th>Message</th><th>When</th></tr></thead>
            <tbody>${logs.length ? logs.map((l) => `
              <tr><td><span class="chip ${l.level === 'error' ? 'red' : l.level === 'warn' ? 'gold' : ''}">${esc(String(l.level).toUpperCase())}</span></td>
              <td style="font-family:var(--mono);font-size:11px;overflow-wrap:anywhere">${esc(l.message).slice(0, 400)}</td>
              <td class="cell-sub">${timeAgo(l.ts)}</td></tr>`).join('') : '<tr><td colspan="3"><div class="empty">No console output yet.</div></td></tr>'}</tbody>
          </table>
        </div>
      </div>
      <div class="panel">
        <div class="panel-head"><h3>Player & system events</h3><span class="chip">${events.length}</span></div>
        <div class="panel-body tight"><div class="feed" style="max-height:70vh">${events.length ? events.map(eventRow).join('') : '<div class="empty">No events recorded.</div>'}</div></div>
      </div>
    </div>`;
}

// ===== actions =====
async function run(label, fn) {
  try {
    const result = await fn();
    toast(label, 'success');
    return result;
  } catch (error) {
    toast(error.message, 'error');
    throw error;
  }
}

function refresh() { loadSection(state.section); }

async function handleAction(action, button) {
  const d = state.dossier;
  const userId = d?.player?.id;

  switch (action) {
    case 'refresh-drops':
      return loadDrops();

    case 'save-drops': {
      const body = {
        enabled: $('#drops-enabled').value === '1',
        minGapSec: Number($('#drops-min').value),
        maxGapSec: Number($('#drops-max').value),
        claimSec: Number($('#drops-claim').value),
        playerCooldownSec: Number($('#drops-cooldown').value),
        chances: {
          Common: Number($('#drops-common').value),
          Rare: Number($('#drops-rare').value),
          Epic: Number($('#drops-epic').value),
          Legendary: Number($('#drops-legendary').value)
        }
      };
      await run('Drop settings saved.', () => api('/moderation/drops/settings', { method: 'PATCH', body }));
      return loadDrops();
    }

    case 'toggle-drops': {
      const enabled = !(state.drops?.settings?.enabled);
      await run(enabled ? 'Drops resumed.' : 'Drops paused.', () => api('/moderation/drops/settings', { method: 'PATCH', body: { enabled } }));
      return loadDrops();
    }

    case 'gs-save': {
      if (!state.gameConfig) return;
      try {
        const result = await run('Game settings saved - live for every player.', () => api('/moderation/game-config', {
          method: 'PATCH',
          body: { settings: gsClone(state.gameConfig.settings) }
        }));
        state.gameConfig = result;
        state.gsSaved = gsClone(result.settings);
        state.gsDirty = false;
        renderGameSettings();
      } catch (_) { /* toast already shown */ }
      return;
    }

    case 'gs-reload':
      return loadGameSettings();

    case 'gs-reset': {
      if (!await confirmBox('Reset every game setting (rewards, summon, needs, work, arcade, market) back to the defaults? This applies to all players immediately.', { title: 'Reset game settings', danger: true })) return;
      try {
        const result = await run('Game settings reset to defaults.', () => api('/moderation/game-config/reset', { method: 'POST', body: {} }));
        state.gameConfig = result;
        state.gsSaved = gsClone(result.settings);
        state.gsDirty = false;
        state.gsCategory = 'rewards';
        renderGameSettings();
      } catch (_) { /* toast already shown */ }
      return;
    }

    case 'clear-drops': {
      if (!await confirmBox('Delete the entire drop history for every player? Live drops and the log are removed immediately on all devices.', { title: 'Delete drop history', danger: true })) return;
      try {
        const result = await run('Drop history deleted.', () => api('/moderation/drops/history', { method: 'DELETE' }));
        state.drops = result;
        renderDropsAdmin();
      } catch (_) { /* toast already shown */ }
      return;
    }

    case 'drop-now': {
      const characterId = Number($('#pick-drop-id')?.value);
      if (!characterId) { toast('Pick a character from the suggestions first.', 'error'); return; }
      await run('Character dropped for every player.', () => api('/moderation/drops', { method: 'POST', body: { characterId } }));
      return loadDrops();
    }

    case 'rotate-banners':
      await run('Banners rotated.', () => api('/moderation/banners/rotate', { method: 'POST', body: {} }));
      return refresh();

    case 'rebuild-index':
      if (!await confirmBox('Rebuild the FTS5 search index and the summon pools from the current catalogue?', { title: 'Rebuild index' })) return;
      await run('Search index and pools rebuilt.', () => api('/moderation/catalog/rebuild', { method: 'POST', body: {} }));
      return;

    case 'import-media': {
      openModal(`
        <p class="eyebrow">ANILIST SYNC</p>
        <h3>Import a title</h3>
        <p>Paste an AniList media ID. No rate limit from here.</p>
        <form class="modal-form" id="import-form">
          <label class="field"><span>ANILIST MEDIA ID</span><input class="input" name="mediaId" type="number" min="1" required placeholder="e.g. 30002"></label>
          <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-primary" type="submit">IMPORT</button></div>
        </form>`);
      $('#import-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const mediaId = Number(new FormData(event.target).get('mediaId'));
        closeModal();
        toast('Import started…');
        try {
          const result = await api('/moderation/import', { method: 'POST', body: { mediaId } });
          toast(`Imported ${result.title}: ${result.characters} characters.`, 'success');
          loadCatalog();
        } catch (error) { toast(error.message, 'error'); }
      });
      return;
    }

    case 'checkpoint':
      await run('WAL checkpointed and database vacuumed.', () => api('/moderation/db/checkpoint', { method: 'POST', body: {} }));
      return loadDb();

    case 'backup':
      await run('Backup created.', () => api('/moderation/db/backup', { method: 'POST', body: {} }));
      return loadDb();

    case 'restore': {
      const input = $('#db-restore-file');
      const file = input?.files?.[0];
      if (!file) { toast('Choose a .db file first.', 'error'); return; }
      if (!await confirmBox(`Replace the ENTIRE live database with "${file.name}"?`, { title: 'Restore database', detail: 'A safety backup is taken automatically first.', danger: true, confirmLabel: 'RESTORE' })) return;
      const buffer = await file.arrayBuffer();
      await run('Database restored.', () => api('/moderation/db/restore', { method: 'POST', raw: true, body: buffer }));
      return loadDb();
    }

    case 'wipe': {
      const scope = $('#db-wipe-scope')?.value || 'chat';
      const label = { chat: 'all chat history', logs: 'activity, transactions and notifications', players: 'EVERY player account and all progression', seed: 'the ENTIRE database back to the clean seed snapshot' }[scope];
      if (!await confirmBox(`This permanently wipes ${label}.`, { title: 'Run wipe', detail: 'A safety backup is taken automatically first.', danger: true, confirmLabel: 'WIPE' })) return;
      await run('Wipe complete.', () => api('/moderation/db/wipe', { method: 'POST', body: { scope } }));
      return loadDb();
    }

    case 'save-settings': {
      const payload = {
        maintenanceMode: $('#set-maintenance').value === '1',
        maintenanceMessage: $('#set-maintenance-msg').value,
        registrationsOpen: $('#set-reg').value === '1',
        shellMinPc: $('#set-min-pc').value,
        shellMinAndroid: $('#set-min-android').value,
        shellNotes: $('#set-notes').value,
        shellCritical: $('#set-critical').value === '1'
      };
      await run('Server settings saved.', () => api('/moderation/settings', { method: 'PATCH', body: payload }));
      return;
    }

    case 'new-banner': {
      openModal(`
        <p class="eyebrow">SUMMON PROTOCOL</p><h3>Create custom banner</h3>
        <form class="modal-form" id="banner-form">
          <label class="field"><span>SLOT</span>
            <select class="input" name="slot"><option value="1">SLOT 1 — RADIANT</option><option value="2">SLOT 2 — AETHER</option></select>
          </label>
          ${characterPickerHtml('pick-banner')}
          <label class="field"><span>TITLE (OPTIONAL)</span><input class="input" name="title" maxlength="80" placeholder="Radiant Summon // Frieren"></label>
          <label class="field"><span>DAYS LIVE</span><input class="input" name="days" type="number" min="1" max="90" value="14"></label>
          <p class="cell-sub">Both banners charge 1 Ken / 10 Ken. The current banner in that slot is replaced immediately.</p>
          <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-primary" type="submit">CREATE</button></div>
        </form>`);
      wireCharacterPicker('pick-banner');
      $('#banner-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = new FormData(event.target);
        const characterId = Number(form.get('characterId'));
        if (!characterId) { toast('Pick a character from the suggestions first.', 'error'); return; }
        closeModal();
        try {
          await run('Banner created.', () => api('/moderation/banners', { method: 'POST', body: {
            characterId, slot: Number(form.get('slot')), title: form.get('title'), days: Number(form.get('days'))
          } }));
          loadBanners();
        } catch (_) {}
      });
      return;
    }

    case 'queue-banner': {
      openModal(`
        <p class="eyebrow">SCHEDULED BANNER</p><h3>Queue a banner</h3>
        <form class="modal-form" id="queue-form">
          <label class="field"><span>GOES LIVE IN SLOT</span>
            <select class="input" name="slot"><option value="1">SLOT 1</option><option value="2">SLOT 2</option></select>
          </label>
          ${characterPickerHtml('pick-queue')}
          <label class="field"><span>TITLE (OPTIONAL)</span><input class="input" name="title" maxlength="80" placeholder="Aether Summon // Gojo"></label>
          <label class="field"><span>DAYS LIVE</span><input class="input" name="days" type="number" min="1" max="90" value="14"></label>
          <p class="cell-sub">A queued banner starts automatically when that slot's current banner ends. You can also force it live from the queue table.</p>
          <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-gold" type="submit">QUEUE</button></div>
        </form>`);
      wireCharacterPicker('pick-queue');
      $('#queue-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = new FormData(event.target);
        const characterId = Number(form.get('characterId'));
        if (!characterId) { toast('Pick a character from the suggestions first.', 'error'); return; }
        closeModal();
        try {
          await run('Banner queued.', () => api('/moderation/banners/queue', { method: 'POST', body: {
            characterId, slot: Number(form.get('slot')), title: form.get('title'), days: Number(form.get('days'))
          } }));
          loadBanners();
        } catch (_) {}
      });
      return;
    }

    case 'new-auction': {
      openModal(`
        <p class="eyebrow">AUCTION HOUSE</p><h3>Spawn auction</h3>
        <form class="modal-form" id="auction-form">
          ${characterPickerHtml('pick-auction')}
          <label class="field"><span>SLOT (1-3)</span><input class="input" name="slot" type="number" min="1" max="3" value="1"></label>
          <label class="field"><span>STARTING BID (YEN)</span><input class="input" name="startingBid" type="number" min="0" value="2500"></label>
          <label class="field"><span>HOURS</span><input class="input" name="hours" type="number" min="1" max="168" value="24"></label>
          <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-gold" type="submit">SPAWN</button></div>
        </form>`);
      wireCharacterPicker('pick-auction');
      $('#auction-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = new FormData(event.target);
        const characterId = Number(form.get('characterId'));
        if (!characterId) { toast('Pick a character from the suggestions first.', 'error'); return; }
        closeModal();
        try {
          await run('Auction spawned.', () => api('/moderation/auctions', { method: 'POST', body: {
            characterId, slot: Number(form.get('slot')),
            startingBid: Number(form.get('startingBid')), hours: Number(form.get('hours'))
          } }));
          loadEconomy();
        } catch (_) {}
      });
      return;
    }

    default:
      void userId;
  }
}

async function promoteQueue(id) {
  if (!await confirmBox('Take this queued banner live right now? It replaces the current banner in that slot.', { title: 'Go live now', confirmLabel: 'GO LIVE' })) return;
  try {
    await run('Queued banner is now live.', () => api(`/moderation/banners/queue/${id}/promote`, { method: 'POST', body: {} }));
    loadBanners();
  } catch (_) {}
}

async function cancelQueue(id) {
  if (!await confirmBox('Remove this banner from the queue?', { title: 'Cancel queued banner', danger: true })) return;
  try {
    await run('Queued banner removed.', () => api(`/moderation/banners/queue/${id}`, { method: 'DELETE' }));
    loadBanners();
  } catch (_) {}
}

// ===== events =====
function bind() {
  $('#mod-login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const submit = $('#mod-login-submit');
    submit.disabled = true;
    submit.textContent = 'CHECKING…';
    try {
      await unlock($('#mod-password').value);
      $('#mod-password').value = '';
    } catch (error) {
      $('#mod-login-error').textContent = error.message;
    } finally {
      submit.disabled = false;
      submit.innerHTML = '<svg class="icon"><use href="#icon-lock"></use></svg> UNLOCK CONSOLE';
    }
  });

  $('#mod-nav').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-section]');
    if (btn) goto(btn.dataset.section);
  });

  $('#mod-refresh').addEventListener('click', refresh);

  $('#mod-logout').addEventListener('click', async () => {
    try { await api('/moderation/logout', { method: 'POST', body: { token: state.token } }); } catch (_) {}
    lockConsole();
  });

  $('#modal-root').addEventListener('click', (event) => {
    const pick = event.target.closest('[data-pick-id]');
    if (pick) {
      const input = $(`#${pick.dataset.pickInput}`);
      const hidden = $(`#${pick.dataset.pickInput}-id`);
      const list = $(`#${pick.dataset.pickInput}-list`);
      if (input) input.value = pick.dataset.pickName || '';
      if (hidden) hidden.value = pick.dataset.pickId;
      if (list) list.innerHTML = '';
      return;
    }
    if (event.target.closest('[data-close]')) closeModal();
  });

  $('#mod-main').addEventListener('input', gsOnEdit);
  $('#mod-main').addEventListener('change', gsOnEdit);

  $('#mod-main').addEventListener('click', async (event) => {
    const target = event.target;
    const gsTab = target.closest('[data-gs-cat]');
    if (gsTab) {
      state.gsCategory = gsTab.dataset.gsCat;
      return renderGameSettings();
    }
    // Character picker suggestions also render inside #mod-main (drops, game
    // settings, ...), so resolve picks here as well as in modals.
    const pick = target.closest('[data-pick-id]');
    if (pick) {
      const input = $(`#${pick.dataset.pickInput}`);
      const hidden = $(`#${pick.dataset.pickInput}-id`);
      const list = $(`#${pick.dataset.pickInput}-list`);
      if (input) input.value = pick.dataset.pickName || '';
      if (hidden) hidden.value = pick.dataset.pickId;
      if (list) list.innerHTML = '';
      return;
    }
    const gotoBtn = target.closest('[data-goto]');
    if (gotoBtn) return goto(gotoBtn.dataset.goto);

    const act = target.closest('[data-act]');
    if (act) return handleAction(act.dataset.act, act);

    // players table
    const playerRow = target.closest('[data-player]');
    if (playerRow && !target.closest('button')) return loadDossier(playerRow.dataset.player);
    const kickOnline = target.closest('[data-kick-online]');
    if (kickOnline) {
      if (await confirmBox('Revoke every session for this player?', { title: 'Force logout', danger: true })) {
        await run('Player kicked.', () => api(`/moderation/players/${kickOnline.dataset.kickOnline}/kick`, { method: 'POST', body: {} }));
        refresh();
      }
      return;
    }
    if (target.closest('[data-dossier-close]')) { state.dossier = null; $('#dossier-slot').innerHTML = ''; return; }
    const tab = target.closest('[data-dossier-tab]');
    if (tab) { state.dossierTab = tab.dataset.dossierTab; return renderDossier(); }

    const plPrev = target.closest('#pl-prev');
    if (plPrev) { state.players.page -= 1; return loadPlayers(); }
    const plNext = target.closest('#pl-next');
    if (plNext) { state.players.page += 1; return loadPlayers(); }
    const catPrev = target.closest('#cat-prev');
    if (catPrev) { state.catalog.page -= 1; return loadCatalog(); }
    const catNext = target.closest('#cat-next');
    if (catNext) { state.catalog.page += 1; return loadCatalog(); }
    const catTab = target.closest('[data-cat-tab]');
    if (catTab) { state.catalog.tab = catTab.dataset.catTab; state.catalog.page = 1; state.catalog.q = ''; return loadCatalog(); }
    const catRecent = target.closest('[data-cat-recent]');
    if (catRecent) { state.catalog.recent = !state.catalog.recent; state.catalog.page = 1; return loadCatalog(); }
    const queueLive = target.closest('[data-queue-live]');
    if (queueLive) return promoteQueue(Number(queueLive.dataset.queueLive));
    const queueDel = target.closest('[data-queue-del]');
    if (queueDel) return cancelQueue(Number(queueDel.dataset.queueDel));

    // dossier-specific actions (ban/mute/kick/notify/delete/give/pity)
    const dossierAct = target.closest('[data-dossier-act]');
    if (dossierAct && state.dossier) return dossierAction(dossierAct.dataset.dossierAct);
    const cooldown = target.closest('[data-cooldown]');
    if (cooldown) return dossierAction('cooldown', cooldown.dataset.cooldown);
    const rosterEdit = target.closest('[data-roster-edit]');
    if (rosterEdit) return editRosterRow(Number(rosterEdit.dataset.rosterEdit));
    const rosterRemove = target.closest('[data-roster-remove]');
    if (rosterRemove) return removeRosterRow(Number(rosterRemove.dataset.rosterRemove));
    const pityReset = target.closest('[data-pity-reset]');
    if (pityReset) return dossierAction('pity-one', pityReset.dataset.pityReset);

    // announcements
    if (target.closest('[data-ann-new]')) { state.annEdit = { title: '', body: '', kind: 'update', pinned: 0 }; return renderAnnouncements(); }
    if (target.closest('[data-ann-cancel]')) { state.annEdit = null; return renderAnnouncements(); }
    const annEdit = target.closest('[data-ann-edit]');
    if (annEdit) {
      const found = state.announcements.list.find((a) => a.id === Number(annEdit.dataset.annEdit));
      if (found) { state.annEdit = { ...found }; return renderAnnouncements(); }
    }
    const annDelete = target.closest('[data-ann-delete]');
    if (annDelete) {
      const id = Number(annDelete.dataset.annDelete);
      if (await confirmBox('Delete this announcement? Players who have not read it lose it.', { title: 'Delete announcement', danger: true })) {
        await run('Announcement deleted.', () => api(`/moderation/announcements/${id}`, { method: 'DELETE' }));
        return loadAnnouncements();
      }
    }

    // chat
    const chatDel = target.closest('[data-chat-del]');
    if (chatDel) {
      if (await confirmBox('Replace this message with a tombstone?', { title: 'Soft delete' })) {
        await run('Message hidden.', () => api(`/moderation/chat/${chatDel.dataset.chatDel}`, { method: 'DELETE' }));
        return loadChat();
      }
    }
    const chatPurge = target.closest('[data-chat-purge]');
    if (chatPurge) {
      if (await confirmBox('Permanently remove this message from the database?', { title: 'Purge message', danger: true })) {
        await run('Message purged.', () => api(`/moderation/chat/${chatPurge.dataset.chatPurge}?hard=1`, { method: 'DELETE' }));
        return loadChat();
      }
    }

    // catalog
    const mediaDel = target.closest('[data-media-del]');
    if (mediaDel) {
      const id = mediaDel.dataset.mediaDel;
      if (await confirmBox('Remove this title from the archive? Its characters are removed unless they also appear elsewhere.', { title: 'Remove media', danger: true })) {
        // 202 = queued; keep the row visible, greyed out, while it works.
        return startMediaRemoval(id);
      }
      return;
    }
    const charDel = target.closest('[data-char-del]');
    if (charDel) {
      if (await confirmBox('Delete this character? Every roster copy disappears too.', { title: 'Delete character', danger: true })) {
        await run('Character deleted.', () => api(`/moderation/characters/${charDel.dataset.charDel}`, { method: 'DELETE' }));
        return loadCatalog();
      }
    }
    const charEdit = target.closest('[data-char-edit]');
    if (charEdit) return editCharacter(Number(charEdit.dataset.charEdit));

    // economy
    const auctionSettle = target.closest('[data-auction-settle]');
    if (auctionSettle) {
      if (await confirmBox('Settle this auction right now? The highest bidder pays immediately.', { title: 'Settle auction' })) {
        await run('Auction settled.', () => api(`/moderation/auctions/${auctionSettle.dataset.auctionSettle}/settle`, { method: 'POST', body: {} }));
        return loadEconomy();
      }
    }
    const auctionCancel = target.closest('[data-auction-cancel]');
    if (auctionCancel) {
      if (await confirmBox('Cancel this auction and refund the highest bidder?', { title: 'Cancel auction', danger: true })) {
        await run('Auction cancelled and refunded.', () => api(`/moderation/auctions/${auctionCancel.dataset.auctionCancel}/cancel`, { method: 'POST', body: {} }));
        return loadEconomy();
      }
    }
    const listingCancel = target.closest('[data-listing-cancel]');
    if (listingCancel) {
      if (await confirmBox('Cancel this listing and return the character to its owner?', { title: 'Cancel listing', danger: true })) {
        await run('Listing cancelled.', () => api(`/moderation/market/listings/${listingCancel.dataset.listingCancel}`, { method: 'DELETE' }));
        return loadEconomy();
      }
    }
    const lobbyClose = target.closest('[data-lobby-close]');
    if (lobbyClose) {
      if (await confirmBox('Close this lobby and refund every stake?', { title: 'Close lobby', danger: true })) {
        await run('Lobby closed.', () => api(`/moderation/lobbies/${lobbyClose.dataset.lobbyClose}`, { method: 'DELETE' }));
        return loadEconomy();
      }
    }
  });

  // search inputs
  $('#mod-main').addEventListener('input', debounce((event) => {
    if (event.target.id === 'pl-search') { state.players.q = event.target.value; state.players.page = 1; loadPlayers(); }
    if (event.target.id === 'cat-search') { state.catalog.q = event.target.value; state.catalog.page = 1; loadCatalog(); }
    if (event.target.id === 'ann-body' || event.target.name === 'body') {
      const preview = $('#ann-preview');
      if (preview) preview.innerHTML = renderMarkdown(event.target.value);
      if (state.annEdit) state.annEdit.body = event.target.value;
    }
  }, 320));

  $('#mod-main').addEventListener('change', (event) => {
    if (event.target.id === 'pl-sort') { state.players.sort = event.target.value; state.players.page = 1; loadPlayers(); }
    if (event.target.id === 'cat-type') { state.catalog.type = event.target.value; state.catalog.page = 1; loadCatalog(); }
    if (event.target.id === 'cat-source') { state.catalog.source = event.target.value; state.catalog.page = 1; loadCatalog(); }
    if (event.target.id === 'cat-rarity') { state.catalog.rarity = event.target.value; state.catalog.page = 1; loadCatalog(); }
    if (event.target.name === 'body' && state.annEdit) state.annEdit.body = event.target.value;
    if (event.target.name === 'title' && state.annEdit) state.annEdit.title = event.target.value;
  });

  $('#mod-main').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (event.target.id === 'ann-form') {
      const form = new FormData(event.target);
      const payload = {
        title: form.get('title'), body: form.get('body'),
        kind: form.get('kind'), pinned: form.get('pinned') === '1'
      };
      try {
        if (state.annEdit?.id) await run('Announcement updated.', () => api(`/moderation/announcements/${state.annEdit.id}`, { method: 'PATCH', body: payload }));
        else await run('Announcement published.', () => api('/moderation/announcements', { method: 'POST', body: payload }));
        state.annEdit = null;
        loadAnnouncements();
      } catch (_) {}
      return;
    }
    if (event.target.id === 'broadcast-form') {
      const body = new FormData(event.target).get('body');
      try {
        await run('Broadcast sent.', () => api('/moderation/chat/broadcast', { method: 'POST', body: { body } }));
        loadChat();
      } catch (_) {}
      return;
    }
    if (event.target.id === 'dossier-account-form') {
      const form = new FormData(event.target);
      const payload = {
        displayName: form.get('displayName'),
        username: form.get('username'),
        yen: Number(form.get('yen')),
        ken: Number(form.get('ken')),
        level: Number(form.get('level')),
        exp: Number(form.get('exp')),
        rosterSlots: Number(form.get('rosterSlots'))
      };
      const password = String(form.get('password') || '');
      if (password) payload.password = password;
      try {
        state.dossier = await run('Account saved.', () => api(`/moderation/players/${state.dossier.player.id}`, { method: 'PATCH', body: payload }));
        renderDossier();
        loadPlayers();
      } catch (_) {}
      return;
    }
  });
}

async function dossierAction(kind, arg) {
  const d = state.dossier;
  if (!d) return;
  const id = d.player.id;
  try {
    if (kind === 'kick') {
      if (!await confirmBox('Revoke every session for this player? They are signed out immediately.', { title: 'Force logout', danger: true })) return;
      await run('Sessions revoked.', () => api(`/moderation/players/${id}/kick`, { method: 'POST', body: {} }));
      return loadDossier(id, true);
    }
    if (kind === 'notify') {
      openModal(`
        <p class="eyebrow">DIRECT MESSAGE</p><h3>Send notification</h3>
        <form class="modal-form" id="notify-form">
          <label class="field"><span>MESSAGE</span><input class="input" name="message" maxlength="240" required></label>
          <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-primary" type="submit">SEND</button></div>
        </form>`);
      $('#notify-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const message = new FormData(event.target).get('message');
        closeModal();
        await run('Notification sent.', () => api(`/moderation/players/${id}/notify`, { method: 'POST', body: { message } }));
      });
      return;
    }
    if (kind === 'ban') {
      const banned = d.player.isBanned;
      if (banned) {
        if (!await confirmBox('Lift this ban and let the player back in?', { title: 'Unban' })) return;
        await run('Player unbanned.', () => api(`/moderation/players/${id}`, { method: 'PATCH', body: { isBanned: false } }));
      } else {
        openModal(`
          <p class="eyebrow">ACCOUNT SUSPENSION</p><h3>Ban this player</h3>
          <form class="modal-form" id="ban-form">
            <label class="field"><span>REASON (SHOWN TO THE PLAYER)</span><input class="input" name="reason" maxlength="240" required placeholder="Cheating / abuse"></label>
            <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-danger" type="submit">BAN</button></div>
          </form>`);
        $('#ban-form').addEventListener('submit', async (event) => {
          event.preventDefault();
          const reason = new FormData(event.target).get('reason');
          closeModal();
          await run('Player banned and kicked.', () => api(`/moderation/players/${id}`, { method: 'PATCH', body: { isBanned: true, banReason: reason } }));
          loadDossier(id, true);
          loadPlayers();
        });
      }
      return;
    }
    if (kind === 'mute') {
      const until = Date.now() + 24 * 3600 * 1000;
      await run('Player muted for 24 hours.', () => api(`/moderation/players/${id}`, { method: 'PATCH', body: { mutedUntil: until } }));
      return loadDossier(id, true);
    }
    if (kind === 'mute-forever') {
      await run('Player muted permanently.', () => api(`/moderation/players/${id}`, { method: 'PATCH', body: { mutedUntil: -1 } }));
      return loadDossier(id, true);
    }
    if (kind === 'unmute') {
      await run('Player unmuted.', () => api(`/moderation/players/${id}`, { method: 'PATCH', body: { mutedUntil: 0 } }));
      return loadDossier(id, true);
    }
    if (kind === 'delete') {
      openModal(`
        <p class="eyebrow">PERMANENT</p><h3>Delete player</h3>
        <p>This erases the account, roster, wishlist, collections and progression. Type the username to confirm.</p>
        <form class="modal-form" id="delete-form">
          <label class="field"><span>TYPE ${esc(d.player.username)} TO CONFIRM</span><input class="input" name="confirm" required autocomplete="off"></label>
          <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-danger" type="submit">DELETE FOREVER</button></div>
        </form>`);
      $('#delete-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const value = String(new FormData(event.target).get('confirm') || '').trim();
        if (value.toLowerCase() !== d.player.username.toLowerCase()) { toast('Username does not match.', 'error'); return; }
        closeModal();
        try {
          await run('Player deleted.', () => api(`/moderation/players/${id}`, { method: 'DELETE' }));
          state.dossier = null;
          loadPlayers();
        } catch (_) {}
      });
      return;
    }
    if (kind === 'cooldown') {
      await run('Cooldowns reset.', () => api(`/moderation/players/${id}/cooldowns`, { method: 'POST', body: { scope: arg } }));
      return loadDossier(id, true);
    }
    if (kind === 'pity-one') {
      await run('Pity reset.', () => api(`/moderation/players/${id}/pity/reset`, { method: 'POST', body: { bannerId: Number(arg) } }));
      return loadDossier(id, true);
    }
    if (kind === 'pity-reset-all') {
      await run('All pity reset.', () => api(`/moderation/players/${id}/pity/reset`, { method: 'POST', body: {} }));
      return loadDossier(id, true);
    }
    if (kind === 'give-char') {
      openModal(`
        <p class="eyebrow">GRANT CHARACTER</p><h3>Give a character</h3>
        <form class="modal-form" id="give-form">
          <label class="field"><span>CHARACTER ID</span><input class="input" name="characterId" type="number" min="1" required></label>
          <label class="field"><span>RARITY (OPTIONAL OVERRIDE)</span>
            <select class="input" name="rarity"><option value="">KEEP ORIGINAL</option><option>Common</option><option>Rare</option><option>Epic</option><option>Legendary</option></select>
          </label>
          <label class="field"><span>LEVEL</span><input class="input" name="level" type="number" min="1" max="100" value="1"></label>
          <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-primary" type="submit">GIVE</button></div>
        </form>`);
      $('#give-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = new FormData(event.target);
        closeModal();
        try {
          await run('Character granted.', () => api(`/moderation/players/${id}/roster`, { method: 'POST', body: {
            characterId: Number(form.get('characterId')),
            rarity: form.get('rarity') || null,
            level: Number(form.get('level'))
          } }));
          state.dossierTab = 'roster';
          loadDossier(id, true);
        } catch (_) {}
      });
      return;
    }
  } catch (_) {
    /* toast already shown */
  }
}

async function editRosterRow(rosterId) {
  const row = state.dossier?.roster?.find((r) => r.id === rosterId);
  if (!row) return;
  openModal(`
    <p class="eyebrow">ROSTER EDIT</p><h3>${esc(row.character?.name || 'Character')}</h3>
    <form class="modal-form" id="roster-form">
      <div class="grid" style="grid-template-columns:1fr 1fr;gap:9px">
        <label class="field"><span>LEVEL</span><input class="input" name="level" type="number" min="1" max="100" value="${row.level}"></label>
        <label class="field"><span>EXP</span><input class="input" name="exp" type="number" min="0" value="${row.exp}"></label>
        <label class="field"><span>STARS</span><input class="input" name="stars" type="number" min="1" max="5" value="${row.stars}"></label>
        <label class="field"><span>HUNGER</span><input class="input" name="hunger" type="number" min="0" max="100" value="${row.hunger}"></label>
        <label class="field"><span>ENERGY</span><input class="input" name="energy" type="number" min="0" max="100" value="${row.energy}"></label>
        <label class="field"><span>TRUST</span><input class="input" name="trust" type="number" min="0" max="100" value="${row.trust ?? 100}"></label>
      </div>
      <label class="field"><span>STATUS</span>
        <select class="input" name="status">
          ${['active', 'runaway'].map((s) => `<option value="${s}" ${row.status === s ? 'selected' : ''}>${s.toUpperCase()}</option>`).join('')}
        </select>
      </label>
      <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-primary" type="submit">SAVE</button></div>
    </form>`);
  $('#roster-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const payload = {
      level: Number(form.get('level')), exp: Number(form.get('exp')), stars: Number(form.get('stars')),
      hunger: Number(form.get('hunger')), energy: Number(form.get('energy')),
      trust: Number(form.get('trust')), status: form.get('status')
    };
    closeModal();
    try {
      await run('Roster row saved.', () => api(`/moderation/players/${state.dossier.player.id}/roster/${rosterId}`, { method: 'PATCH', body: payload }));
      loadDossier(state.dossier.player.id, true);
    } catch (_) {}
  });
}

async function removeRosterRow(rosterId) {
  if (!await confirmBox('Remove this character from the player\'s roster?', { title: 'Remove character', danger: true })) return;
  try {
    await run('Character removed.', () => api(`/moderation/players/${state.dossier.player.id}/roster/${rosterId}`, { method: 'DELETE' }));
    loadDossier(state.dossier.player.id, true);
  } catch (_) {}
}

async function editCharacter(characterId) {
  const char = state.catalog.items.find((c) => c.id === characterId);
  if (!char) return;
  openModal(`
    <p class="eyebrow">CHARACTER EDIT</p><h3>${esc(char.name)}</h3>
    <form class="modal-form" id="char-form">
      <label class="field"><span>RARITY</span>
        <select class="input" name="rarity">${['Common', 'Rare', 'Epic', 'Legendary'].map((r) => `<option ${char.rarity === r ? 'selected' : ''}>${r}</option>`).join('')}</select>
      </label>
      <div class="confirm-actions"><button class="btn btn-ghost" type="button" data-close>CANCEL</button><button class="btn btn-primary" type="submit">SAVE</button></div>
    </form>`);
  $('#char-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const rarity = new FormData(event.target).get('rarity');
    closeModal();
    try {
      await run('Character updated.', () => api(`/moderation/characters/${characterId}`, { method: 'PATCH', body: { rarity } }));
      loadCatalog();
    } catch (_) {}
  });
}

// ===== desktop shell window controls =====
function applyShellControls() {
  const shell = window.oshiShell;
  if (!shell) return;
  document.body.classList.add('shell-desktop');
  const canMin = typeof shell.minimize === 'function';
  const canQuit = typeof shell.quit === 'function';
  $$('.shell-window-controls').forEach((el) => el.classList.toggle('hidden', !(canMin || canQuit)));
  $$('.shell-minimize').forEach((el) => el.classList.toggle('hidden', !canMin));
  $$('.shell-quit').forEach((el) => el.classList.toggle('hidden', !canQuit));
}

document.addEventListener('click', (event) => {
  const min = event.target.closest('[data-shell-minimize]');
  if (min) { window.oshiShell?.minimize?.(); return; }
  const quit = event.target.closest('[data-shell-quit]');
  if (quit) { window.oshiShell?.quit?.(); return; }
});

// ===== boot =====
async function init() {
  applyShellControls();
  bind();
  const valid = await restoreSession();
  if (valid) enterConsole();
  else lockConsole();
}

document.addEventListener('DOMContentLoaded', init);
