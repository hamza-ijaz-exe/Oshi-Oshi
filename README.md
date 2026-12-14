# Oshi Oshi

A multiplayer anime character collection game — gacha summons, auctions,
market, work & quests, Guess the Character, Global Chat and Announcements —
plus a full **Moderation Console**.

Everything a player sees is served by one Node.js service. The Windows and
Android apps are thin shells around that URL, which is what makes updates
live: push to GitHub → Wispbyte pulls → every client picks it up on its next
launch, with **no re-install**.

```
.
├── main.py                  Wispbyte entry point (provisions Node 24, runs the game)
├── requirements.txt         intentionally empty (stdlib only)
├── game/                    Node 24 service + web client + moderation console
│   ├── data/seed.db.gz      clean catalogue snapshot (5,002 titles / 83,319 characters)
│   ├── server/              express API, game logic, moderation engine, live telemetry
│   └── public/              game UI, moderation UI, styles, service worker
├── desktop/                 Electron shell (fullscreen Windows app + NSIS installer)
├── android/                 Kotlin WebView app (fullscreen Android app + APK)
├── scripts/                 dataset scraper + seed builder
└── .github/workflows/       builds the .exe and .apk on every tag
```

---

## Deploying to Wispbyte

1. Fork / push this repo to GitHub (`hamza-ijaz-exe/Oshi-Oshi`).
2. In Wispbyte, create a **Python** server and connect the GitHub repo
   (startup file `main.py`).
3. `main.py` does the rest on first boot:
   - downloads official Node 24 into `.runtime/` if the container has none,
   - runs `npm install --omit=dev` if `node_modules` is missing,
   - starts `game/server/index.js` and restarts it if it ever crashes.
4. Environment variables (all optional):

   | Variable | Default | Purpose |
   |---|---|---|
   | `SERVER_PORT` / `PORT` | `3000` | HTTP port (Wispbyte sets this) |
   | `MODERATION_KEY` | **required** (not stored in this repo) | Moderation Console password — set it in the Wispbyte environment; without it moderation login is disabled |
   | `APP_LOCK` | `1` in `main.py` | `1` = only the native apps can reach the game (plain `node server/index.js` leaves it **off** for local browser testing) |
   | `TRUST_PROXY` | `1` | honour `X-Forwarded-For` for real player IPs |
   | `OSHI_BUILD` | auto | build stamp published by `/api/version` |

   > **No Environment Variables UI?** Put a `.env` file at the project root
   > (one `KEY=VALUE` per line, e.g. `MODERATION_KEY=...`). `main.py` loads it
   > on boot; the file is gitignored, so it is never pushed to GitHub.

5. Pushing to `main` again redeploys — that is the whole update flow for
   content, UI and game logic.

> **Never commit `game/data/game.db`.** It is gitignored; a fresh server is
> hydrated from `game/data/seed.db.gz` automatically on first boot.

---

## App-only access (browsers are blocked)

With `APP_LOCK=1` (the default) the server answers `403` to any browser or
`curl` request. Only the official shells get through:

- **Windows** — Electron injects `X-Oshi-App-Key` on every request.
- **Android** — the app mints a signed `oshi_app` cookie (same HMAC scheme).

To test from a browser during development, start the server with `APP_LOCK=0`.

---

## Moderation Console

Open the game's login screen → **small shield button, top-right** → enter the
moderation password. The console is at `/moderation.html`.

Sections: **Overview & Live** (who's online, live action feed, economy and
catalogue stats), **Players** (full dossier editor: wallet, level, password,
ban/mute/kick/delete, roster give/edit/remove, pity, cooldowns, transactions,
activity, summon log), **Announcements** (create/edit/pin with live markdown
preview — feeds the in-game page and its red rail dot), **Global Chat**
(broadcast + soft delete/purge), **Anime & Manga DB** (search, filter, remove a
title, edit character rarity, import from AniList, rebuild index), **Banners &
Pity**, **Economy & Matches** (spawn/settle auctions, cancel listings, close
lobbies), **Database** (table explorer, WAL checkpoint, backup/ download /
restore / wipe), **Server Controls** (maintenance, registration lock, client
update channel) and **Logs** (console + player events, streamed live over SSE).

---

## Building the apps yourself

```bash
# Windows installer + portable exe
cd desktop && npm install && npm run dist     # -> desktop/dist/

# Android APK
cd android && gradle :app:assembleRelease     # -> android/app/build/outputs/apk/release/
```

Or just tag a release and let GitHub Actions build both:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

Artifacts land on the GitHub Releases page — that is also the feed
`electron-updater` and the Android update prompt read from.

---

## Live updates

- **99% of changes** (game code, UI, prices, bugs, DB schema) are served by the
  server. Clients poll `/api/version`; when the build stamp moves, a slim
  `UPDATE READY · RELOAD` chip appears in the topbar. No restart, no download.
- **Shell changes** (window behaviour, icons) need a new `.exe` / `.apk`, which
  the native shells offer automatically via GitHub Releases.

---

## Development

```bash
cd game && npm install
APP_LOCK=0 node server/index.js     # http://localhost:3000
```

Seed refresh after big catalogue changes: `node scripts/build-seed.js`.
