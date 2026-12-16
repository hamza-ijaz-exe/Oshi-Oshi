'use strict';

const { db, tx, now } = require('./db');
const { refreshPools } = require('./game');

const ENDPOINT = 'https://graphql.anilist.co';
const ROLE_SCORE = { MAIN: 3, SUPPORTING: 2, BACKGROUND: 1 };

const MEDIA_QUERY = `
  query ($id: Int, $page: Int) {
    Media(id: $id) {
      id
      idMal
      type
      title { romaji english native }
      format
      status
      season
      seasonYear
      startDate { year }
      episodes
      chapters
      volumes
      duration
      popularity
      favourites
      averageScore
      genres
      isAdult
      siteUrl
      description
      coverImage { large medium extraLarge }
      bannerImage
      characters(page: $page, perPage: 50, sort: [ROLE, RELEVANCE, ID]) {
        pageInfo { hasNextPage lastPage currentPage }
        edges {
          role
          node {
            id
            name { full native }
            image { large medium }
            favourites
            description
            siteUrl
          }
        }
      }
    }
  }
`;

function rarityFor(favourites) {
  const value = Number(favourites) || 0;
  if (value >= 1000) return 'Legendary';
  if (value >= 100) return 'Epic';
  if (value >= 10) return 'Rare';
  return 'Common';
}

function roleScore(role) {
  return ROLE_SCORE[String(role || '').toUpperCase()] || 0;
}

async function fetchPage(mediaId, page) {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      query: MEDIA_QUERY,
      variables: { id: Number(mediaId), page }
    }),
    signal: AbortSignal.timeout(20000)
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.errors?.length) {
    const message = payload?.errors?.[0]?.message || `AniList request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload?.data?.Media || null;
}

const SEARCH_QUERY = `
  query ($search: String, $page: Int, $adult: Boolean, $type: MediaType) {
    Page(page: $page, perPage: 12) {
      media(search: $search, type: $type, isAdult: $adult, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
        id
        type
        title { romaji english native }
        format
        status
        seasonYear
        startDate { year }
        episodes
        chapters
        volumes
        averageScore
        popularity
        isAdult
        coverImage { medium large }
      }
    }
  }
`;

async function searchPage(search, page, adult, type) {
  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify({
      query: SEARCH_QUERY,
      variables: { search, page, adult, type }
    }),
    signal: AbortSignal.timeout(20000)
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.errors?.length) {
    const message = payload?.errors?.[0]?.message || `AniList request failed (${response.status}).`;
    throw new Error(message);
  }
  return payload?.data?.Page?.media || [];
}

// Name search across the whole AniList catalogue, adult titles included.
// `type` is ALL (default, anime + manga), ANIME or MANGA. AniList has no
// `type_in`, so ALL issues one lookup per media type. Adult titles are hidden
// unless isAdult is requested explicitly, so every type is queried twice.
async function searchMedia(query, page = 1, type = 'ALL') {
  const search = String(query || '').trim().slice(0, 90);
  if (search.length < 2) {
    throw new Error('Type at least 2 characters to search AniList.');
  }
  const pageNumber = Math.min(20, Math.max(1, Number(page) || 1));
  const wanted = /^manga$/i.test(String(type || ''))
    ? ['MANGA']
    : /^anime$/i.test(String(type || ''))
      ? ['ANIME']
      : ['ANIME', 'MANGA'];
  const [safeLists, adultLists] = await (async () => {
    const settled = await Promise.allSettled([
      ...wanted.map((kind) => searchPage(search, pageNumber, false, kind)),
      ...wanted.map((kind) => searchPage(search, pageNumber, true, kind))
    ]);
    const failed = settled.filter((entry) => entry.status === 'rejected');
    if (failed.length === settled.length) throw failed[0].reason;
    const lists = settled.map((entry) => (entry.status === 'fulfilled' ? entry.value : []));
    return [lists.slice(0, wanted.length), lists.slice(wanted.length)];
  })();
  const merged = new Map();
  const absorb = (lists) => {
    lists.forEach((list, index) => {
      const kind = wanted[index];
      for (const [rank, media] of (list || []).entries()) {
        if (media?.id && !merged.has(media.id)) merged.set(media.id, { media, rank, kind });
      }
    });
  };
  absorb(safeLists);
  absorb(adultLists);
  const rows = [...merged.values()].sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    return (Number(b.media.popularity) || 0) - (Number(a.media.popularity) || 0);
  }).slice(0, 12);
  const ids = rows.map((entry) => entry.media.id);
  const inArchive = new Set(
    ids.length
      ? db.prepare(`SELECT id FROM anime WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids).map((row) => row.id)
      : []
  );
  return rows.map(({ media, kind }) => ({
    id: media.id,
    mediaType: media.type || kind,
    title: media.title?.english || media.title?.romaji || media.title?.native || `Media #${media.id}`,
    romaji: media.title?.romaji || '',
    native: media.title?.native || '',
    format: media.format || '',
    status: media.status || '',
    seasonYear: media.seasonYear || media.startDate?.year || null,
    episodes: media.episodes || null,
    chapters: media.chapters || null,
    volumes: media.volumes || null,
    averageScore: media.averageScore || null,
    isAdult: Boolean(media.isAdult),
    cover: media.coverImage?.large || media.coverImage?.medium || null,
    inArchive: inArchive.has(media.id)
  }));
}

// Rebuilds the contentless search index in a single transaction. (The old
// autocommit-per-row loop performed one disk sync per character, which is what
// melted the CPU on large catalogues.)
function rebuildFts() {
  const insert = db.prepare(
    'INSERT INTO character_fts (rowid, name_full, name_native, anime_title) VALUES (?, ?, ?, ?)'
  );
  const rows = db.prepare(`
    SELECT c.id, c.name_full, c.name_native,
           COALESCE(a.title_english, a.title_romaji, a.title_native, '') AS anime_title
    FROM characters c LEFT JOIN anime a ON a.id = c.primary_anime_id
  `).all();
  tx(() => {
    db.exec("INSERT INTO character_fts(character_fts) VALUES('delete-all')");
    for (const row of rows) {
      insert.run(row.id, row.name_full || 'Unknown', row.name_native || '', row.anime_title || '');
    }
  });
}

const tick = () => new Promise((resolve) => setImmediate(resolve));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const importState = {
  active: false,
  done: false,
  mediaId: null,
  phase: '',
  page: 0,
  pages: 0,
  startedAt: 0,
  error: null
};

function getImportState() {
  return { ...importState };
}

async function importMedia(mediaId) {
  const id = Number(mediaId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error('A positive AniList media ID is required.');
  }
  if (importState.active) {
    throw new Error('An AniList import is already running. Watch its progress first.');
  }
  Object.assign(importState, {
    active: true,
    done: false,
    mediaId: id,
    phase: 'media',
    page: 0,
    pages: 0,
    startedAt: Date.now(),
    error: null
  });

  return importRun(id).then(
    (result) => {
      Object.assign(importState, { active: false, done: true, phase: 'done' });
      return result;
    },
    (error) => {
      Object.assign(importState, { active: false, done: false, phase: 'error', error: error.message });
      throw error;
    }
  );
}

async function importRun(id) {
  const first = await fetchPage(id, 1);
  if (!first) throw new Error('AniList media not found.');
  const pages = Math.min(40, Math.max(1, Number(first.characters?.pageInfo?.lastPage) || 1));
  Object.assign(importState, { phase: 'characters', page: 1, pages, processed: 0 });

  const media = first;
  const stamp = now();
  const animeId = Number(media.id);
  const mediaType = String(media.type || '').toUpperCase() === 'MANGA' ? 'MANGA' : 'ANIME';
  const animeTitle = media.title?.english || media.title?.romaji || media.title?.native || `Media ${animeId}`;
  const releasedYear = media.seasonYear || media.startDate?.year || null;
  const animePopularity = Number(media.popularity) || 0;
  let characterCount = 0;
  let appearanceCount = 0;
  let processed = 0;
  let ftsDirty = false;

  // Upsert the anime itself first (tiny transaction).
  tx(() => {
    db.prepare(`
      INSERT INTO anime (
        id, id_mal, title_romaji, title_english, title_native, format, media_type, status, season,
        season_year, episodes, chapters, volumes, duration, popularity, favourites, average_score, genres,
        is_adult, site_url, cover_large, cover_medium, banner_image, description, imported_at, source
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'anilist')
      ON CONFLICT(id) DO UPDATE SET
        id_mal = excluded.id_mal,
        title_romaji = excluded.title_romaji,
        title_english = excluded.title_english,
        title_native = excluded.title_native,
        format = excluded.format,
        media_type = excluded.media_type,
        status = excluded.status,
        season = excluded.season,
        season_year = excluded.season_year,
        episodes = excluded.episodes,
        chapters = excluded.chapters,
        volumes = excluded.volumes,
        duration = excluded.duration,
        popularity = excluded.popularity,
        favourites = excluded.favourites,
        average_score = excluded.average_score,
        genres = excluded.genres,
        is_adult = excluded.is_adult,
        site_url = excluded.site_url,
        cover_large = excluded.cover_large,
        cover_medium = excluded.cover_medium,
        banner_image = excluded.banner_image,
        description = excluded.description,
        imported_at = excluded.imported_at,
        source = 'anilist'
    `).run(
      animeId,
      media.idMal || null,
      media.title?.romaji || null,
      media.title?.english || null,
      media.title?.native || null,
      media.format || null,
      mediaType,
      media.status || null,
      media.season || null,
      releasedYear,
      media.episodes || null,
      media.chapters || null,
      media.volumes || null,
      media.duration || null,
      media.popularity || 0,
      media.favourites || 0,
      media.averageScore || null,
      JSON.stringify(media.genres || []),
      media.isAdult ? 1 : 0,
      media.siteUrl || null,
      media.coverImage?.extraLarge || media.coverImage?.large || media.coverImage?.medium || null,
      media.coverImage?.medium || media.coverImage?.large || null,
      media.bannerImage || null,
      media.description || null,
      stamp
    );
  });
  await tick();

  const insertCharacter = db.prepare(`
    INSERT INTO characters (
      id, name_full, name_native, image_large, image_medium, favourites, description,
      site_url, primary_anime_id, primary_role, rarity, imported_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name_full = excluded.name_full,
      name_native = excluded.name_native,
      image_large = excluded.image_large,
      image_medium = excluded.image_medium,
      favourites = excluded.favourites,
      description = excluded.description,
      site_url = excluded.site_url,
      primary_anime_id = excluded.primary_anime_id,
      primary_role = excluded.primary_role,
      rarity = excluded.rarity,
      imported_at = excluded.imported_at
  `);
  const insertAppearance = db.prepare(
    'INSERT OR IGNORE INTO appearances (anime_id, character_id, role) VALUES (?, ?, ?)'
  );
  const getExisting = db.prepare('SELECT * FROM characters WHERE id = ?');
  const getAnimeInfo = db.prepare(
    "SELECT popularity, COALESCE(title_english, title_romaji, title_native, '') AS title FROM anime WHERE id = ?"
  );
  const ftsDelete = db.prepare(
    "INSERT INTO character_fts(character_fts, rowid, name_full, name_native, anime_title) VALUES('delete', ?, ?, ?, ?)"
  );
  const ftsInsert = db.prepare(
    'INSERT INTO character_fts (rowid, name_full, name_native, anime_title) VALUES (?, ?, ?, ?)'
  );

  // Characters are committed in small batches with an event-loop yield between
  // each one, so a huge anime/manga (up to 40 pages) never blocks the server
  // long enough to trip the host's CPU watchdog. Only the imported characters
  // touch the search index (incrementally) instead of rebuilding all 80k+ rows.
  const API_DELAY_MS = 250;
  const CHUNK = 20;
  for (let page = 1; page <= pages; page += 1) {
    let data;
    if (page === 1) {
      data = first;
    } else {
      await sleep(API_DELAY_MS);
      data = await fetchPage(id, page).catch(() => null);
    }
    if (!data) break;
    importState.page = page;
    const edges = data.characters?.edges || [];
    for (let index = 0; index < edges.length; index += CHUNK) {
      const slice = edges.slice(index, index + CHUNK);
      tx(() => {
        for (const edge of slice) {
          const node = edge.node;
          if (!node?.id) continue;
          const role = String(edge.role || 'BACKGROUND').toUpperCase();
          const characterId = Number(node.id);
          const existing = getExisting.get(characterId);
          const oldTitle = existing?.primary_anime_id
            ? (getAnimeInfo.get(existing.primary_anime_id)?.title || '')
            : '';
          let primaryAnimeId = existing?.primary_anime_id || null;
          let primaryRole = existing?.primary_role || null;

          if (!existing) {
            primaryAnimeId = animeId;
            primaryRole = role;
          } else {
            const existingScore = roleScore(existing.primary_role) * 1e12 + (Number(getAnimeInfo.get(existing.primary_anime_id)?.popularity) || 0);
            const nextScore = roleScore(role) * 1e12 + animePopularity;
            if (nextScore > existingScore) {
              primaryAnimeId = animeId;
              primaryRole = role;
            }
          }

          const newName = node.name?.full || 'Unknown';
          const newNative = node.name?.native || '';
          insertCharacter.run(
            characterId,
            newName,
            newNative,
            node.image?.large || node.image?.medium || null,
            node.image?.medium || null,
            node.favourites || 0,
            node.description || null,
            node.siteUrl || null,
            primaryAnimeId,
            primaryRole,
            rarityFor(node.favourites),
            stamp
          );
          insertAppearance.run(animeId, characterId, role);

          // Keep the search row in step with its character row.
          try {
            if (existing) ftsDelete.run(characterId, existing.name_full || 'Unknown', existing.name_native || '', oldTitle);
            const newTitle = primaryAnimeId === animeId
              ? animeTitle
              : (primaryAnimeId ? (getAnimeInfo.get(primaryAnimeId)?.title || '') : '');
            ftsInsert.run(characterId, newName, newNative, newTitle);
          } catch (_) {
            ftsDirty = true;
          }
          characterCount += 1;
          appearanceCount += 1;
          processed += 1;
        }
      });
      importState.processed = processed;
      await tick();
    }
  }

  tx(() => {
    db.prepare(`
      INSERT INTO anilist_imports (media_id, title, imported_at) VALUES (?, ?, ?)
      ON CONFLICT(media_id) DO UPDATE SET title = excluded.title, imported_at = excluded.imported_at
    `).run(animeId, animeTitle, stamp);
  });
  await tick();

  // Only fall back to a full rebuild if an incremental FTS edit was rejected.
  if (ftsDirty) {
    importState.phase = 'indexing';
    await tick();
    rebuildFts();
    await tick();
  }
  refreshPools();

  return {
    animeId,
    title: animeTitle,
    mediaType,
    chapters: media.chapters || null,
    characters: characterCount,
    appearances: appearanceCount,
    pages
  };
}

module.exports = { importMedia, rebuildFts, fetchPage, getImportState, searchMedia };
