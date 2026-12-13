'use strict';

const fs = require('fs');
const path = require('path');
const { initDB, db, tx, now } = require('./db');

const DATASET_PATH = process.env.DATASET_PATH || path.join(__dirname, '..', '..', 'data', 'dataset.json');
const ROLE_SCORE = { MAIN: 3, SUPPORTING: 2, BACKGROUND: 1 };

function displayTitle(anime) {
  return anime?.title?.english || anime?.title?.romaji || anime?.title?.native || 'Unknown';
}

function rarityFor(favourites) {
  const value = Number(favourites) || 0;
  if (value >= 1000) return 'Legendary';
  if (value >= 100) return 'Epic';
  if (value >= 10) return 'Rare';
  return 'Common';
}

function readDataset() {
  if (!fs.existsSync(DATASET_PATH)) {
    throw new Error(`Dataset not found at ${DATASET_PATH}`);
  }
  const raw = fs.readFileSync(DATASET_PATH, 'utf8');
  return JSON.parse(raw);
}

function main() {
  initDB();
  const dataset = readDataset();
  const animeEntries = Object.entries(dataset.anime || {});
  const characterEntries = Object.entries(dataset.characters || {});
  const appearances = Array.isArray(dataset.appearances) ? dataset.appearances : [];

  const animeById = new Map();
  for (const [id, anime] of animeEntries) {
    animeById.set(Number(id), anime);
  }

  const primary = new Map();
  for (const appearance of appearances) {
    const animeId = Number(appearance.anime_id);
    const characterId = Number(appearance.character_id);
    const role = String(appearance.role || 'BACKGROUND').toUpperCase();
    const anime = animeById.get(animeId);
    const score = (ROLE_SCORE[role] || 0) * 1e12 + (Number(anime?.popularity) || 0);
    const previous = primary.get(characterId);
    if (!previous || score > previous.score) {
      primary.set(characterId, { animeId, role, score });
    }
  }

  const stamp = now();
  const insertAnime = db.prepare(`
    INSERT INTO anime (
      id, id_mal, title_romaji, title_english, title_native, format, status, season,
      season_year, episodes, duration, popularity, favourites, average_score, genres,
      is_adult, site_url, cover_large, cover_medium, banner_image, description, imported_at, source
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      id_mal = excluded.id_mal,
      title_romaji = excluded.title_romaji,
      title_english = excluded.title_english,
      title_native = excluded.title_native,
      format = excluded.format,
      status = excluded.status,
      season = excluded.season,
      season_year = excluded.season_year,
      episodes = excluded.episodes,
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
      source = excluded.source
  `);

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

  const insertAppearance = db.prepare(`
    INSERT OR IGNORE INTO appearances (anime_id, character_id, role) VALUES (?, ?, ?)
  `);

  const ftsInsert = db.prepare(`
    INSERT INTO character_fts (rowid, name_full, name_native, anime_title) VALUES (?, ?, ?, ?)
  `);

  tx(() => {
    for (const [id, anime] of animeEntries) {
      const animeId = Number(id);
      insertAnime.run(
        animeId,
        anime.idMal || null,
        anime.title?.romaji || null,
        anime.title?.english || null,
        anime.title?.native || null,
        anime.format || null,
        anime.status || null,
        anime.season || null,
        anime.seasonYear || null,
        anime.episodes || null,
        anime.duration || null,
        anime.popularity || 0,
        anime.favourites || 0,
        anime.averageScore || null,
        JSON.stringify(anime.genres || []),
        anime.isAdult ? 1 : 0,
        anime.siteUrl || null,
        anime.coverImage?.large || anime.coverImage?.medium || null,
        anime.coverImage?.medium || null,
        anime.bannerImage || null,
        anime.description || null,
        stamp,
        'dataset'
      );
    }

    for (const [id, character] of characterEntries) {
      const characterId = Number(id);
      const best = primary.get(characterId) || null;
      insertCharacter.run(
        characterId,
        character.name?.full || 'Unknown',
        character.name?.native || null,
        character.image?.large || character.image?.medium || null,
        character.image?.medium || null,
        character.favourites || 0,
        character.description || null,
        character.siteUrl || null,
        best?.animeId || null,
        best?.role || null,
        rarityFor(character.favourites),
        stamp
      );
    }

    for (const appearance of appearances) {
      insertAppearance.run(
        Number(appearance.anime_id),
        Number(appearance.character_id),
        String(appearance.role || 'BACKGROUND').toUpperCase()
      );
    }

    db.exec("INSERT INTO character_fts(character_fts) VALUES('delete-all')");
    // re-index ALL characters (not just this batch) so a partial import can't wipe the search index
    const ftsAll = db.prepare(`
      SELECT c.id, c.name_full, c.name_native,
             COALESCE(a.title_english, a.title_romaji, a.title_native, '') AS anime_title
      FROM characters c LEFT JOIN anime a ON a.id = c.primary_anime_id
    `);
    for (const row of ftsAll.all()) {
      ftsInsert.run(row.id, row.name_full || 'Unknown', row.name_native || '', row.anime_title || '');
    }
  });

  const counts = {
    anime: db.prepare('SELECT COUNT(*) AS count FROM anime').get().count,
    characters: db.prepare('SELECT COUNT(*) AS count FROM characters').get().count,
    appearances: db.prepare('SELECT COUNT(*) AS count FROM appearances').get().count
  };

  console.log(`Import complete: anime=${counts.anime} characters=${counts.characters} appearances=${counts.appearances}`);
  console.log(`Source: ${DATASET_PATH}`);
}

try {
  main();
} catch (error) {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}
