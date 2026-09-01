export const SeriesResolutionStatus = Object.freeze({
  MATCH: "MATCH",
  NEW_SERIES: "NEW_SERIES",
  UNRESOLVED: "UNRESOLVED",
});

export const CategoryFamily = Object.freeze({
  MANGA: "MANGA",
  NOVEL: "NOVEL",
  OTHER: "OTHER",
  UNKNOWN: "UNKNOWN",
});

export const SeriesAliasType = Object.freeze({
  IDENTITY_ALIAS: "IDENTITY_ALIAS",
  SEARCH_ALIAS: "SEARCH_ALIAS",
});

export const TRUSTED_IDENTITY_ALIAS_CONFIDENCE = 0.8;

const SERIES_MARKERS = Object.freeze([
  ["외전", /(?:^|\s)외전(?=\s|$|\d)/u],
  ["앤솔러지", /(?:^|\s)앤솔(?:러|로)지(?=\s|$|\d)/u],
  ["스핀오프", /(?:^|\s)스핀\s*오프(?=\s|$|\d)/u],
  ["공식 코믹", /(?:^|\s)공식\s*코믹(?:스)?(?=\s|$|\d)/u],
  ["프로그레시브", /(?:^|\s)프로그레시브(?=\s|$|\d)/u],
  ["소설판", /(?:^|\s)소설판(?=\s|$|\d)/u],
  ["소설", /(?:^|\s)소설(?=\s|$|\d)/u],
  ["화보", /(?:^|\s)화보(?:집)?(?=\s|$|\d)/u],
  ["팬북", /(?:^|\s)(?:공식\s*)?팬\s*북(?=\s|$|\d)/u],
  ["가이드북", /(?:^|\s)(?:공식\s*)?가이드\s*북(?=\s|$|\d)/u],
  ["설정집", /(?:^|\s)설정집(?=\s|$|\d)/u],
  ["화집", /(?:^|\s)화집(?=\s|$|\d)/u],
  ["일러스트집", /(?:^|\s)일러스트\s*집(?=\s|$|\d)/u],
]);

const CONTRIBUTOR_ROLES = /\((?:지은이|저자|글|그림|원작|각색|스토리|일러스트|만화|옮긴이|번역)[^)]*\)/giu;
const MATCH_THRESHOLD = 70;
const AMBIGUITY_MARGIN = 10;

/**
 * Normalizes comparison form without deleting semantic words, markers, or numbers.
 * @param {string} value
 */
export function normalizeSeriesTitle(value) {
  return normalizeSpacing(String(value ?? "").normalize("NFKC").toLocaleLowerCase("ko-KR")
    .replace(/[·・･×✕∙•:：/／|｜]+/gu, " ")
    .replace(/[()[\]{}〈〉《》「」『』【】"'“”‘’,,!?？！…_]+/gu, " ")
    .replace(/(?<!\d)\.|\.(?!\d)/gu, " ")
    .replace(/[-‐‑‒–—―]+/gu, " "));
}

/** @param {string} baseTitle */
export function deriveSeriesMarkers(baseTitle) {
  const normalized = normalizeSeriesTitle(baseTitle);
  return SERIES_MARKERS.filter(([, pattern]) => pattern.test(normalized)).map(([marker]) => marker);
}

/** @param {string|string[]} value */
export function normalizeContributorTokens(value) {
  const values = Array.isArray(value) ? value : [value];
  const tokens = values.flatMap((entry) => String(entry ?? "").normalize("NFKC")
    .replace(CONTRIBUTOR_ROLES, "")
    .split(/[,，;&＆/／]+/gu)
    .map((part) => normalizeSeriesTitle(part))
    .filter(Boolean));
  return [...new Set(tokens)].sort();
}

/** @param {string} value */
export function deriveCategoryFamily(value) {
  const category = normalizeSeriesTitle(value).replace(/만화\s+라이트노벨/gu, " ");
  if (!category) return CategoryFamily.UNKNOWN;
  if (/(?:라이트\s*노벨|웹\s*소설|소설|노벨)/u.test(category)) return CategoryFamily.NOVEL;
  if (/(?:만화|코믹|그래픽\s*노블)/u.test(category)) return CategoryFamily.MANGA;
  return CategoryFamily.OTHER;
}

/**
 * Pure, precision-first Series Resolver. It never creates IDs or writes to storage.
 *
 * @param {{title?: string, baseTitle?: string, contributors?: string|string[], author?: string|string[], category?: string, publisher?: string, volumeCandidate?: object|null, sequenceContext?: object, seriesStructureEvidence?: string[], candidates?: object[]}} input
 */
export function resolveSeries(input) {
  const baseTitle = input.baseTitle ?? input.title ?? "";
  const normalizedTitle = normalizeSeriesTitle(baseTitle);
  const markers = deriveSeriesMarkers(baseTitle);
  const contributorTokens = normalizeContributorTokens(input.contributors ?? input.author ?? []);
  const categoryFamily = deriveCategoryFamily(input.category ?? "");
  const publisherKey = normalizeSeriesTitle(input.publisher ?? "");
  const volumeCandidate = input.volumeCandidate ?? null;
  const sequenceEvidence = deriveSequenceEvidence(input.sequenceContext, normalizedTitle);
  const candidates = deduplicateCandidates(input.candidates ?? []);

  const evaluated = candidates
    .map((candidate) => evaluateCandidate(candidate, { normalizedTitle, markers, contributorTokens, categoryFamily, publisherKey, volumeCandidate, sequenceEvidence }))
    .filter((candidate) => candidate.titleMatched)
    .sort((left, right) => right.score - left.score || left.seriesId.localeCompare(right.seriesId));
  const candidateSeriesIds = evaluated.map((candidate) => candidate.seriesId);
  const matchable = evaluated.filter((candidate) => candidate.hardConflict === false && candidate.matchGatePassed && candidate.score >= MATCH_THRESHOLD);
  const top = matchable[0];
  const runnerUp = matchable[1];

  if (top && (!runnerUp || top.score - runnerUp.score >= AMBIGUITY_MARGIN)) {
    return resolutionResult(SeriesResolutionStatus.MATCH, top.seriesId, top.score, top.evidence, top.conflicts, candidateSeriesIds, {
      normalizedTitle, markers, contributorTokens, categoryFamily, volumeCandidate,
    });
  }

  if (top) {
    return resolutionResult(SeriesResolutionStatus.UNRESOLVED, null, top.score, top.evidence, [
      ...top.conflicts,
      { code: "AMBIGUOUS_TOP_CANDIDATES", candidateSeriesIds: matchable.filter((candidate) => top.score - candidate.score < AMBIGUITY_MARGIN).map((candidate) => candidate.seriesId) },
    ], candidateSeriesIds, { normalizedTitle, markers, contributorTokens, categoryFamily, volumeCandidate });
  }

  const newSeriesEvidence = deriveNewSeriesEvidence(volumeCandidate, sequenceEvidence, input.seriesStructureEvidence ?? []);
  if (evaluated.length === 0 && newSeriesEvidence.length > 0) {
    return resolutionResult(SeriesResolutionStatus.NEW_SERIES, null, 0, newSeriesEvidence, [], candidateSeriesIds, {
      normalizedTitle, markers, contributorTokens, categoryFamily, volumeCandidate,
    });
  }

  const unresolvedConflicts = evaluated.flatMap((candidate) => candidate.conflicts);
  if (evaluated.length > 1 && evaluated[0].score - evaluated[1].score < AMBIGUITY_MARGIN) {
    unresolvedConflicts.push({ code: "AMBIGUOUS_TOP_CANDIDATES", candidateSeriesIds: evaluated.filter((candidate) => evaluated[0].score - candidate.score < AMBIGUITY_MARGIN).map((candidate) => candidate.seriesId) });
  }
  return resolutionResult(SeriesResolutionStatus.UNRESOLVED, null, evaluated[0]?.score ?? 0, evaluated[0]?.evidence ?? [], unresolvedConflicts, candidateSeriesIds, {
    normalizedTitle, markers, contributorTokens, categoryFamily, volumeCandidate,
  });
}

function evaluateCandidate(candidate, incoming) {
  const seriesId = String(candidate.id ?? candidate.seriesId ?? "");
  const normalizedCandidateTitle = candidate.normalizedTitle || normalizeSeriesTitle(candidate.title ?? "");
  const aliases = (candidate.aliases ?? []).map(normalizeAliasEvidence);
  const trustedIdentityAliases = aliases.filter((alias) => alias.type === SeriesAliasType.IDENTITY_ALIAS && alias.confidence >= TRUSTED_IDENTITY_ALIAS_CONFIDENCE);
  const untrustedIdentityAliases = aliases.filter((alias) => alias.type === SeriesAliasType.IDENTITY_ALIAS && alias.confidence < TRUSTED_IDENTITY_ALIAS_CONFIDENCE);
  const exactTitle = normalizedCandidateTitle === incoming.normalizedTitle;
  const exactAlias = trustedIdentityAliases.some((alias) => alias.normalizedAlias === incoming.normalizedTitle);
  const exactUntrustedAlias = untrustedIdentityAliases.some((alias) => alias.normalizedAlias === incoming.normalizedTitle);
  const evidence = [];
  const conflicts = [];
  let score = 0;
  let hardConflict = false;

  if (exactTitle) { score += 70; evidence.push({ code: "EXACT_NORMALIZED_TITLE", weight: 70 }); }
  else if (exactAlias) { score += 70; evidence.push({ code: "EXACT_TRUSTED_IDENTITY_ALIAS", weight: 70 }); }
  else if (exactUntrustedAlias) { conflicts.push({ code: "UNTRUSTED_IDENTITY_ALIAS", threshold: TRUSTED_IDENTITY_ALIAS_CONFIDENCE }); }
  else return { seriesId, titleMatched: false, score, evidence, conflicts, hardConflict };

  const candidateMarkers = deriveSeriesMarkers(candidate.title ?? candidate.normalizedTitle ?? "");
  if (!sameSet(incoming.markers, candidateMarkers)) {
    score -= 50; hardConflict = true;
    conflicts.push({ code: "STRUCTURAL_MARKER_CONFLICT", incoming: incoming.markers, candidate: candidateMarkers });
  } else if (incoming.markers.length > 0) {
    score += 8; evidence.push({ code: "STRUCTURAL_MARKERS_MATCH", weight: 8 });
  }

  const candidateContributors = normalizeContributorTokens(candidate.contributors ?? candidate.authorDisplay ?? candidate.authorKey ?? []);
  let contributorOverlap = false;
  if (incoming.contributorTokens.length > 0 && candidateContributors.length > 0) {
    const overlap = intersection(incoming.contributorTokens, candidateContributors);
    if (overlap.length > 0) {
      contributorOverlap = true; score += 20; evidence.push({ code: "CONTRIBUTOR_OVERLAP", weight: 20, values: overlap });
    } else {
      score -= 35; conflicts.push({ code: "CONTRIBUTOR_CONFLICT", incoming: incoming.contributorTokens, candidate: candidateContributors });
    }
  }

  const candidateFamily = deriveCategoryFamily(candidate.category ?? "");
  let categoryMatch = false;
  if (incoming.categoryFamily !== CategoryFamily.UNKNOWN && candidateFamily !== CategoryFamily.UNKNOWN) {
    if (incoming.categoryFamily === candidateFamily) {
      categoryMatch = true; score += 10; evidence.push({ code: "CATEGORY_FAMILY_MATCH", weight: 10, value: candidateFamily });
    } else {
      score -= 50; hardConflict = true;
      conflicts.push({ code: "CATEGORY_FAMILY_CONFLICT", incoming: incoming.categoryFamily, candidate: candidateFamily });
    }
  }

  const candidatePublisher = normalizeSeriesTitle(candidate.publisher ?? "");
  const publisherMatch = Boolean(incoming.publisherKey && candidatePublisher && incoming.publisherKey === candidatePublisher);
  if (publisherMatch) {
    score += 5; evidence.push({ code: "PUBLISHER_MATCH", weight: 5 });
  }

  const sequenceSupport = hasCandidateSequenceSupport(candidate, incoming.volumeCandidate);
  if (sequenceSupport) {
    score += 5; evidence.push({ code: "SERIES_SEQUENCE_CONTEXT", weight: 5 });
  }
  if (incoming.sequenceEvidence.length > 0) evidence.push(...incoming.sequenceEvidence.map((item) => ({ ...item, weight: 0 })));
  const matchGatePassed = contributorOverlap || sequenceSupport || (categoryMatch && publisherMatch);
  if (!matchGatePassed) conflicts.push({ code: "INSUFFICIENT_CORROBORATION" });
  return { seriesId, titleMatched: true, score, evidence, conflicts, hardConflict, matchGatePassed };
}

function deriveSequenceEvidence(context = {}, incomingNormalizedTitle) {
  const values = context?.observedVolumeCandidates ?? context?.volumeCandidates ?? context?.observedVolumes ?? [];
  const keys = new Set(values
    .filter((value) => value && typeof value === "object" && normalizeSeriesTitle(value.normalizedBaseTitle ?? value.baseTitle ?? "") === incomingNormalizedTitle)
    .map(volumeEvidenceKey).filter((value) => value !== null));
  return keys.size >= 2 ? [{ code: "MULTI_VOLUME_SEQUENCE_OBSERVED", distinctCount: keys.size }] : [];
}

function deriveNewSeriesEvidence(volumeCandidate, sequenceEvidence, explicitEvidence) {
  const evidence = [];
  if (volumeCandidate && !["BARE_TRAILING_NUMBER"].includes(volumeCandidate.kind)) {
    evidence.push({ code: "EXPLICIT_VOLUME_STRUCTURE", kind: volumeCandidate.kind });
  }
  evidence.push(...sequenceEvidence);
  for (const value of explicitEvidence.filter(Boolean)) evidence.push({ code: "EXPLICIT_SERIES_STRUCTURE", value });
  return evidence;
}

function hasCandidateSequenceSupport(candidate, volumeCandidate) {
  if (!volumeCandidate) return false;
  const values = candidate.knownVolumeNumbers ?? candidate.volumeNumbers ?? [];
  return volumeCandidate.number !== null && volumeCandidate.number !== undefined && values.includes(volumeCandidate.number);
}

function volumeEvidenceKey(value) {
  if (typeof value === "number" && Number.isFinite(value)) return `number:${value}`;
  if (!value || typeof value !== "object") return null;
  if (value.number !== null && value.number !== undefined) return `number:${value.number}`;
  if (value.label) return `label:${normalizeSeriesTitle(value.label)}`;
  return null;
}

function resolutionResult(status, seriesId, score, evidence, conflicts, candidateSeriesIds, resolutionContext) {
  return { status, seriesId, score, evidence, conflicts, candidateSeriesIds, resolutionContext };
}

function normalizeAliasEvidence(alias) {
  if (typeof alias === "string") return { normalizedAlias: normalizeSeriesTitle(alias), type: SeriesAliasType.IDENTITY_ALIAS, confidence: 1 };
  const type = alias?.type === SeriesAliasType.SEARCH_ALIAS ? SeriesAliasType.SEARCH_ALIAS : SeriesAliasType.IDENTITY_ALIAS;
  const rawConfidence = Number(alias?.confidence);
  return {
    normalizedAlias: normalizeSeriesTitle(alias?.normalizedAlias ?? alias?.alias ?? ""),
    type,
    confidence: Number.isFinite(rawConfidence) ? rawConfidence : 0,
  };
}

function deduplicateCandidates(candidates) {
  const seen = new Set();
  return candidates.filter((candidate) => {
    const id = String(candidate.id ?? candidate.seriesId ?? "");
    if (!id || seen.has(id)) return false;
    seen.add(id); return true;
  });
}
function normalizeSpacing(value) { return value.replace(/\s+/gu, " ").trim(); }
function intersection(left, right) { const rightSet = new Set(right); return left.filter((value) => rightSet.has(value)); }
function sameSet(left, right) { return left.length === right.length && left.every((value) => right.includes(value)); }
