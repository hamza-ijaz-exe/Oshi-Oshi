'use strict';

const crypto = require('crypto');
const path = require('path');
const express = require('express');
const { initDB, setActivityListener, getUser } = require('./db');
const { cleanupSessions } = require('./auth');
const game = require('./game');
const live = require('./live');
const drops = require('./drops');
const routes = require('./routes');

live.hookConsole();
initDB();
// db.js calls the listener with ONE object: { userId, kind, message, meta }.
// Destructuring it positionally used to make every player action arrive with an
// empty message, which is why the feed only seemed to show moderation entries.
setActivityListener((entry) => {
  const { userId, kind, message, meta } = entry || {};
  const user = userId ? getUser(userId) : null;
  live.pushEvent(kind || 'activity', {
    userId,
    username: user?.username || null,
    displayName: user?.display_name || user?.username || null,
    message,
    meta
  });
});
live.startPresenceWatch();
drops.start();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
// App-only gatekeeper: blocks direct browser/curl access to the web UI & API.
// Off by default so local development keeps working in a browser; `main.py`
// (Wispbyte) sets APP_LOCK=1 so only the native shells get through.
const APP_LOCK = process.env.APP_LOCK === '1';
const APP_KEY = process.env.OSHI_APP_KEY || 'oshi-oshi-native-client-2026-v1';
const COOKIE_SECRET = process.env.OSHI_COOKIE_SECRET || crypto.createHash('sha256').update(`oshi-gate:${APP_KEY}`).digest('hex');

function signAppCookie(client) {
  const ts = String(Date.now());
  const payload = `${client}:${ts}`;
  const sig = crypto.createHmac('sha256', COOKIE_SECRET).update(payload).digest('hex').slice(0, 32);
  return `${payload}:${sig}`;
}

function verifyAppCookie(cookieHeader) {
  if (!cookieHeader) return null;
  const match = /(?:^|;\s*)oshi_app=([^;]+)/.exec(cookieHeader);
  if (!match) return null;
  const parts = decodeURIComponent(match[1]).split(':');
  if (parts.length !== 3) return null;
  const [client, ts, sig] = parts;
  if (!['electron', 'android'].includes(client)) return null;
  const expected = crypto.createHmac('sha256', COOKIE_SECRET).update(`${client}:${ts}`).digest('hex').slice(0, 32);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return client;
}

function constantEqual(aStr, bStr) {
  const a = Buffer.from(String(aStr || ''));
  const b = Buffer.from(String(bStr || ''));
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);
// Binary DB restore needs raw octet-stream before the JSON parser.
app.use('/api/moderation/db/restore', express.raw({ type: 'application/octet-stream', limit: '200mb' }));
app.use(express.json({ limit: '128kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  next();
});

// Minimal liveness ping for host/container healthchecks (no game data exposed).
app.get('/api/health', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, serverTime: Date.now() });
});

// App-only gatekeeper: blocks direct browser/curl access to the web UI & API.
app.use((req, res, next) => {
  if (!APP_LOCK) return next();
  const key = req.get('x-oshi-app-key');
  const client = String(req.get('x-oshi-client') || '').toLowerCase();
  if (constantEqual(key, APP_KEY) && ['electron', 'android', 'test'].includes(client || 'electron')) {
    const mode = ['electron', 'android'].includes(client) ? client : 'electron';
    res.setHeader('Set-Cookie', `oshi_app=${encodeURIComponent(signAppCookie(mode))}; Path=/; HttpOnly; SameSite=Lax; Max-Age=86400`);
    return next();
  }
  if (verifyAppCookie(req.headers.cookie)) {
    return next();
  }
  if (req.path.startsWith('/api')) {
    return res.status(403).json({ error: 'Access restricted to official Oshi Oshi desktop & mobile apps.', code: 'APP_REQUIRED' });
  }
  res.status(403).type('html').send(
    '<!doctype html><meta charset="utf-8"><title>403 // Oshi Oshi</title>' +
    '<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#0d0f14;color:#f2f5fa;font-family:system-ui,sans-serif">' +
    '<div style="text-align:center;padding:32px;border:1px solid rgba(255,255,255,.1);border-radius:16px;background:#161a23;max-width:420px">' +
    '<h2 style="margin:0 0 8px;color:#4cd7f6">Oshi Oshi</h2>' +
    '<p style="margin:0;color:#8b95a7;font-size:14px">Browser access is disabled. Open this game through the official Windows or Android app.</p>' +
    '</div></body>'
  );
});

app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use('/api', routes);
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});
app.use(express.static(PUBLIC_DIR, {
  extensions: ['html'],
  etag: true,
  lastModified: true,
  setHeaders: (res, filePath) => {
    // Always revalidate: the desktop and Android shells keep a persistent HTTP
    // cache, so a long max-age pins stale JS/CSS/HTML for up to an hour after a
    // deploy and makes "just update the server" look like it did nothing.
    // Revalidation is cheap (304) and a deploy is picked up on the next launch.
    res.setHeader('Cache-Control', 'no-cache');
    // Chrome needs the manifest served as JSON, not octet-stream.
    if (filePath.endsWith('.webmanifest')) {
      res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    }
  }
}));
app.get('*', (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }
  const status = routes.errorStatus(error);
  if (status >= 500) console.error(error);
  res.status(status).json({
    error: error.message || 'Internal server error.',
    code: error.code || (status >= 500 ? 'ERROR' : 'INVALID'),
    remaining: error.remaining || undefined
  });
});

game.ensurePools();
game.startScheduler();
const sessionCleanup = setInterval(() => {
  try { cleanupSessions(); } catch (error) { console.error('Session cleanup error:', error); }
}, 60 * 60 * 1000);
sessionCleanup.unref?.();

const server = app.listen(PORT, HOST, () => {
  console.log(`Oshi Oshi online at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});

function shutdown(signal) {
  console.log(`${signal} received; shutting down.`);
  game.stopScheduler();
  drops.stop();
  clearInterval(sessionCleanup);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = app;
