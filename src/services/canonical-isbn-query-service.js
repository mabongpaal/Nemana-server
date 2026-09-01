import { canonicalizeIsbn } from "../domain/isbn.js";

export const MAX_CANONICAL_ISBN_BATCH = 100;

export async function resolveCanonicalIsbn(input, dependencies) {
  const canonical = canonicalizeIsbn(input?.isbn);
  if (!canonical) throw canonicalIsbnError("INVALID_ISBN", 400);
  const result = await resolveCanonicalIsbns({ isbns: [canonical] }, dependencies);
  const item = result.items[0];
  if (item.status === "NOT_FOUND") throw canonicalIsbnError("CANONICAL_ISBN_NOT_FOUND", 404);
  if (item.status === "CONFLICTED") throw canonicalIsbnError(item.reason || "CANONICAL_GRAPH_INVALID", 500);
  return item.detail;
}

export async function resolveCanonicalIsbns(input, { repository }) {
  assertRepository(repository);
  if (!Array.isArray(input?.isbns) || input.isbns.length === 0) throw canonicalIsbnError("ISBN_LIST_REQUIRED", 400);
  if (input.isbns.length > MAX_CANONICAL_ISBN_BATCH) throw canonicalIsbnError("BATCH_TOO_LARGE", 400);

  const normalized = input.isbns.map((isbn) => ({ original: isbn, isbn13: canonicalizeIsbn(isbn) }));
  const uniqueValid = [...new Set(normalized.map((value) => value.isbn13).filter(Boolean))];
  const [items, volumeRedirects, seriesRedirects] = await Promise.all([
    repository.listVerifiedNormalItemsByIsbns(uniqueValid),
    repository.listRedirectsByEntityType("VOLUME"),
    repository.listRedirectsByEntityType("SERIES"),
  ]);
  const itemByIsbn = new Map(items.map((item) => [item.isbn13, item]));
  const volumeGraph = new Map(volumeRedirects.map((redirect) => [redirect.oldId, redirect.newId]));
  const seriesGraph = new Map(seriesRedirects.map((redirect) => [redirect.oldId, redirect.newId]));
  const volumeResolution = new Map();
  for (const item of items) volumeResolution.set(item.volumeId, resolveGraph(item.volumeId, volumeGraph));
  const finalVolumeIds = [...new Set([...volumeResolution.values()].filter((value) => value.ok).map((value) => value.id))];
  const volumes = await repository.getVolumesByIds(finalVolumeIds);
  const volumeById = new Map(volumes.map((volume) => [volume.id, volume]));
  const seriesResolution = new Map();
  for (const volume of volumes) seriesResolution.set(volume.seriesId, resolveGraph(volume.seriesId, seriesGraph));
  const finalSeriesIds = [...new Set([...seriesResolution.values()].filter((value) => value.ok).map((value) => value.id))];
  const series = await repository.getSeriesByIds(finalSeriesIds);
  const seriesById = new Map(series.map((value) => [value.id, value]));

  return { items: normalized.map(({ original, isbn13 }) => {
    if (!isbn13) return { isbn: original, status: "INVALID_ISBN" };
    const item = itemByIsbn.get(isbn13);
    if (!item) return { isbn13, status: "NOT_FOUND" };
    const resolvedVolume = volumeResolution.get(item.volumeId);
    if (!resolvedVolume?.ok) return { isbn13, status: "CONFLICTED", reason: "CANONICAL_REDIRECT_INVALID" };
    const volume = volumeById.get(resolvedVolume.id);
    if (!volume || volume.verificationStatus !== "VERIFIED") return { isbn13, status: "CONFLICTED", reason: "CANONICAL_GRAPH_INVALID" };
    const resolvedSeries = seriesResolution.get(volume.seriesId);
    if (!resolvedSeries?.ok) return { isbn13, status: "CONFLICTED", reason: "CANONICAL_REDIRECT_INVALID" };
    const canonicalSeries = seriesById.get(resolvedSeries.id);
    if (!canonicalSeries) return { isbn13, status: "CONFLICTED", reason: "CANONICAL_GRAPH_INVALID" };
    return {
      isbn13, status: "RESOLVED", seriesId: canonicalSeries.id, volumeId: volume.id, itemId: item.id,
      detail: publicDetail(isbn13, item, volume, canonicalSeries, resolvedVolume, resolvedSeries),
    };
  }) };
}

export function canonicalIsbnQueryError(error) {
  return error?.name === "CanonicalIsbnQueryError" ? { code: error.code, status: error.status } : null;
}

function publicDetail(isbn13, item, volume, series, volumeResolution, seriesResolution) {
  return {
    isbn13,
    item: { itemId: item.id, rawTitle: item.rawTitle, publisher: item.publisher, publishedAt: item.publishedAt, coverUrl: item.coverUrl || null },
    volume: { volumeId: volume.id, volumeKind: volume.volumeKind, volumeNumber: volume.volumeNumber, volumeLabel: volume.volumeLabel, sortOrder: volume.sortOrder },
    series: { seriesId: series.id, title: series.title, author: series.authorDisplay, category: series.category },
    ...(volumeResolution.redirected ? { redirectedVolumeFrom: volumeResolution.from } : {}),
    ...(seriesResolution.redirected ? { redirectedSeriesFrom: seriesResolution.from } : {}),
  };
}

function resolveGraph(startId, graph) {
  const visited = new Set();
  let current = startId;
  for (let hops = 0; hops < 20; hops += 1) {
    if (visited.has(current)) return { ok: false };
    visited.add(current);
    const next = graph.get(current);
    if (!next) return { ok: true, id: current, from: startId, redirected: current !== startId };
    current = next;
  }
  return { ok: false };
}

function assertRepository(repository) {
  const methods = ["listVerifiedNormalItemsByIsbns", "getVolumesByIds", "getSeriesByIds", "listRedirectsByEntityType"];
  if (!repository || methods.some((method) => typeof repository[method] !== "function")) throw new TypeError("Canonical ISBN query repository is required");
}

function canonicalIsbnError(code, status) {
  const error = new Error(code);
  error.name = "CanonicalIsbnQueryError";
  error.code = code;
  error.status = status;
  return error;
}
