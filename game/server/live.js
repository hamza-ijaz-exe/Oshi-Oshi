'use strict';

// Real-time telemetry bus for the Moderation Console: tracks who is currently
// online (platform, IP, last endpoint), streams every player/system event over
// SSE, and retains a bounded ring buffer of server events and error logs.
const MAX_EVENTS = 500;
const MAX_LOGS = 200;
// The client heartbeats every 10s, so 30s of silence means "gone" — was 2min,
// which is why players lingered online long after closing the app.
const ONLINE_TTL = 30 * 1000;

const events = [];
const logs = [];
const presence = new Map(); // userId -> { ... }
const subscribers = new Set(); // Set<res>
let nextEventId = 1;
let nextLogId = 1;
let consoleHooked = false;

function clientPlatform(req) {
  const explicit = String(req.get('x-oshi-client') || '').trim().toLowerCase();
  if (explicit === 'desktop' || explicit === 'android') return explicit;
  const ua = String(req.get('user-agent') || '');
  if (ua.includes('OshiShell/Android') || ua.includes('; wv)')) return 'android';
  if (ua.includes('Electron')) return 'desktop';
  return 'app';
}

function clientIp(req) {
  const forwarded = String(req.get('x-forwarded-for') || '').split(',')[0].trim();
  return forwarded || req.ip || req.socket?.remoteAddress || 'unknown';
}

function pushEvent(kind, data = {}) {
  const entry = {
    id: nextEventId++,
    ts: Date.now(),
    kind: String(kind || 'system'),
    userId: data.userId || null,
    username: data.username || null,
    displayName: data.displayName || null,
    message: String(data.message || ''),
    ip: data.ip || null,
    platform: data.platform || null,
    meta: data.meta || null
  };
  events.push(entry);
  if (events.length > MAX_EVENTS) events.shift();
  broadcast('event', entry);
  return entry;
}

function pushLog(level, text) {
  const entry = {
    id: nextLogId++,
    ts: Date.now(),
    level,
    message: String(text || '').slice(0, 2000)
  };
  logs.push(entry);
  if (logs.length > MAX_LOGS) logs.shift();
  broadcast('log', entry);
  return entry;
}

function recordPresence(req, user, actionLabel = null) {
  if (!user) return;
  const stamp = Date.now();
  const prev = presence.get(user.id);
  const ip = clientIp(req);
  const platform = clientPlatform(req);
  const path = `${req.method} ${req.path}`;
  const info = {
    userId: user.id,
    username: user.username,
    displayName: user.display_name || user.username,
    level: user.level || 1,
    ip,
    platform,
    lastPath: path,
    lastAction: actionLabel || prev?.lastAction || path,
    connectedAt: prev?.connectedAt || stamp,
    lastSeen: stamp
  };
  presence.set(user.id, info);
  if (!prev || stamp - prev.lastSeen > ONLINE_TTL) {
    broadcast('presence', getOnline());
    // Feed entry too, so the console shows arrivals without any extra polling.
    pushEvent('presence', {
      userId: user.id,
      username: user.username,
      displayName: info.displayName,
      platform,
      ip,
      message: `${info.displayName} came online (${platform})`
    });
  }
}

function dropPresence(userId) {
  if (!userId) return;
  if (presence.delete(userId)) {
    broadcast('presence', getOnline());
  }
}

function getOnline() {
  const cutoff = Date.now() - ONLINE_TTL;
  const list = [];
  for (const [id, item] of presence) {
    if (item.lastSeen < cutoff) {
      presence.delete(id);
      continue;
    }
    list.push(item);
  }
  list.sort((a, b) => b.lastSeen - a.lastSeen);
  return list;
}

// Players only leave the map when they stop pinging. Without this sweep the
// console's online panel never shrank unless somebody else connected.
let presenceWatch = null;
let lastOnlineCount = -1;

function startPresenceWatch() {
  if (presenceWatch) return;
  presenceWatch = setInterval(() => {
    const cutoff = Date.now() - ONLINE_TTL;
    for (const [id, item] of presence) {
      if (item.lastSeen >= cutoff) continue;
      presence.delete(id);
      pushEvent('presence', {
        userId: item.userId,
        username: item.username,
        displayName: item.displayName,
        platform: item.platform,
        message: `${item.displayName} went offline`
      });
    }
    const online = getOnline();
    if (online.length !== lastOnlineCount) {
      lastOnlineCount = online.length;
      broadcast('presence', online);
    }
  }, 5000);
  presenceWatch.unref?.();
}

function stopPresenceWatch() {
  if (!presenceWatch) return;
  clearInterval(presenceWatch);
  presenceWatch = null;
  lastOnlineCount = -1;
}

function getEvents(limit = 150) {
  return events.slice(-Math.min(MAX_EVENTS, Math.max(1, Number(limit) || 150))).reverse();
}

function getLogs(limit = 100) {
  return logs.slice(-Math.min(MAX_LOGS, Math.max(1, Number(limit) || 100))).reverse();
}

function broadcast(type, payload) {
  if (!subscribers.size) return;
  const frame = `event: ${type}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of subscribers) {
    try {
      res.write(frame);
    } catch (_) {
      subscribers.delete(res);
    }
  }
}

function subscribe(res) {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();
  subscribers.add(res);
  res.write(`event: snapshot\ndata: ${JSON.stringify({
    online: getOnline(),
    events: getEvents(80),
    logs: getLogs(50)
  })}\n\n`);
  const heartbeat = setInterval(() => {
    try {
      res.write(`event: ping\ndata: ${Date.now()}\n\n`);
    } catch (_) {
      clearInterval(heartbeat);
      subscribers.delete(res);
    }
  }, 20000);
  heartbeat.unref?.();
  res.on('close', () => {
    clearInterval(heartbeat);
    subscribers.delete(res);
  });
}

function hookConsole() {
  if (consoleHooked) return;
  consoleHooked = true;
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...args) => {
    origError(...args);
    const text = args.map((arg) => (arg instanceof Error ? arg.stack || arg.message : String(arg))).join(' ');
    pushLog('error', text);
  };
  console.warn = (...args) => {
    origWarn(...args);
    const text = args.map((arg) => String(arg)).join(' ');
    pushLog('warn', text);
  };
}

module.exports = {
  clientPlatform,
  clientIp,
  pushEvent,
  pushLog,
  recordPresence,
  dropPresence,
  startPresenceWatch,
  stopPresenceWatch,
  getOnline,
  getEvents,
  getLogs,
  broadcast,
  subscribe,
  hookConsole
};
