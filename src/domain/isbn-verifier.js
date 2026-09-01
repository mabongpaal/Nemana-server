import { classifyEdition, EditionClassification } from "./edition-classifier.js";
import { canonicalizeIsbn } from "./isbn.js";
import { classifyCanonicalMangaPublication, classifyCanonicalPromotion, classifyPublicationProduct } from "./publication-eligibility.js";
import { parseTitle } from "./title-parser.js";
import { normalizeSeriesTitle, resolveSeries, SeriesAliasType, SeriesResolutionStatus, TRUSTED_IDENTITY_ALIAS_CONFIDENCE } from "./series-resolver.js";
import { resolveVolume, volumeKey, VolumeResolutionStatus } from "./volume-resolver.js";

export const IsbnVerificationStatus = Object.freeze({
  VERIFIED: "VERIFIED",
  REJECTED: "REJECTED",
  CONFLICTED: "CONFLICTED",
});

/** Pure verification. It performs no network calls, ID generation, or persistence. */
export function verifyIsbnCandidate({ discoveredIsbn, lookupItem, expectedSeries = {}, expectedVolume = null } = {}) {
  const evidence = [];
  const discoveryIsbn13 = canonicalizeIsbn(discoveredIsbn);
  if (!discoveryIsbn13) return rejected("INVALID_ISBN", evidence);
  evidence.push(code("ISBN_CHECKSUM_VALID"));
  if (!lookupItem) return rejected("LOOKUP_ITEM_MISSING", evidence);

  const lookupIsbn13 = canonicalizeIsbn(lookupItem.isbn13) ?? canonicalizeIsbn(lookupItem.isbn10) ?? canonicalizeIsbn(lookupItem.isbn);
  if (!lookupIsbn13) return rejected("LOOKUP_ISBN_MISSING_OR_INVALID", evidence);
  if (lookupIsbn13 !== discoveryIsbn13) return conflicted("LOOKUP_ISBN_MISMATCH", evidence, { discoveredIsbn: discoveryIsbn13, lookupIsbn: lookupIsbn13 });
  evidence.push(code("LOOKUP_ISBN_MATCH"));

  const item = authoritativeItem(lookupItem, lookupIsbn13);
  const edition = classifyEdition({ title: item.rawTitle, category: item.category });
  if (edition.classification === EditionClassification.UNKNOWN) return rejected("UNKNOWN_EDITION", evidence, edition.reasons);
  const promotion = classifyCanonicalPromotion(item.rawTitle);

  const product = classifyPublicationProduct({ title: item.rawTitle, category: item.category });
  if (!product.eligible) {
    if (!promotion.eligible || edition.classification === EditionClassification.PROMOTIONAL_NORMAL) {
      return rejected("NON_CANONICAL_PROMOTION", evidence, [...promotion.reasons, ...edition.reasons]);
    }
    return rejected(product.reasons[0] ?? "NON_BOOK_PRODUCT", evidence, product.reasons.slice(1));
  }
  evidence.push(code("PHYSICAL_BOOK_CONFIRMED"));

  const catalogScope = classifyCanonicalMangaPublication({ title: item.rawTitle, category: item.category });
  if (!catalogScope.eligible) return rejected(catalogScope.reasons[0] ?? "NON_MANGA_CATEGORY", evidence, catalogScope.reasons.slice(1));
  evidence.push(code("CANONICAL_MANGA_SCOPE_CONFIRMED"));

  if (edition.classification === EditionClassification.NON_STANDARD) return rejected("NON_STANDARD_EDITION", evidence, edition.reasons);
  if (edition.classification === EditionClassification.PROMOTIONAL_NORMAL) return rejected("NON_CANONICAL_PROMOTION", evidence, edition.reasons);
  evidence.push(code("NORMAL_EDITION_CONFIRMED"));

  const parsedTitle = parseTitle(item.rawTitle);
  const expectedStatus = expectedSeries.status ?? expectedSeries.seriesResolutionStatus ?? (expectedSeries.seriesId ? SeriesResolutionStatus.MATCH : SeriesResolutionStatus.NEW_SERIES);
  const seriesResolution = resolveLookupSeries(item, parsedTitle, expectedSeries, expectedStatus);
  if (expectedStatus === SeriesResolutionStatus.MATCH) {
    if (seriesResolution.status === SeriesResolutionStatus.MATCH && seriesResolution.seriesId !== expectedSeries.seriesId) {
      return conflicted("SERIES_IDENTITY_MISMATCH", evidence, { expectedSeriesId: expectedSeries.seriesId, actualSeriesId: seriesResolution.seriesId });
    }
    if (seriesResolution.status !== SeriesResolutionStatus.MATCH || seriesResolution.seriesId !== expectedSeries.seriesId) {
      return rejected("SERIES_INSUFFICIENT_EVIDENCE", evidence, seriesResolution.conflicts);
    }
  } else if (expectedStatus === SeriesResolutionStatus.NEW_SERIES) {
    if (!newSeriesIdentityCompatible(parsedTitle.baseTitleCandidate, expectedSeries) || seriesResolution.status !== SeriesResolutionStatus.NEW_SERIES) {
      return rejected("SERIES_INSUFFICIENT_EVIDENCE", evidence, seriesResolution.conflicts);
    }
  } else {
    return rejected("SERIES_INSUFFICIENT_EVIDENCE", evidence);
  }
  evidence.push(code("SERIES_IDENTITY_CONFIRMED"));

  const volumeResolution = resolveVolume({
    rawTitle: item.rawTitle,
    seriesResolutionStatus: seriesResolution.status,
    seriesId: seriesResolution.seriesId,
    canonicalTitle: expectedSeries.canonicalTitle ?? expectedSeries.title ?? parsedTitle.baseTitleCandidate,
    identityAliases: expectedSeries.aliases ?? expectedSeries.identityAliases ?? [],
    knownVolumes: expectedSeries.knownVolumes ?? [],
  });
  const expectedKey = volumeKey(expectedVolume);
  const actualKey = volumeKey(volumeResolution);
  if (volumeResolution.status !== VolumeResolutionStatus.CONFIRMED || !actualKey) return rejected("VOLUME_UNRESOLVED", evidence, volumeResolution.conflicts);
  if (!expectedKey) return rejected("EXPECTED_VOLUME_UNRESOLVED", evidence);
  if (actualKey !== expectedKey) return conflicted("VOLUME_IDENTITY_MISMATCH", evidence, { expectedVolumeKey: expectedKey, actualVolumeKey: actualKey });
  evidence.push(code("VOLUME_IDENTITY_CONFIRMED"));

  return {
    status: IsbnVerificationStatus.VERIFIED,
    isbn13: discoveryIsbn13,
    rawTitle: item.rawTitle,
    author: item.author,
    publisher: item.publisher,
    category: item.category,
    publishedAt: item.publishedAt,
    coverUrl: item.coverUrl,
    item,
    seriesResolution,
    volumeResolution,
    evidence,
    conflicts: [],
    reasons: [],
  };
}

function resolveLookupSeries(item, parsedTitle, expectedSeries, expectedStatus) {
  const candidates = [...(expectedSeries.candidates ?? [])];
  if (expectedStatus === SeriesResolutionStatus.MATCH && expectedSeries.seriesId && !candidates.some((candidate) => (candidate.id ?? candidate.seriesId) === expectedSeries.seriesId)) {
    candidates.push({
      id: expectedSeries.seriesId,
      title: expectedSeries.canonicalTitle ?? expectedSeries.title ?? "",
      aliases: expectedSeries.aliases ?? expectedSeries.identityAliases ?? [],
      contributors: expectedSeries.contributors ?? expectedSeries.author ?? [],
      category: expectedSeries.category ?? "",
      publisher: expectedSeries.publisher ?? "",
      knownVolumes: expectedSeries.knownVolumes ?? [],
      knownVolumeNumbers: (expectedSeries.knownVolumes ?? []).map((volume) => volume.volumeNumber).filter((number) => number !== null && number !== undefined),
    });
  }
  return resolveSeries({
    baseTitle: parsedTitle.baseTitleCandidate,
    contributors: item.author,
    category: item.category,
    publisher: item.publisher,
    volumeCandidate: parsedTitle.volumeCandidate,
    candidates,
  });
}

function newSeriesIdentityCompatible(baseTitle, expectedSeries) {
  const expectedTitles = [expectedSeries.canonicalTitle, expectedSeries.title, ...(expectedSeries.aliases ?? expectedSeries.identityAliases ?? [])
    .filter((alias) => typeof alias === "string" || (alias?.type !== SeriesAliasType.SEARCH_ALIAS && Number(alias?.confidence ?? 0) >= TRUSTED_IDENTITY_ALIAS_CONFIDENCE))
    .map((alias) => typeof alias === "string" ? alias : alias.alias ?? alias.normalizedAlias)]
    .filter(Boolean).map(normalizeSeriesTitle);
  return expectedTitles.length > 0 && expectedTitles.includes(normalizeSeriesTitle(baseTitle));
}

function authoritativeItem(item, isbn13) {
  return {
    isbn13,
    rawTitle: item.rawTitle ?? item.title ?? "",
    author: item.author ?? "",
    publisher: item.publisher ?? "",
    category: item.category ?? item.categoryName ?? "",
    publishedAt: item.publishedAt ?? item.pubDate ?? "",
    coverUrl: item.coverUrl ?? item.cover ?? "",
  };
}

function code(value, details = {}) { return { code: value, ...details }; }
function rejected(reason, evidence, details = []) { return { status: IsbnVerificationStatus.REJECTED, evidence, conflicts: [], reasons: [code(reason), ...asEvidence(details)] }; }
function conflicted(reason, evidence, details = {}) { return { status: IsbnVerificationStatus.CONFLICTED, evidence, conflicts: [code(reason, details)], reasons: [] }; }
function asEvidence(values) { return (Array.isArray(values) ? values : []).map((value) => typeof value === "string" ? code(value) : value); }
