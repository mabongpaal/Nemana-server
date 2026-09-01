import { normalizeSeriesTitle } from "../domain/series-resolver.js";

export const MAX_CANONICAL_QUERY_BYTES = 200;
export const MAX_SEARCH_RESULTS_WINDOW = 1000;
export const MAX_SEARCH_DISCOVERY_ROWS = 2000;

export async function searchCanonicalSeries(input, { repository, discoveryChunkSize = 100, maxDiscoveryRows = MAX_SEARCH_DISCOVERY_ROWS }) {
  assertQueryRepository(repository, ["findSeriesForSearch", "listSeriesRedirects", "getSeriesSearchSummariesByIds"]);
  const rawQuery = String(input?.query ?? "").trim();
  if (!rawQuery) throw queryError("QUERY_REQUIRED", 400);
  const normalizedQuery = normalizeSeriesTitle(rawQuery);
  if (!normalizedQuery) throw queryError("QUERY_REQUIRED", 400);
  if (new TextEncoder().encode(normalizedQuery).byteLength > MAX_CANONICAL_QUERY_BYTES) throw queryError("QUERY_TOO_LONG", 400);
  const page = positiveInteger(input?.page, 1);
  const limit = Math.min(positiveInteger(input?.limit, 20), 50);
  const targetCount = page * limit;
  if (targetCount > MAX_SEARCH_RESULTS_WINDOW) throw queryError("SEARCH_WINDOW_EXCEEDED", 400);
  const chunkSize = Math.min(Math.max(positiveInteger(discoveryChunkSize, 100), 1), 500);
  const discoveryBudget = Math.min(positiveInteger(maxDiscoveryRows, MAX_SEARCH_DISCOVERY_ROWS), MAX_SEARCH_DISCOVERY_ROWS);
  const redirects = await repository.listSeriesRedirects();
  const redirectGraph = new Map(redirects.map((redirect) => [redirect.oldId, redirect.newId]));
  const bestByFinalId = new Map();
  const summariesByFinalId = new Map();
  const summarizedFinalIds = new Set();
  let offset = 0;
  while (summariesByFinalId.size < targetCount) {
    const fetchLimit = Math.min(chunkSize, discoveryBudget - offset);
    if (fetchLimit <= 0) throw queryError("SEARCH_SCAN_LIMIT_EXCEEDED", 503);
    const discoveries = await repository.findSeriesForSearch(normalizedQuery, { limit: fetchLimit, offset });
    if (discoveries.length === 0) break;
    const newlyDiscoveredFinalIds = [];
    for (let index = 0; index < discoveries.length; index += 1) {
      const discovery = discoveries[index];
      const finalId = resolveSeriesRedirectGraph(discovery.series.id, redirectGraph);
      if (!finalId) continue;
      const ranked = { finalId, rank: discovery.matchRank, ordinal: offset + index };
      const previous = bestByFinalId.get(finalId);
      if (!previous || compareRanked(ranked, previous) < 0) bestByFinalId.set(finalId, ranked);
      if (!summarizedFinalIds.has(finalId)) {
        summarizedFinalIds.add(finalId);
        newlyDiscoveredFinalIds.push(finalId);
      }
    }
    if (newlyDiscoveredFinalIds.length > 0) {
      const summaries = await repository.getSeriesSearchSummariesByIds(newlyDiscoveredFinalIds);
      for (const summary of summaries) summariesByFinalId.set(summary.series.id, summary);
    }
    offset += discoveries.length;
    if (discoveries.length < fetchLimit) break;
    if (summariesByFinalId.size < targetCount && offset >= discoveryBudget) throw queryError("SEARCH_SCAN_LIMIT_EXCEEDED", 503);
  }

  const rankedItems = [...summariesByFinalId.values()].map((summary) => ({
    ...publicSeriesSummary(summary),
    rank: bestByFinalId.get(summary.series.id)?.rank ?? 99,
    ordinal: bestByFinalId.get(summary.series.id)?.ordinal ?? Number.MAX_SAFE_INTEGER,
  })).sort(compareSearchItems);
  const start = (page - 1) * limit;
  const items = rankedItems.slice(start, start + limit).map(({ rank, ordinal, ...item }) => item);
  return { query: rawQuery, page, limit, items };
}

export async function getCanonicalSeriesDetail(input, { repository }) {
  assertQueryRepository(repository, ["resolveRedirect", "getSeriesById", "listVerifiedVolumesBySeriesId", "listVerifiedNormalItemsByVolumeIds"]);
  const requestedId = String(input?.seriesId ?? "").trim();
  if (!/^ser_/u.test(requestedId)) throw queryError("SERIES_NOT_FOUND", 404);
  let resolution;
  try {
    resolution = await repository.resolveRedirect(requestedId, { entityType: "SERIES" });
  } catch {
    throw queryError("CANONICAL_REDIRECT_INVALID", 500);
  }
  const series = await repository.getSeriesById(resolution.id);
  if (!series) throw queryError("SERIES_NOT_FOUND", 404);
  const volumes = await repository.listVerifiedVolumesBySeriesId(series.id);
  const items = await repository.listVerifiedNormalItemsByVolumeIds(volumes.map((volume) => volume.id));
  const itemsByVolume = new Map();
  for (const item of items) {
    const group = itemsByVolume.get(item.volumeId) ?? [];
    group.push(publicItem(item));
    itemsByVolume.set(item.volumeId, group);
  }
  const publicVolumes = volumes.map((volume) => {
    const volumeItems = itemsByVolume.get(volume.id) ?? [];
    const primaryItem = volume.primaryItemId
      ? volumeItems.find((item) => item.itemId === volume.primaryItemId) ?? null
      : null;
    return {
      volumeId: volume.id,
      volumeKind: volume.volumeKind,
      volumeNumber: volume.volumeNumber,
      volumeLabel: volume.volumeLabel,
      sortOrder: volume.sortOrder,
      primaryItem,
      items: volumeItems,
    };
  });
  return {
    seriesId: series.id,
    ...(resolution.redirected ? { redirectedFrom: requestedId } : {}),
    title: series.title,
    author: series.authorDisplay,
    category: series.category,
    volumes: publicVolumes,
  };
}

export function canonicalQueryError(error) {
  return error?.name === "CanonicalQueryError" ? { code: error.code, status: error.status } : null;
}

function publicSeriesSummary(summary) {
  return {
    seriesId: summary.series.id,
    title: summary.series.title,
    author: summary.series.authorDisplay,
    category: summary.series.category,
    volumeCount: summary.volumeCount,
    representativeCoverUrl: summary.representativeCoverUrl,
  };
}

function publicItem(item) {
  return {
    itemId: item.id,
    isbn13: item.isbn13,
    rawTitle: item.rawTitle,
    publisher: item.publisher,
    publishedAt: item.publishedAt,
    coverUrl: item.coverUrl,
  };
}

function compareRanked(left, right) { return left.rank - right.rank || left.ordinal - right.ordinal || left.finalId.localeCompare(right.finalId); }
function compareSearchItems(left, right) {
  return left.rank - right.rank
    || left.ordinal - right.ordinal
    || left.seriesId.localeCompare(right.seriesId);
}

function resolveSeriesRedirectGraph(startId, graph) {
  const visited = new Set();
  let current = startId;
  for (let hops = 0; hops < 100; hops += 1) {
    if (visited.has(current)) return null;
    visited.add(current);
    const next = graph.get(current);
    if (!next) return current;
    current = next;
  }
  return null;
}

function positiveInteger(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function assertQueryRepository(repository, methods) {
  if (!repository || methods.some((method) => typeof repository[method] !== "function")) throw new TypeError("Canonical query repository is required");
}

function queryError(code, status) {
  const error = new Error(code);
  error.name = "CanonicalQueryError";
  error.code = code;
  error.status = status;
  return error;
}
