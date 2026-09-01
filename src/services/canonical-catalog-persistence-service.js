import { createItemId, createSeriesId, createVerificationEventId, createVolumeId } from "../domain/catalog-ids.js";
import { canonicalizeIsbn } from "../domain/isbn.js";
import { parseTitle } from "../domain/title-parser.js";
import { deriveCategoryFamily, normalizeContributorTokens, normalizeSeriesTitle, resolveSeries, SeriesResolutionStatus } from "../domain/series-resolver.js";
import { volumeKey } from "../domain/volume-resolver.js";

export const CatalogPersistenceStatus = Object.freeze({
  PERSISTED: "PERSISTED",
  ALREADY_PRESENT: "ALREADY_PRESENT",
  CONFLICTED: "CONFLICTED",
  SKIPPED: "SKIPPED",
});

/** Persists one S5 VERIFIED result without reinterpreting its bibliographic decision. */
export async function persistVerifiedCatalogResult(input = {}, dependencies = {}) {
  const verification = input.verification;
  const repository = dependencies.repository;
  if (!verification || verification.status !== "VERIFIED") return result(CatalogPersistenceStatus.SKIPPED, { conflicts: [code("VERIFICATION_NOT_PERSISTABLE")] });
  if (!repository || typeof repository.getItemByIsbn !== "function" || typeof repository.commitVerifiedCatalogWritePlan !== "function") {
    return result(CatalogPersistenceStatus.CONFLICTED, { conflicts: [code("PERSISTENCE_REPOSITORY_MISSING")] });
  }

  const isbn13 = canonicalizeIsbn(verification.isbn13 ?? verification.item?.isbn13);
  const rawTitle = verification.rawTitle ?? verification.item?.rawTitle;
  const expectedSeries = input.expectedSeries ?? {};
  const verifiedVolume = verification.volumeResolution;
  const incomingVolumeKey = volumeKey(verifiedVolume);
  const assertedVolumeKey = input.expectedVolume ? volumeKey(input.expectedVolume) : incomingVolumeKey;
  if (input.expectedVolume && assertedVolumeKey !== incomingVolumeKey) {
    return result(CatalogPersistenceStatus.CONFLICTED, { conflicts: [code("VERIFICATION_CONTEXT_MISMATCH", { verifiedVolumeKey: incomingVolumeKey, expectedVolumeKey: assertedVolumeKey })] });
  }
  if (!isbn13 || !rawTitle || !incomingVolumeKey || verification.volumeResolution?.status !== "CONFIRMED") {
    return result(CatalogPersistenceStatus.CONFLICTED, { conflicts: [code("MALFORMED_VERIFIED_RESULT")] });
  }
  if (verification.item?.editionClass && verification.item.editionClass !== "NORMAL") {
    return result(CatalogPersistenceStatus.CONFLICTED, { conflicts: [code("NON_NORMAL_VERIFIED_RESULT")] });
  }

  const existingItem = await repository.getItemByIsbn(isbn13);
  const now = input.now ?? new Date().toISOString();
  const ids = { createSeriesId, createVolumeId, createItemId, createVerificationEventId, ...(dependencies.idGenerator ?? {}) };

  let seriesTarget;
  try {
    seriesTarget = await determineSeriesTarget({ verification, expectedSeries, repository, ids, now });
  } catch (error) {
    return result(CatalogPersistenceStatus.CONFLICTED, { conflicts: [code("REDIRECT_RESOLUTION_FAILED", { message: errorMessage(error) })] });
  }
  if (seriesTarget.conflict) return result(CatalogPersistenceStatus.CONFLICTED, { conflicts: [code(seriesTarget.conflict, seriesTarget.details)] });

  let volumeTarget;
  try {
    volumeTarget = await determineVolumeTarget(seriesTarget.seriesId, verifiedVolume, repository, ids, now);
  } catch (error) {
    return result(CatalogPersistenceStatus.CONFLICTED, { seriesId: seriesTarget.seriesId, conflicts: [code("REDIRECT_RESOLUTION_FAILED", { message: errorMessage(error) })] });
  }
  if (volumeTarget.conflict) return result(CatalogPersistenceStatus.CONFLICTED, { seriesId: seriesTarget.seriesId, conflicts: [code(volumeTarget.conflict)] });

  if (existingItem) {
    const same = await existingItemMatchesTarget(existingItem, seriesTarget.seriesId, volumeTarget.volumeId, repository).catch(() => false);
    return same
      ? result(CatalogPersistenceStatus.ALREADY_PRESENT, { seriesId: seriesTarget.seriesId, volumeId: volumeTarget.volumeId, itemId: existingItem.id })
      : result(CatalogPersistenceStatus.CONFLICTED, { seriesId: seriesTarget.seriesId, volumeId: volumeTarget.volumeId, itemId: existingItem.id, conflicts: [code("ISBN_CANONICAL_MAPPING_CONFLICT")] });
  }

  const itemId = ids.createItemId();
  const createPrimary = volumeTarget.primaryItemId == null;
  const plan = {
    series: seriesTarget.series,
    volume: volumeTarget.volume,
    item: {
      id: itemId, volumeId: volumeTarget.volumeId, isbn13, rawTitle,
      publisher: verification.publisher ?? verification.item?.publisher ?? "",
      publishedAt: verification.publishedAt ?? verification.item?.publishedAt ?? "",
      coverUrl: verification.coverUrl ?? verification.item?.coverUrl ?? "",
      editionClass: "NORMAL", verificationStatus: "VERIFIED", verifiedAt: now, createdAt: now, updatedAt: now,
    },
    primaryItem: createPrimary ? { volumeId: volumeTarget.volumeId, itemId, updatedAt: now } : null,
    verificationEvent: {
      id: ids.createVerificationEventId(), entityType: "ITEM", entityId: itemId,
      status: "VERIFIED", reason: "S5_VERIFIED", evidence: verification.evidence ?? [], createdAt: now,
    },
  };

  try {
    await repository.commitVerifiedCatalogWritePlan(plan);
  } catch (error) {
    const retryCount = Number(input._retryCount ?? 0);
    if (isCanonicalUniquenessConflict(error) && retryCount < 1) {
      return persistVerifiedCatalogResult({ ...input, expectedVolume: verifiedVolume, _retryCount: retryCount + 1 }, dependencies);
    }
    if (isCanonicalUniquenessConflict(error)) return result(CatalogPersistenceStatus.CONFLICTED, { conflicts: [code("CONCURRENT_CANONICAL_STATE_CHANGED")] });
    return result(CatalogPersistenceStatus.CONFLICTED, { seriesId: seriesTarget.seriesId, volumeId: volumeTarget.volumeId, itemId, conflicts: [code("ATOMIC_WRITE_FAILED", { message: errorMessage(error) })] });
  }

  const persistedVolume = await repository.getVolumeById(volumeTarget.volumeId).catch(() => null);
  return result(CatalogPersistenceStatus.PERSISTED, {
    seriesId: seriesTarget.seriesId, volumeId: volumeTarget.volumeId, itemId,
    createdSeries: Boolean(seriesTarget.series), createdVolume: Boolean(volumeTarget.volume), createdItem: true,
    primaryItemChanged: createPrimary && persistedVolume?.primaryItemId === itemId, evidence: [code("VERIFIED_CATALOG_WRITE_COMMITTED")],
  });
}

async function determineSeriesTarget({ verification, expectedSeries, repository, ids, now }) {
  const verifiedStatus = verification.seriesResolution?.status;
  if (verifiedStatus === SeriesResolutionStatus.MATCH) {
    const requestedId = verification.seriesResolution?.seriesId;
    if (!requestedId) return { conflict: "SERIES_TARGET_MISSING" };
    const redirected = await repository.resolveRedirect(requestedId, { entityType: "SERIES" });
    if (expectedSeries.seriesId) {
      const expectedRedirect = await repository.resolveRedirect(expectedSeries.seriesId, { entityType: "SERIES" });
      if (expectedRedirect.id !== redirected.id) return { conflict: "VERIFICATION_CONTEXT_MISMATCH", details: { verifiedSeriesId: redirected.id, expectedSeriesId: expectedRedirect.id } };
    }
    if (expectedSeries.status && expectedSeries.status !== SeriesResolutionStatus.MATCH) return { conflict: "VERIFICATION_CONTEXT_MISMATCH" };
    const series = await repository.getSeriesById(redirected.id);
    return series ? { seriesId: series.id, series: null } : { conflict: "SERIES_TARGET_MISSING" };
  }
  if (verifiedStatus !== SeriesResolutionStatus.NEW_SERIES) return { conflict: "SERIES_STATE_CHANGED_TO_UNRESOLVED" };
  if (expectedSeries.status && expectedSeries.status !== SeriesResolutionStatus.NEW_SERIES) return { conflict: "VERIFICATION_CONTEXT_MISMATCH" };

  const canonicalTitle = expectedSeries.canonicalTitle ?? expectedSeries.title ?? verification.seriesResolution?.resolutionContext?.normalizedTitle;
  if (!canonicalTitle) return { conflict: "MALFORMED_VERIFIED_RESULT" };
  const normalizedTitle = normalizeSeriesTitle(canonicalTitle);
  const verifiedNormalizedTitle = verification.seriesResolution?.resolutionContext?.normalizedTitle;
  if (verifiedNormalizedTitle && normalizeSeriesTitle(verifiedNormalizedTitle) !== normalizedTitle) return { conflict: "VERIFICATION_CONTEXT_MISMATCH" };
  const byTitle = await repository.findSeriesCandidatesByNormalizedTitle(normalizedTitle);
  const byAlias = await repository.findSeriesCandidatesByIdentityAlias(normalizedTitle);
  const candidates = deduplicateById([...byTitle, ...byAlias]);
  for (const candidate of candidates) {
    candidate.aliases = await repository.listSeriesAliases(candidate.id);
    candidate.knownVolumes = await repository.listVolumesBySeriesId(candidate.id);
    candidate.knownVolumeNumbers = candidate.knownVolumes.map((volume) => volume.volumeNumber).filter((number) => number !== null && number !== undefined);
  }
  const parsed = parseTitle(verification.rawTitle ?? verification.item?.rawTitle ?? "");
  const currentResolution = resolveSeries({
    baseTitle: canonicalTitle,
    contributors: verification.author ?? verification.item?.author ?? "",
    category: verification.category ?? verification.item?.category ?? "",
    volumeCandidate: parsed.volumeCandidate,
    candidates,
  });
  if (currentResolution.status === SeriesResolutionStatus.MATCH) {
    const redirected = await repository.resolveRedirect(currentResolution.seriesId, { entityType: "SERIES" });
    return await repository.getSeriesById(redirected.id) ? { seriesId: redirected.id, series: null } : { conflict: "SERIES_TARGET_MISSING" };
  }
  if (currentResolution.status !== SeriesResolutionStatus.NEW_SERIES) return { conflict: "SERIES_STATE_CHANGED_TO_UNRESOLVED" };
  const seriesId = ids.createSeriesId();
  const authorDisplay = verification.author ?? verification.item?.author ?? "";
  const authorKey = normalizeContributorTokens(authorDisplay).join("|");
  const categoryFamily = deriveCategoryFamily(verification.category ?? verification.item?.category ?? "");
  if (!authorKey || categoryFamily === "UNKNOWN") return { conflict: "SERIES_CREATION_GUARD_INSUFFICIENT" };
  return {
    seriesId,
    series: {
      id: seriesId, identityKey: null, title: canonicalTitle, normalizedTitle,
      authorDisplay, authorKey, creationGuardKey: `${normalizedTitle}::${authorKey}::${categoryFamily}`,
      category: verification.category ?? verification.item?.category ?? "", status: "ACTIVE", createdAt: now, updatedAt: now,
    },
  };
}

async function determineVolumeTarget(seriesId, expectedVolume, repository, ids, now) {
  const key = volumeKey(expectedVolume);
  if (!key) return { conflict: "MALFORMED_VERIFIED_RESULT" };
  const volumes = await repository.listVolumesBySeriesId(seriesId);
  const effective = new Map();
  for (const volume of volumes) {
    const redirect = await repository.resolveRedirect(volume.id, { entityType: "VOLUME" });
    const current = redirect.id === volume.id ? volume : await repository.getVolumeById(redirect.id);
    if (!current) continue;
    const currentSeries = await repository.resolveRedirect(current.seriesId, { entityType: "SERIES" });
    if (currentSeries.id !== seriesId) return { conflict: "VOLUME_REDIRECT_SERIES_CONFLICT" };
    if (volumeKey(current) === key) effective.set(current.id, current);
  }
  const matches = [...effective.values()];
  if (matches.length > 1) return { conflict: "DUPLICATE_LOGICAL_VOLUME" };
  if (matches.length === 1) return { volumeId: matches[0].id, volume: null, primaryItemId: matches[0].primaryItemId };
  if (expectedVolume.sortOrderCandidate == null || !Number.isFinite(Number(expectedVolume.sortOrderCandidate))) return { conflict: "MISSING_VOLUME_SORT_ORDER" };
  const volumeId = ids.createVolumeId();
  return {
    volumeId, primaryItemId: null,
    volume: {
      id: volumeId, seriesId, volumeKind: expectedVolume.volumeKind,
      volumeNumber: expectedVolume.volumeNumber ?? null, volumeLabel: String(expectedVolume.volumeLabel ?? ""),
      logicalKey: key, sortOrder: Number(expectedVolume.sortOrderCandidate), verificationStatus: "VERIFIED", createdAt: now, updatedAt: now,
    },
  };
}

async function existingItemMatchesTarget(item, targetSeriesId, targetVolumeId, repository) {
  const volumeRedirect = await repository.resolveRedirect(item.volumeId, { entityType: "VOLUME" });
  if (volumeRedirect.id !== targetVolumeId) return false;
  const volume = await repository.getVolumeById(volumeRedirect.id);
  if (!volume) return false;
  const seriesRedirect = await repository.resolveRedirect(volume.seriesId, { entityType: "SERIES" });
  return seriesRedirect.id === targetSeriesId;
}

function result(status, values = {}) {
  return {
    status, seriesId: values.seriesId ?? null, volumeId: values.volumeId ?? null, itemId: values.itemId ?? null,
    createdSeries: values.createdSeries ?? false, createdVolume: values.createdVolume ?? false,
    createdItem: values.createdItem ?? false, primaryItemChanged: values.primaryItemChanged ?? false,
    conflicts: values.conflicts ?? [], evidence: values.evidence ?? [],
  };
}
function code(value, details = {}) { return { code: value, ...details }; }
function deduplicateById(values) { return [...new Map(values.filter(Boolean).map((value) => [value.id, { ...value }])).values()]; }
function errorMessage(error) { return error instanceof Error ? error.message : String(error); }
function isCanonicalUniquenessConflict(error) { return /UNIQUE constraint failed|unique constraint|duplicate/iu.test(errorMessage(error)); }
