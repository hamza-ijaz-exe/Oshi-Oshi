import argparse
import json
import math
import os
import random
import shutil
import sys
import time
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import requests

API_URL = "https://graphql.anilist.co"
SCHEMA_VERSION = 2
DEFAULT_TARGET = 1000
MAX_TARGET = 5000
CATALOG_PER_PAGE = 50
CHARACTERS_PER_PAGE = 25
DEFAULT_BATCH_SIZE = 10
MAX_BATCH_SIZE = 20
DEFAULT_TIMEOUT = 30
DEFAULT_RETRIES = 6
ROLE_PRIORITY = {"MAIN": 3, "SUPPORTING": 2, "BACKGROUND": 1}

CATALOG_QUERY = """
query ($page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    media(
      type: ANIME
      sort: [POPULARITY_DESC]
      isAdult: false
      format_in: [TV, TV_SHORT, MOVIE, OVA, ONA, SPECIAL]
    ) {
      id
      idMal
      title { romaji english native }
      format
      status
      seasonYear
      episodes
      duration
      popularity
      favourites
      averageScore
      genres
      isAdult
      siteUrl
      coverImage { large medium }
    }
  }
}
"""

CHARACTER_NODE = """
id
name { full native }
image { large medium }
favourites
description
siteUrl
"""


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def clamp(value, low, high):
    return max(low, min(high, value))


def read_json(path, default=None):
    if not path.exists():
        return default
    with path.open("r", encoding="utf-8") as handle:
        return json.load(handle)


def atomic_write_json(path, data, compact=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path = path.with_name(path.name + ".tmp")
    with temp_path.open("w", encoding="utf-8") as handle:
        if compact:
            json.dump(data, handle, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(data, handle, ensure_ascii=False, indent=2)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temp_path, path)


class Logger:
    def __init__(self, data_dir, verbose=False):
        data_dir.mkdir(parents=True, exist_ok=True)
        self.verbose = verbose
        self.path = data_dir / "collector.log"
        self.handle = self.path.open("a", encoding="utf-8")

    def close(self):
        self.handle.close()

    def _write(self, level, message):
        line = f"{utc_now()} [{level}] {message}"
        print(line, flush=True)
        self.handle.write(line + "\n")
        self.handle.flush()

    def info(self, message):
        self._write("INFO", message)

    def warning(self, message):
        self._write("WARN", message)

    def error(self, message):
        self._write("ERROR", message)

    def debug(self, message):
        if self.verbose:
            self._write("DEBUG", message)


class AniListError(Exception):
    pass


class TransientAniListError(AniListError):
    pass


class FatalAniListError(AniListError):
    pass


class PageDepthError(FatalAniListError):
    pass


@dataclass
class PageResult:
    item: dict
    edges: list
    has_next: bool
    truncated: bool = False


def error_message(body):
    errors = body.get("errors") or []
    return "; ".join(str(item.get("message", item)) for item in errors)


def is_page_depth(message):
    lowered = message.lower()
    return "page depth" in lowered or "maximum allowed for api requests" in lowered


def is_rate_limit(message):
    lowered = message.lower()
    return "too many requests" in lowered or "rate limit" in lowered


class AniListClient:
    def __init__(self, logger, timeout=DEFAULT_TIMEOUT, retries=DEFAULT_RETRIES):
        self.logger = logger
        self.session = requests.Session()
        self.session.headers.update(
            {
                "Content-Type": "application/json",
                "Accept": "application/json",
                "User-Agent": "AnimeCollectionCollector/1.0",
            }
        )
        self.timeout = (10, timeout)
        self.retries = max(1, retries)
        self.last_request_at = 0.0
        self.min_interval = 2.2
        self.remaining = None
        self.reset_at = None

    def close(self):
        self.session.close()

    def _update_limits(self, response):
        headers = response.headers
        limit = headers.get("X-RateLimit-Limit")
        remaining = headers.get("X-RateLimit-Remaining")
        reset = headers.get("X-RateLimit-Reset")
        if limit:
            try:
                self.min_interval = max(1.0, (60.0 / int(limit)) + 0.2)
            except ValueError:
                pass
        if remaining is not None:
            try:
                self.remaining = int(remaining)
            except ValueError:
                self.remaining = None
        if reset:
            try:
                value = float(reset)
                if value > 1_000_000_000_000:
                    value /= 1000.0
                if value > 1_000_000_000:
                    self.reset_at = value
                else:
                    self.reset_at = time.time() + value
            except ValueError:
                self.reset_at = None

    def _pace(self):
        if self.remaining is not None and self.remaining <= 0:
            wait = 60.0
            if self.reset_at:
                wait = max(1.0, self.reset_at - time.time() + 1.0)
            self.logger.info(f"Rate limit exhausted; sleeping {wait:.1f}s")
            time.sleep(wait)
            self.remaining = None
            self.reset_at = None
        wait = self.last_request_at + self.min_interval - time.monotonic()
        if wait > 0:
            time.sleep(wait)

    def _backoff(self, attempt, reason):
        wait = min(60.0, (2 ** attempt) + random.uniform(0.0, 0.75))
        self.logger.warning(f"{reason}; retrying in {wait:.1f}s (attempt {attempt}/{self.retries})")
        time.sleep(wait)

    def _retry_after(self, response):
        value = response.headers.get("Retry-After")
        if value:
            try:
                return max(1.0, float(value))
            except ValueError:
                pass
        reset = response.headers.get("X-RateLimit-Reset")
        if reset:
            try:
                parsed = float(reset)
                if parsed > 1_000_000_000_000:
                    parsed /= 1000.0
                if parsed > 1_000_000_000:
                    return max(1.0, parsed - time.time() + 1.0)
                return max(1.0, parsed)
            except ValueError:
                pass
        return 60.0

    def query(self, query, variables):
        for attempt in range(1, self.retries + 1):
            self._pace()
            self.last_request_at = time.monotonic()
            try:
                response = self.session.post(
                    API_URL,
                    json={"query": query, "variables": variables},
                    timeout=self.timeout,
                )
            except requests.exceptions.Timeout:
                if attempt >= self.retries:
                    raise TransientAniListError("AniList request timed out")
                self._backoff(attempt, "Request timed out")
                continue
            except requests.exceptions.ConnectionError as exc:
                if attempt >= self.retries:
                    raise TransientAniListError(f"AniList connection failed: {exc}")
                self._backoff(attempt, "Connection failed")
                continue
            except requests.exceptions.RequestException as exc:
                if attempt >= self.retries:
                    raise TransientAniListError(f"AniList request failed: {exc}")
                self._backoff(attempt, "Request failed")
                continue

            self._update_limits(response)

            if response.status_code == 429:
                if attempt >= self.retries:
                    raise TransientAniListError("AniList rate limit retries exhausted")
                wait = self._retry_after(response)
                self.logger.warning(f"HTTP 429; sleeping {wait:.1f}s")
                time.sleep(wait)
                self.remaining = None
                self.reset_at = None
                continue

            if response.status_code >= 500:
                if attempt >= self.retries:
                    raise TransientAniListError(f"AniList server error {response.status_code}")
                self._backoff(attempt, f"HTTP {response.status_code}")
                continue

            try:
                body = response.json()
            except ValueError:
                if attempt >= self.retries:
                    raise TransientAniListError("AniList returned invalid JSON")
                self._backoff(attempt, "Invalid JSON")
                continue

            if response.status_code == 400:
                message = error_message(body) or "AniList rejected the request"
                if is_page_depth(message):
                    raise PageDepthError(message)
                if is_rate_limit(message):
                    if attempt >= self.retries:
                        raise TransientAniListError(message)
                    wait = self._retry_after(response)
                    self.logger.warning(f"Rate limit response; sleeping {wait:.1f}s")
                    time.sleep(wait)
                    continue
                raise FatalAniListError(message)

            if response.status_code != 200:
                message = error_message(body) or f"HTTP {response.status_code}"
                raise FatalAniListError(message)

            errors = body.get("errors") or []
            if errors:
                message = error_message(body)
                if is_page_depth(message):
                    raise PageDepthError(message)
                if is_rate_limit(message):
                    if attempt >= self.retries:
                        raise TransientAniListError(message)
                    wait = self._retry_after(response)
                    self.logger.warning(f"Rate limit response; sleeping {wait:.1f}s")
                    time.sleep(wait)
                    continue
                if body.get("data") is None:
                    raise FatalAniListError(message)
                self.logger.warning(f"Partial GraphQL errors: {message}")

            return body

        raise TransientAniListError("AniList retries exhausted")


def normalize_anime(media, rank):
    return {
        "id": media.get("id"),
        "idMal": media.get("idMal"),
        "rank": rank,
        "title": media.get("title") or {},
        "format": media.get("format"),
        "status": media.get("status"),
        "seasonYear": media.get("seasonYear"),
        "episodes": media.get("episodes"),
        "duration": media.get("duration"),
        "popularity": media.get("popularity"),
        "favourites": media.get("favourites"),
        "averageScore": media.get("averageScore"),
        "genres": media.get("genres") or [],
        "isAdult": bool(media.get("isAdult")),
        "siteUrl": media.get("siteUrl"),
        "coverImage": media.get("coverImage") or {},
        "inCurrentTarget": True,
    }


def fetch_catalog(client, target, logger):
    pages = max(1, math.ceil(target / CATALOG_PER_PAGE))
    anime = []
    seen = set()
    for page in range(1, pages + 1):
        body = client.query(CATALOG_QUERY, {"page": page, "perPage": CATALOG_PER_PAGE})
        page_data = (body.get("data") or {}).get("Page") or {}
        media = page_data.get("media") or []
        if not media:
            break
        for entry in media:
            anime_id = entry.get("id")
            if anime_id is None or anime_id in seen:
                continue
            seen.add(anime_id)
            anime.append(normalize_anime(entry, len(anime) + 1))
            if len(anime) >= target:
                break
        logger.info(f"Catalog page {page}/{pages}: {len(anime)}/{target} anime")
        if len(anime) >= target:
            break
    if len(anime) < target:
        logger.warning(f"Catalog returned only {len(anime)} of {target} requested anime")
    return {
        "schema_version": SCHEMA_VERSION,
        "source": "AniList GraphQL",
        "fetched_at": utc_now(),
        "target": target,
        "count": len(anime),
        "anime": anime,
    }


def merge_catalog(old, new, target):
    merged = []
    seen = set()
    for entry in new.get("anime") or []:
        anime_id = entry.get("id")
        if anime_id is None or anime_id in seen:
            continue
        seen.add(anime_id)
        copied = dict(entry)
        copied["rank"] = len(merged) + 1
        copied["inCurrentTarget"] = True
        merged.append(copied)
    for entry in old.get("anime") or []:
        anime_id = entry.get("id")
        if anime_id is None or anime_id in seen:
            continue
        seen.add(anime_id)
        copied = dict(entry)
        copied["inCurrentTarget"] = False
        merged.append(copied)
    return {
        "schema_version": SCHEMA_VERSION,
        "source": "AniList GraphQL",
        "fetched_at": new.get("fetched_at") or utc_now(),
        "target": target,
        "count": len(merged),
        "anime": merged,
    }


def catalog_path(data_dir):
    return data_dir / "catalog.json"


def progress_path(data_dir):
    return data_dir / "progress.json"


def dataset_path(data_dir):
    return data_dir / "dataset.json"


def shards_dir(data_dir):
    return data_dir / "shards"


def shard_path(data_dir, anime_id):
    return shards_dir(data_dir) / f"anime_{anime_id}.json"


def load_catalog(data_dir):
    return read_json(catalog_path(data_dir))


def migrate_progress(progress):
    progress["schema_version"] = SCHEMA_VERSION
    progress.setdefault("active_batch", None)
    progress.setdefault("batch_history", [])
    progress["target"] = clamp(int(progress.get("target", DEFAULT_TARGET)), 1, MAX_TARGET)
    return progress


def load_progress(data_dir):
    progress = read_json(progress_path(data_dir))
    if progress is None:
        return None
    return migrate_progress(progress)


def save_progress(data_dir, progress):
    progress["updated_at"] = utc_now()
    atomic_write_json(progress_path(data_dir), progress)


def ensure_catalog(client, data_dir, target, refresh, logger):
    old = load_catalog(data_dir)
    if old and not refresh and int(old.get("target", 0)) >= target and old.get("anime"):
        logger.info(f"Using existing catalog: {len(old.get('anime') or [])} anime")
        return old
    logger.info(f"Fetching catalog for top {target} anime")
    new = fetch_catalog(client, target, logger)
    if old:
        new = merge_catalog(old, new, target)
    atomic_write_json(catalog_path(data_dir), new)
    logger.info(f"Catalog saved: {new['count']} anime")
    return new


def default_progress(target):
    return {
        "schema_version": SCHEMA_VERSION,
        "target": target,
        "catalog_target": 0,
        "created_at": utc_now(),
        "updated_at": utc_now(),
        "anime_state": {},
        "active_batch": None,
        "batch_history": [],
        "last_error": None,
    }


def catalog_entry_map(catalog):
    return {
        str(entry.get("id")): entry
        for entry in (catalog or {}).get("anime") or []
        if entry.get("id") is not None
    }


def batch_pending_entries(active_batch, catalog, progress):
    states = progress.get("anime_state") or {}
    by_id = catalog_entry_map(catalog)
    pending = []
    missing = []
    for anime_id in active_batch.get("anime_ids") or []:
        key = str(anime_id)
        entry = by_id.get(key)
        if entry is None:
            missing.append(anime_id)
            continue
        if not (states.get(key) or {}).get("completed"):
            pending.append(entry)
    return pending, missing


def batch_complete(active_batch, progress):
    states = progress.get("anime_state") or {}
    anime_ids = active_batch.get("anime_ids") or []
    return bool(anime_ids) and all((states.get(str(anime_id)) or {}).get("completed") for anime_id in anime_ids)


def batch_counts(active_batch, progress):
    states = progress.get("anime_state") or {}
    anime_ids = active_batch.get("anime_ids") or []
    completed = sum(1 for anime_id in anime_ids if (states.get(str(anime_id)) or {}).get("completed"))
    return completed, len(anime_ids) - completed


def desired_catalog_size(catalog, progress, target):
    anime = (catalog or {}).get("anime") or []
    if not anime:
        return clamp(target, 1, MAX_TARGET)
    states = progress.get("anime_state") or {}
    pending = sum(1 for entry in anime if not (states.get(str(entry.get("id"))) or {}).get("completed"))
    needed = max(0, target - pending)
    return clamp(len(anime) + needed, 1, MAX_TARGET)


def start_batch(catalog, progress, target):
    states = progress.get("anime_state") or {}
    pending = [
        entry
        for entry in catalog.get("anime") or []
        if not (states.get(str(entry.get("id"))) or {}).get("completed")
    ]
    selected = pending[:target]
    if not selected:
        return None
    return {
        "started_at": utc_now(),
        "target": target,
        "size": len(selected),
        "start_rank": selected[0].get("rank"),
        "end_rank": selected[-1].get("rank"),
        "anime_ids": [entry.get("id") for entry in selected],
    }


def finish_batch(progress, logger):
    active = progress.get("active_batch")
    if not active or not batch_complete(active, progress):
        return False
    completed = dict(active)
    completed["completed_at"] = utc_now()
    history = progress.setdefault("batch_history", [])
    history.append(completed)
    progress["batch_history"] = history[-100:]
    progress["active_batch"] = None
    logger.info(f"Batch complete: {active.get('size')} anime")
    return True


def load_shard(data_dir, anime_id):
    path = shard_path(data_dir, anime_id)
    if not path.exists():
        return None
    return read_json(path)


def reconcile_progress(progress, catalog, data_dir, logger):
    states = progress.setdefault("anime_state", {})
    changes = 0
    for anime in catalog.get("anime") or []:
        anime_id = anime.get("id")
        if anime_id is None:
            continue
        key = str(anime_id)
        state = states.get(key)
        path = shard_path(data_dir, anime_id)
        if not path.exists():
            if state and (state.get("completed") or int(state.get("next_page", 1)) > 1):
                states[key] = {
                    "next_page": 1,
                    "completed": False,
                    "truncated": False,
                    "characters": 0,
                    "appearances": 0,
                    "pages_fetched": [],
                    "updated_at": utc_now(),
                }
                changes += 1
                logger.warning(f"Missing shard for anime {anime_id}; resetting cursor to page 1")
            continue
        if state and state.get("completed"):
            continue
        shard = read_json(path)
        pages = sorted({int(value) for value in shard.get("pages_fetched") or []})
        expected = 1
        for page in pages:
            if page == expected:
                expected += 1
            elif page > expected:
                break
        complete = bool(shard.get("complete")) and expected > (max(pages) if pages else 0)
        states[key] = {
            "next_page": expected,
            "completed": complete,
            "truncated": bool(shard.get("truncated")),
            "characters": len(shard.get("characters") or {}),
            "appearances": len(shard.get("appearances") or []),
            "pages_fetched": pages,
            "updated_at": utc_now(),
        }
        changes += 1
    if changes:
        logger.info(f"Reconciled {changes} anime states from shards")


def build_character(node):
    return {
        "id": node.get("id"),
        "name": node.get("name") or {},
        "image": node.get("image") or {},
        "favourites": node.get("favourites"),
        "description": node.get("description"),
        "siteUrl": node.get("siteUrl"),
    }


def merge_character(existing, incoming):
    if not existing:
        return incoming
    for key in ("name", "image"):
        if isinstance(incoming.get(key), dict):
            merged = dict(existing.get(key) or {})
            for field, value in incoming[key].items():
                if value is not None:
                    merged[field] = value
            existing[key] = merged
    for key in ("favourites", "description", "siteUrl"):
        if incoming.get(key) is not None:
            existing[key] = incoming[key]
    if incoming.get("id") is not None:
        existing["id"] = incoming["id"]
    return existing


def save_page_result(data_dir, anime, result, logger):
    path = shard_path(data_dir, anime["id"])
    shard = read_json(path)
    if shard is None:
        shard = {
            "schema_version": SCHEMA_VERSION,
            "source": "AniList GraphQL",
            "anime": anime,
            "characters": {},
            "appearances": [],
            "pages_fetched": [],
            "complete": False,
            "truncated": False,
            "updated_at": utc_now(),
        }
    characters = shard.setdefault("characters", {})
    appearance_map = {
        int(item.get("character_id")): item
        for item in shard.get("appearances") or []
        if item.get("character_id") is not None
    }
    for edge in result.edges:
        node = edge.get("node") or {}
        character_id = node.get("id")
        if character_id is None:
            logger.warning(f"Character without ID in anime {anime.get('id')}")
            continue
        key = str(character_id)
        characters[key] = merge_character(characters.get(key), build_character(node))
        role = edge.get("role")
        current = appearance_map.get(character_id)
        if current is None or ROLE_PRIORITY.get(role, 0) > ROLE_PRIORITY.get(current.get("role"), 0):
            appearance_map[character_id] = {
                "anime_id": anime["id"],
                "character_id": character_id,
                "role": role,
            }
    shard["characters"] = characters
    shard["appearances"] = [appearance_map[key] for key in sorted(appearance_map)]
    pages = {int(value) for value in shard.get("pages_fetched") or []}
    pages.add(int(result.item["page"]))
    shard["pages_fetched"] = sorted(pages)
    if result.truncated or not result.edges:
        shard["complete"] = True
    if result.truncated:
        shard["truncated"] = True
        logger.warning(f"Anime {anime.get('id')} hit the character page cap; marked truncated")
    shard["updated_at"] = utc_now()
    atomic_write_json(path, shard)
    return shard


def batch_query(items):
    definitions = []
    fields = []
    variables = {}
    for index, item in enumerate(items):
        definitions.append(f"$id{index}: Int, $page{index}: Int")
        fields.append(
            f"a{index}: Media(id: $id{index}) {{ "
            f"id characters(page: $page{index}, perPage: {CHARACTERS_PER_PAGE}) {{ "
            f"pageInfo {{ hasNextPage }} "
            f"edges {{ role node {{ {CHARACTER_NODE} }} }} "
            f"}} }}"
        )
        variables[f"id{index}"] = item["anime_id"]
        variables[f"page{index}"] = item["page"]
    query = "query (" + ", ".join(definitions) + ") { " + " ".join(fields) + " }"
    return query, variables


def result_from_media(item, media):
    characters = media.get("characters")
    if characters is None:
        raise FatalAniListError(f"Anime {item['anime_id']} returned no character connection")
    page_info = characters.get("pageInfo") or {}
    edges = characters.get("edges") or []
    if not edges and page_info.get("hasNextPage"):
        raise TransientAniListError(
            f"Anime {item['anime_id']} page {item['page']} returned no edges but hasNextPage is true"
        )
    return PageResult(
        item=item,
        edges=edges,
        has_next=bool(page_info.get("hasNextPage")),
        truncated=False,
    )


def fetch_single(client, item, logger):
    query, variables = batch_query([item])
    try:
        body = client.query(query, variables)
    except PageDepthError:
        logger.warning(f"Page depth cap reached for anime {item['anime_id']} page {item['page']}")
        return PageResult(item=item, edges=[], has_next=False, truncated=True)
    data = body.get("data") or {}
    media = data.get("a0")
    if media is None:
        raise FatalAniListError(f"Anime {item['anime_id']} was not returned by AniList")
    return result_from_media(item, media)


def fetch_batch(client, items, logger):
    if not items:
        return []
    if len(items) == 1:
        return [fetch_single(client, items[0], logger)]
    query, variables = batch_query(items)
    try:
        body = client.query(query, variables)
    except PageDepthError:
        logger.warning("Batch hit a page depth error; retrying anime individually")
        return [fetch_single(client, item, logger) for item in items]
    except FatalAniListError as exc:
        logger.warning(f"Batch request failed ({exc}); retrying anime individually")
        return [fetch_single(client, item, logger) for item in items]
    data = body.get("data") or {}
    results = {}
    failed = []
    for index, item in enumerate(items):
        media = data.get(f"a{index}")
        if media is None:
            failed.append(index)
            continue
        try:
            results[index] = result_from_media(item, media)
        except FatalAniListError:
            failed.append(index)
    for index in failed:
        results[index] = fetch_single(client, items[index], logger)
    return [results[index] for index in range(len(items))]


def process_entries(client, data_dir, entries, progress, batch_size, max_anime, logger):
    batch_size = clamp(batch_size, 1, MAX_BATCH_SIZE)
    states = progress.setdefault("anime_state", {})
    pending = [anime for anime in entries if not (states.get(str(anime.get("id"))) or {}).get("completed")]
    if not pending:
        logger.info("No pending anime in the active batch")
        return 0, 0
    finished = 0
    pages_fetched = 0
    while pending:
        active = [anime for anime in pending if not (states.get(str(anime.get("id"))) or {}).get("completed")]
        if not active:
            break
        batch = active[:batch_size]
        items = []
        for anime in batch:
            state = states.get(str(anime.get("id"))) or {}
            items.append({"anime_id": anime.get("id"), "page": int(state.get("next_page", 1))})
        results = fetch_batch(client, items, logger)
        for anime, result in zip(batch, results):
            anime_id = anime.get("id")
            key = str(anime_id)
            page = result.item["page"]
            shard = save_page_result(data_dir, anime, result, logger)
            complete = bool(shard.get("complete"))
            states[key] = {
                "next_page": page + 1,
                "completed": complete,
                "truncated": bool(shard.get("truncated")),
                "characters": len(shard.get("characters") or {}),
                "appearances": len(shard.get("appearances") or []),
                "pages_fetched": shard.get("pages_fetched") or [],
                "updated_at": utc_now(),
            }
            save_progress(data_dir, progress)
            pages_fetched += 1
            if complete:
                finished += 1
                logger.info(
                    f"Completed anime {anime_id} ({anime.get('title', {}).get('romaji', '')}) "
                    f"with {len(shard.get('characters') or {})} characters"
                )
            else:
                logger.info(
                    f"Anime {anime_id} page {page}: {len(result.edges)} characters, "
                    f"{len(shard.get('characters') or {})} total"
                )
        pending = [anime for anime in pending if not (states.get(str(anime.get("id"))) or {}).get("completed")]
        if max_anime is not None and finished >= max_anime:
            break
        if pages_fetched and pages_fetched % 50 == 0:
            logger.info(f"Progress: {finished} anime completed, {pages_fetched} pages fetched this run")
    logger.info(f"Run finished: {finished} anime completed, {pages_fetched} pages fetched")
    return finished, pages_fetched


def run_pass(client, data_dir, cli_target, batch_size, max_anime, refresh_catalog, logger):
    progress_exists = progress_path(data_dir).exists()
    progress = load_progress(data_dir) or default_progress(DEFAULT_TARGET)
    if cli_target is not None:
        cli_target = clamp(cli_target, 1, MAX_TARGET)
        if progress.get("active_batch"):
            logger.warning(f"Target set to {cli_target}; it applies after the current batch")
        progress["target"] = cli_target
    target = clamp(int(progress.get("target", DEFAULT_TARGET)), 1, MAX_TARGET)
    progress["target"] = target
    catalog = load_catalog(data_dir) or {}
    active = progress.get("active_batch")

    if active:
        logger.info(f"Resuming batch: {active.get('size')} anime (target {active.get('target')})")
        if not catalog:
            raise FatalAniListError("An active batch exists but catalog.json is missing")
        _, missing = batch_pending_entries(active, catalog, progress)
        if missing:
            required = max(int(catalog.get("target", 0)), len(catalog.get("anime") or []) + len(missing))
            catalog = ensure_catalog(client, data_dir, clamp(required, 1, MAX_TARGET), refresh_catalog, logger)
            _, missing = batch_pending_entries(active, catalog, progress)
            if missing:
                raise FatalAniListError(f"Active batch anime missing from catalog: {missing[:10]}")
        progress["catalog_target"] = int(catalog.get("target", 0))
        reconcile_progress(progress, catalog, data_dir, logger)
        save_progress(data_dir, progress)
        entries, _ = batch_pending_entries(active, catalog, progress)
        try:
            process_entries(client, data_dir, entries, progress, batch_size, max_anime, logger)
            progress["last_error"] = None
        except KeyboardInterrupt:
            progress["last_error"] = "Interrupted by user"
            save_progress(data_dir, progress)
            raise
        except Exception as exc:
            progress["last_error"] = str(exc)
            save_progress(data_dir, progress)
            raise
        save_progress(data_dir, progress)
        if finish_batch(progress, logger):
            save_progress(data_dir, progress)
        else:
            completed, pending_count = batch_counts(active, progress)
            logger.info(
                f"Batch incomplete: {completed}/{active.get('size')} anime complete; "
                f"{pending_count} pending"
            )
        build_dataset(data_dir, logger)
        return target

    desired = desired_catalog_size(catalog, progress, target)
    if refresh_catalog or not catalog or int(catalog.get("target", 0)) < desired:
        catalog = ensure_catalog(client, data_dir, desired, refresh_catalog, logger)
    else:
        logger.info(f"Using existing catalog: {len(catalog.get('anime') or [])} anime")
    progress["catalog_target"] = int(catalog.get("target", desired))
    reconcile_progress(progress, catalog, data_dir, logger)
    save_progress(data_dir, progress)
    active = start_batch(catalog, progress, target)
    if not active:
        logger.warning(
            f"No uncollected anime available; catalog has {len(catalog.get('anime') or [])} "
            f"anime (limit {MAX_TARGET})"
        )
        build_dataset(data_dir, logger)
        return target
    progress["active_batch"] = active
    save_progress(data_dir, progress)
    logger.info(
        f"Starting batch: {active.get('size')} anime (target {target}, "
        f"ranks {active.get('start_rank')}-{active.get('end_rank')})"
    )
    entries, _ = batch_pending_entries(active, catalog, progress)
    try:
        process_entries(client, data_dir, entries, progress, batch_size, max_anime, logger)
        progress["last_error"] = None
    except KeyboardInterrupt:
        progress["last_error"] = "Interrupted by user"
        save_progress(data_dir, progress)
        raise
    except Exception as exc:
        progress["last_error"] = str(exc)
        save_progress(data_dir, progress)
        raise
    save_progress(data_dir, progress)
    if finish_batch(progress, logger):
        save_progress(data_dir, progress)
    else:
        completed, pending_count = batch_counts(active, progress)
        logger.info(
            f"Batch incomplete: {completed}/{active.get('size')} anime complete; {pending_count} pending"
        )
    if not progress_exists:
        logger.info("Initialized collection state")
    build_dataset(data_dir, logger)
    return target


def merge_character_maps(target, source):
    for key, value in source.items():
        if key not in target:
            target[key] = value
            continue
        existing = target[key]
        for field, field_value in value.items():
            if field in ("name", "image") and isinstance(field_value, dict):
                merged = dict(existing.get(field) or {})
                for subfield, subvalue in field_value.items():
                    if subvalue is not None:
                        merged[subfield] = subvalue
                existing[field] = merged
            elif field_value is not None:
                existing[field] = field_value


def build_dataset(data_dir, logger):
    progress = load_progress(data_dir) or {}
    catalog = load_catalog(data_dir) or {}
    shard_files = sorted(shards_dir(data_dir).glob("anime_*.json"))
    if not shard_files:
        logger.warning("No shards to merge")
        return None
    anime_map = {}
    character_map = {}
    appearance_map = {}
    for path in shard_files:
        try:
            shard = read_json(path)
        except Exception as exc:
            raise FatalAniListError(f"Could not read shard {path.name}: {exc}")
        anime = shard.get("anime") or {}
        anime_id = anime.get("id")
        if anime_id is not None:
            anime_map[str(anime_id)] = anime
        merge_character_maps(character_map, shard.get("characters") or {})
        for appearance in shard.get("appearances") or []:
            character_id = appearance.get("character_id")
            if anime_id is None or character_id is None:
                continue
            key = (int(anime_id), int(character_id))
            role = appearance.get("role")
            current = appearance_map.get(key)
            if current is None or ROLE_PRIORITY.get(role, 0) > ROLE_PRIORITY.get(current.get("role"), 0):
                appearance_map[key] = {
                    "anime_id": int(anime_id),
                    "character_id": int(character_id),
                    "role": role,
                }
    appearances = [appearance_map[key] for key in sorted(appearance_map)]
    roles = Counter(item.get("role") for item in appearances)
    stats = {
        "anime": len(anime_map),
        "characters": len(character_map),
        "appearances": len(appearances),
        "characters_with_image": sum(
            1 for item in character_map.values() if (item.get("image") or {}).get("large")
        ),
        "characters_with_favourites": sum(
            1 for item in character_map.values() if item.get("favourites") is not None
        ),
        "roles": {key: value for key, value in roles.items()},
    }
    dataset = {
        "schema_version": SCHEMA_VERSION,
        "source": "AniList GraphQL",
        "generated_at": utc_now(),
        "target": progress.get("target", catalog.get("target")),
        "anime": anime_map,
        "characters": character_map,
        "appearances": appearances,
        "stats": stats,
    }
    path = dataset_path(data_dir)
    atomic_write_json(path, dataset, compact=True)
    size_mb = path.stat().st_size / (1024 * 1024)
    logger.info(
        f"Merged dataset saved: {path} ({size_mb:.2f} MB, "
        f"{stats['anime']} anime, {stats['characters']} characters, {stats['appearances']} appearances)"
    )
    return dataset


def show_status(data_dir, logger):
    progress = load_progress(data_dir)
    catalog = load_catalog(data_dir)
    dataset = read_json(dataset_path(data_dir), {})
    if not progress and not catalog:
        logger.info(f"No collection data in {data_dir}")
        return
    target = clamp(int((progress or {}).get("target", DEFAULT_TARGET) or DEFAULT_TARGET), 1, MAX_TARGET)
    active = (progress or {}).get("active_batch")
    anime = (catalog or {}).get("anime") or []
    states = (progress or {}).get("anime_state") or {}
    completed = sum(1 for item in anime if (states.get(str(item.get("id"))) or {}).get("completed"))
    pending = len(anime) - completed
    characters = sum(int((states.get(str(item.get("id"))) or {}).get("characters", 0)) for item in anime)
    appearances = sum(int((states.get(str(item.get("id"))) or {}).get("appearances", 0)) for item in anime)
    logger.info(f"Data directory: {data_dir}")
    logger.info(f"Batch target: {target} new anime per run; catalog: {len(anime)} anime")
    if active:
        active_completed, active_pending = batch_counts(active, progress or {})
        logger.info(
            f"Active batch: {active_completed}/{active.get('size')} complete; "
            f"{active_pending} pending; ranks {active.get('start_rank')}-{active.get('end_rank')}"
        )
        next_entries, _ = batch_pending_entries(active, catalog or {}, progress or {})
    else:
        logger.info("Active batch: none; the next run will add a new batch")
        next_entries = [
            item for item in anime if not (states.get(str(item.get("id"))) or {}).get("completed")
        ]
    logger.info(f"Completed anime: {completed}; pending in catalog: {pending}")
    logger.info(f"Characters saved: {characters}; appearances: {appearances}")
    history = (progress or {}).get("batch_history") or []
    if history:
        logger.info(f"Completed batches: {len(history)}")
    if dataset:
        stats = dataset.get("stats") or {}
        logger.info(
            f"dataset.json: {stats.get('anime')} anime, {stats.get('characters')} characters, "
            f"{stats.get('appearances')} appearances"
        )
    next_anime = next_entries[0] if next_entries else None
    if next_anime:
        item = next_anime
        state = states.get(str(item.get("id"))) or {}
        logger.info(
            f"Next anime: {item.get('id')} {item.get('title', {}).get('romaji', '')} "
            f"at page {state.get('next_page', 1)}"
        )
    last_error = (progress or {}).get("last_error")
    if last_error:
        logger.warning(f"Last error: {last_error}")


def validate_data(data_dir, logger):
    errors = []
    catalog = load_catalog(data_dir)
    progress = load_progress(data_dir)
    if catalog is None:
        errors.append("catalog.json is missing")
    else:
        anime = catalog.get("anime") or []
        if catalog.get("count") != len(anime):
            errors.append("catalog count does not match anime list")
        ids = [item.get("id") for item in anime]
        if len(ids) != len(set(ids)):
            errors.append("catalog contains duplicate anime IDs")
    if progress is None:
        errors.append("progress.json is missing")
    shard_files = sorted(shards_dir(data_dir).glob("anime_*.json"))
    total_characters = 0
    total_appearances = 0
    for path in shard_files:
        try:
            shard = read_json(path)
        except Exception as exc:
            errors.append(f"{path.name}: invalid JSON: {exc}")
            continue
        anime = shard.get("anime") if isinstance(shard.get("anime"), dict) else {}
        anime_id = anime.get("id")
        characters = shard.get("characters")
        if not isinstance(characters, dict):
            errors.append(f"{path.name}: characters is not an object")
            characters = {}
        appearances = shard.get("appearances")
        if not isinstance(appearances, list):
            errors.append(f"{path.name}: appearances is not a list")
            appearances = []
        pages = shard.get("pages_fetched")
        if not isinstance(pages, list):
            errors.append(f"{path.name}: pages_fetched is not a list")
            pages = []
        total_characters += len(characters)
        total_appearances += len(appearances)
        if anime_id is None:
            errors.append(f"{path.name}: missing anime ID")
        for key, character in characters.items():
            if not character.get("name", {}).get("full"):
                errors.append(f"{path.name}: character {key} has no full name")
            if str(character.get("id")) != str(key):
                errors.append(f"{path.name}: character key {key} does not match ID")
        seen_appearances = set()
        for appearance in appearances:
            character_id = appearance.get("character_id")
            if str(character_id) not in characters:
                errors.append(f"{path.name}: appearance references missing character {character_id}")
            key = (anime_id, character_id)
            if key in seen_appearances:
                errors.append(f"{path.name}: duplicate appearance for character {character_id}")
            seen_appearances.add(key)
        expected = 1
        for page in sorted({int(value) for value in pages}):
            if page != expected:
                errors.append(f"{path.name}: page sequence has a gap at {expected}")
                break
            expected += 1
    if progress:
        states = progress.get("anime_state") or {}
        if catalog:
            for item in catalog.get("anime") or []:
                state = states.get(str(item.get("id"))) or {}
                if state.get("completed") and not shard_path(data_dir, item.get("id")).exists():
                    errors.append(f"Anime {item.get('id')} is marked complete but its shard is missing")
    logger.info(f"Shards: {len(shard_files)}; characters: {total_characters}; appearances: {total_appearances}")
    if errors:
        for error in errors[:50]:
            logger.error(error)
        if len(errors) > 50:
            logger.error(f"... and {len(errors) - 50} more errors")
        return False
    logger.info("Validation passed")
    return True


def show_failures(data_dir, logger):
    progress = load_progress(data_dir) or {}
    catalog = load_catalog(data_dir) or {}
    states = progress.get("anime_state") or {}
    anime_by_id = {str(item.get("id")): item for item in catalog.get("anime") or []}
    failures = []
    for anime_id, state in states.items():
        if not state.get("completed"):
            item = anime_by_id.get(str(anime_id), {})
            failures.append((anime_id, item, state))
    if not failures:
        logger.info("No pending or failed anime")
        return
    for anime_id, item, state in failures[:50]:
        logger.info(
            f"Pending anime {anime_id} {item.get('title', {}).get('romaji', '')} "
            f"at page {state.get('next_page', 1)}"
        )
    if len(failures) > 50:
        logger.info(f"... and {len(failures) - 50} more")
    last_error = progress.get("last_error")
    if last_error:
        logger.warning(f"Last error: {last_error}")


def reset_data(data_dir, logger):
    for path in (progress_path(data_dir), catalog_path(data_dir), dataset_path(data_dir)):
        if path.exists():
            path.unlink()
    if shards_dir(data_dir).exists():
        shutil.rmtree(shards_dir(data_dir))
    logger.info(f"Collection data reset in {data_dir}")


def menu(data_dir, client, args, logger):
    while True:
        print("")
        print("Anime Character Collector")
        print("1. Continue / fetch next batch")
        print("2. Show status")
        print("3. Set target batch size")
        print("4. Refresh catalog")
        print("5. Validate data")
        print("6. Build merged dataset.json")
        print("7. Show pending / failures")
        print("8. Reset collected data")
        print(f"9. Set API batch size (current {args.batch_size})")
        print("0. Exit")
        try:
            choice = input("Choose an option: ").strip()
        except EOFError:
            return
        if choice == "0":
            return
        if choice == "1":
            try:
                run_pass(
                    client,
                    data_dir,
                    None,
                    args.batch_size,
                    None,
                    False,
                    logger,
                )
            except KeyboardInterrupt:
                logger.warning("Interrupted; progress is saved")
            except AniListError as exc:
                logger.error(f"Stopped: {exc}")
            except Exception as exc:
                logger.error(f"Stopped: {exc}")
        elif choice == "2":
            show_status(data_dir, logger)
        elif choice == "3":
            try:
                value = int(input(f"New batch target (1-{MAX_TARGET}): ").strip())
            except ValueError:
                logger.warning("Target must be an integer")
                continue
            value = clamp(value, 1, MAX_TARGET)
            progress = load_progress(data_dir) or default_progress(value)
            active = progress.get("active_batch")
            progress["target"] = value
            save_progress(data_dir, progress)
            if active:
                logger.info(f"Target set to {value}; it applies after the current {active.get('size')}-anime batch")
            else:
                logger.info(f"Target set to {value}; the next run will add up to {value} new anime")
        elif choice == "4":
            try:
                progress = load_progress(data_dir) or default_progress(DEFAULT_TARGET)
                old_catalog = load_catalog(data_dir) or {}
                size = max(
                    int(old_catalog.get("target", 0) or 0),
                    len(old_catalog.get("anime") or []),
                    int(progress.get("target", DEFAULT_TARGET)),
                )
                catalog = ensure_catalog(client, data_dir, clamp(size, 1, MAX_TARGET), True, logger)
                progress["catalog_target"] = catalog.get("target", size)
                reconcile_progress(progress, catalog, data_dir, logger)
                save_progress(data_dir, progress)
            except AniListError as exc:
                logger.error(f"Catalog refresh failed: {exc}")
        elif choice == "5":
            validate_data(data_dir, logger)
        elif choice == "6":
            try:
                build_dataset(data_dir, logger)
            except Exception as exc:
                logger.error(f"Build failed: {exc}")
        elif choice == "7":
            show_failures(data_dir, logger)
        elif choice == "8":
            answer = input("Type RESET to delete progress, catalog, shards, and dataset: ").strip()
            if answer == "RESET":
                reset_data(data_dir, logger)
            else:
                logger.info("Reset cancelled")
        elif choice == "9":
            try:
                value = int(input(f"API batch size (1-{MAX_BATCH_SIZE}): ").strip())
            except ValueError:
                logger.warning("API batch size must be an integer")
                continue
            args.batch_size = clamp(value, 1, MAX_BATCH_SIZE)
            logger.info(f"API batch size set to {args.batch_size}")
        else:
            logger.warning("Unknown option")


def parse_args():
    parser = argparse.ArgumentParser(description="Resumable AniList anime character collector")
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "data",
        help="Directory for catalog, progress, shards, and merged dataset",
    )
    parser.add_argument("--target", type=int, default=None, help="Number of new anime to add in each batch")
    parser.add_argument(
        "--batch-size",
        type=int,
        default=DEFAULT_BATCH_SIZE,
        help=f"Anime per batched API request (1-{MAX_BATCH_SIZE})",
    )
    parser.add_argument("--max-anime", type=int, default=None, help="Stop after completing this many anime in this run")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="HTTP read timeout in seconds")
    parser.add_argument("--retries", type=int, default=DEFAULT_RETRIES, help="Maximum retries per request")
    parser.add_argument("--refresh-catalog", action="store_true", help="Refetch the anime catalog before running")
    parser.add_argument("--run", action="store_true", help="Run one pass without the interactive menu")
    parser.add_argument("--status", action="store_true", help="Show collection status and exit")
    parser.add_argument("--validate", action="store_true", help="Validate collected data and exit")
    parser.add_argument("--build", action="store_true", help="Build merged dataset.json and exit")
    parser.add_argument("--verbose", action="store_true", help="Enable debug logging")
    return parser.parse_args()


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    args = parse_args()
    data_dir = args.data_dir.resolve()
    logger = Logger(data_dir, args.verbose)
    client = AniListClient(logger, args.timeout, args.retries)
    try:
        if args.status:
            show_status(data_dir, logger)
            return 0
        if args.validate:
            return 0 if validate_data(data_dir, logger) else 1
        if args.build:
            build_dataset(data_dir, logger)
            return 0
        if args.run:
            try:
                run_pass(
                    client,
                    data_dir,
                    args.target,
                    args.batch_size,
                    args.max_anime,
                    args.refresh_catalog,
                    logger,
                )
            except KeyboardInterrupt:
                logger.warning("Interrupted; progress is saved. Run again to resume.")
                return 130
            except AniListError as exc:
                logger.error(str(exc))
                return 1
            return 0
        show_status(data_dir, logger)
        menu(data_dir, client, args, logger)
        return 0
    finally:
        client.close()
        logger.close()


if __name__ == "__main__":
    raise SystemExit(main())
