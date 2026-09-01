import { extractVolumeHypotheses } from "./title-parser.js";
import { deriveSeriesMarkers, normalizeSeriesTitle, SeriesAliasType, SeriesResolutionStatus, TRUSTED_IDENTITY_ALIAS_CONFIDENCE } from "./series-resolver.js";

export const VolumeResolutionStatus = Object.freeze({
  CONFIRMED: "CONFIRMED",
  UNRESOLVED: "UNRESOLVED",
  CONFLICT: "CONFLICT",
});

export const VolumeKind = Object.freeze({
  NUMBERED: "NUMBERED",
  FRACTIONAL: "FRACTIONAL",
  LABELED: "LABELED",
  ALPHANUMERIC: "ALPHANUMERIC",
});

const LABEL_SORT = Object.freeze({ "상": 1, "상권": 1, "중": 2, "중권": 2, "하": 3, "하권": 3, "전": 1, "전편": 1, "후": 2, "후편": 2 });
const LABEL_KEY = Object.freeze({ "상": "상", "상권": "상", "중": "중", "중권": "중", "하": "하", "하권": "하", "전": "전", "전편": "전", "후": "후", "후편": "후" });

/**
 * Pure, precision-first Volume Hypothesis Resolver. It never creates IDs or writes to storage.
 * @param {{rawTitle: string, seriesResolution?: object, seriesResolutionStatus?: string, seriesId?: string|null, canonicalTitle?: string, identityAliases?: Array<string|object>, knownVolumes?: object[], hypotheses?: object[]}} input
 */
export function resolveVolume(input) {
  const seriesResolution = input.seriesResolution ?? {};
  const seriesResolutionStatus = input.seriesResolutionStatus ?? seriesResolution.status ?? SeriesResolutionStatus.UNRESOLVED;
  const seriesId = input.seriesId ?? seriesResolution.seriesId ?? null;
  const canonicalTitle = input.canonicalTitle ?? seriesResolution.canonicalTitle ?? "";
  const identityAliases = trustedIdentityAliases(input.identityAliases ?? seriesResolution.identityAliases ?? []);
  const knownVolumes = input.knownVolumes ?? seriesResolution.knownVolumes ?? [];
  const rawTitle = String(input.rawTitle ?? "").trim();
  const suppliedHypotheses = input.hypotheses ?? extractVolumeHypotheses(rawTitle);
  const hypotheses = suppliedHypotheses.map(cloneHypothesis);
  const baseContext = { seriesResolutionStatus, seriesId, canonicalTitle, identityAliases, rawTitle, hypotheses };

  if (seriesResolutionStatus === SeriesResolutionStatus.UNRESOLVED) {
    return unresolved("SERIES_UNRESOLVED", hypotheses, baseContext);
  }

  const anchors = [canonicalTitle, ...identityAliases.map((alias) => alias.alias)]
    .filter(Boolean)
    .map((value) => ({ raw: String(value).trim(), normalized: normalizeSeriesTitle(value) }));
  const fullTitleAnchor = anchors.find((anchor) => anchor.normalized === normalizeSeriesTitle(rawTitle));
  const volumeHypotheses = hypotheses.filter((hypothesis) => hypothesis.kind === "VOLUME_CANDIDATE" && hypothesis.volumeCandidate);
  const explicit = volumeHypotheses.find((hypothesis) => isExplicit(hypothesis.volumeCandidate));

  if (fullTitleAnchor) {
    return unresolved("FULL_TITLE_MATCHES_SERIES_IDENTITY", hypotheses, baseContext, volumeHypotheses);
  }

  if (explicit) {
    if (hasSeriesStructuralTrailingText(explicit)) {
      return unresolved("STRUCTURAL_MARKER_AFTER_VOLUME", hypotheses, baseContext, [explicit]);
    }
    if (seriesResolutionStatus === SeriesResolutionStatus.MATCH && !matchesAnchor(explicit.baseTitleCandidate, anchors)) {
      return unresolved("EXPLICIT_VOLUME_BASE_TITLE_MISMATCH", hypotheses, baseContext, [explicit]);
    }
    return finalizeCandidate(toResolvedCandidate(explicit.volumeCandidate), knownVolumes, hypotheses, baseContext, explicit);
  }

  if (seriesResolutionStatus === SeriesResolutionStatus.MATCH) {
    const anchored = extractAnchoredSuffix(rawTitle, anchors);
    if (anchored) {
      const candidate = anchored.attached && deriveSeriesMarkers(anchored.anchor.raw).length === 0
        ? null
        : anchoredSuffixCandidate(anchored.suffix, anchored.originalSuffix, knownVolumes);
      if (candidate) return finalizeCandidate(candidate, knownVolumes, hypotheses, { ...baseContext, matchedAnchor: anchored.anchor.raw }, volumeHypotheses.find((hypothesis) => isBare(hypothesis.volumeCandidate)) ?? null);
    }
  }

  const bare = volumeHypotheses.find((hypothesis) => isBare(hypothesis.volumeCandidate));
  if (bare && seriesResolutionStatus === SeriesResolutionStatus.MATCH && matchesAnchor(bare.baseTitleCandidate, anchors)) {
    const candidate = bareCandidateWithContext(bare.volumeCandidate, knownVolumes);
    if (candidate) return finalizeCandidate(candidate, knownVolumes, hypotheses, baseContext, bare);
  }

  return unresolved(seriesResolutionStatus === SeriesResolutionStatus.NEW_SERIES ? "BARE_VOLUME_CANNOT_CONFIRM_NEW_SERIES" : "INSUFFICIENT_VOLUME_EVIDENCE", hypotheses, baseContext, volumeHypotheses);
}

export function volumeKey(value) {
  switch (value?.volumeKind) {
    case VolumeKind.NUMBERED: return Number.isInteger(value.volumeNumber) && value.volumeNumber >= 0 ? `numbered:${value.volumeNumber}` : null;
    case VolumeKind.FRACTIONAL: return value.volumeLabel ? `fractional:${normalizeNumericLabel(value.volumeLabel)}` : null;
    case VolumeKind.LABELED: return value.volumeLabel ? `labeled:${LABEL_KEY[normalizeSeriesTitle(value.volumeLabel)] ?? normalizeSeriesTitle(value.volumeLabel)}` : null;
    case VolumeKind.ALPHANUMERIC: return value.volumeLabel ? `alphanumeric:${String(value.volumeLabel).normalize("NFKC").toLowerCase()}` : null;
    default: return null;
  }
}

function toResolvedCandidate(candidate) {
  if (candidate.kind === "EXPLICIT_FRACTIONAL" || candidate.kind === "EXPLICIT_FRACTIONAL_VOLUME") {
    return { volumeKind: VolumeKind.FRACTIONAL, volumeNumber: null, volumeLabel: candidate.label, sortOrderCandidate: candidate.sortOrderCandidate, evidence: [{ code: candidate.evidence }] };
  }
  if (candidate.kind === "LABELED") {
    return { volumeKind: VolumeKind.LABELED, volumeNumber: null, volumeLabel: candidate.label, sortOrderCandidate: LABEL_SORT[candidate.label] ?? null, evidence: [{ code: candidate.evidence }] };
  }
  return { volumeKind: VolumeKind.NUMBERED, volumeNumber: candidate.number, volumeLabel: candidate.label, sortOrderCandidate: candidate.sortOrderCandidate, evidence: [{ code: candidate.evidence }] };
}

function anchoredSuffixCandidate(suffix, originalSuffix, knownVolumes) {
  const displayLabel = originalSuffix ?? suffix;
  if (/^\d+$/u.test(suffix)) return numbered(Number(suffix), displayLabel, "CANONICAL_TITLE_ANCHORED_INTEGER");
  if (/^\d+\.\d+$/u.test(suffix)) return fractional(displayLabel, "CANONICAL_TITLE_ANCHORED_FRACTIONAL");
  if (/^(?:[IVXLCDM]+)$/iu.test(suffix)) return null;
  if (/^(?:SIDE-[A-Z]|\d+[A-Z]|[A-Z])$/iu.test(suffix) && hasStableAlphanumericFamily(suffix, knownVolumes)) {
    return { volumeKind: VolumeKind.ALPHANUMERIC, volumeNumber: null, volumeLabel: displayLabel, sortOrderCandidate: alphanumericSort(suffix), evidence: [{ code: "KNOWN_ALPHANUMERIC_FAMILY" }] };
  }
  return null;
}

function bareCandidateWithContext(candidate, knownVolumes) {
  if (candidate.kind === "BARE_TRAILING_NUMBER") return numbered(candidate.number, candidate.label, "SERIES_IDENTITY_ANCHORED_BARE_NUMBER");
  if (candidate.kind === "BARE_TRAILING_FRACTIONAL") return fractional(candidate.label, "SERIES_IDENTITY_ANCHORED_BARE_FRACTIONAL");
  if (candidate.kind === "BARE_TRAILING_LABEL") return { volumeKind: VolumeKind.LABELED, volumeNumber: null, volumeLabel: candidate.label, sortOrderCandidate: LABEL_SORT[candidate.label] ?? null, evidence: [{ code: "SERIES_IDENTITY_ANCHORED_BARE_LABEL" }] };
  if (candidate.kind === "BARE_TRAILING_ALPHANUMERIC" && !/^[IVXLCDM]+$/iu.test(candidate.label) && hasStableAlphanumericFamily(candidate.label, knownVolumes)) {
    return { volumeKind: VolumeKind.ALPHANUMERIC, volumeNumber: null, volumeLabel: candidate.label, sortOrderCandidate: alphanumericSort(candidate.label), evidence: [{ code: "KNOWN_ALPHANUMERIC_FAMILY" }] };
  }
  return null;
}

function finalizeCandidate(candidate, knownVolumes, hypotheses, context, acceptedHypothesis) {
  const key = volumeKey(candidate);
  const matches = knownVolumes.filter((volume) => volumeKey(volume) === key);
  const rejectedHypotheses = hypotheses.filter((hypothesis) => hypothesis !== acceptedHypothesis);
  if (!key) return unresolved("INVALID_VOLUME_KEY", hypotheses, context, rejectedHypotheses);
  if (matches.length > 1) return conflict("DUPLICATE_EXISTING_LOGICAL_VOLUME", candidate, matches, rejectedHypotheses, context);
  return {
    status: VolumeResolutionStatus.CONFIRMED,
    ...candidate,
    existingVolumeId: matches[0]?.id ?? null,
    evidence: [...candidate.evidence, ...(matches.length === 1 ? [{ code: "EXISTING_LOGICAL_VOLUME", volumeId: matches[0].id }] : [])],
    conflicts: [], rejectedHypotheses,
    resolutionContext: { ...context, volumeKey: key },
  };
}

function unresolved(reason, hypotheses, context, rejectedHypotheses = []) {
  return { status: VolumeResolutionStatus.UNRESOLVED, volumeKind: null, volumeNumber: null, volumeLabel: null, sortOrderCandidate: null, existingVolumeId: null, evidence: [], conflicts: [{ code: reason }], rejectedHypotheses, resolutionContext: { ...context, hypotheses } };
}

function conflict(reason, candidate, matches, rejectedHypotheses, context) {
  return { status: VolumeResolutionStatus.CONFLICT, ...candidate, existingVolumeId: null, conflicts: [{ code: reason, existingVolumeIds: matches.map((volume) => volume.id) }], rejectedHypotheses, resolutionContext: { ...context, volumeKey: volumeKey(candidate) } };
}

function extractAnchoredSuffix(rawTitle, anchors) {
  const normalizedRaw = normalizeSeriesTitle(rawTitle);
  const originalSuffix = String(rawTitle).trim().match(/(SIDE-[A-Z]|\d+[A-Z]|\d+(?:\.\d+)?|[A-Z])\s*$/iu)?.[1] ?? null;
  const candidates = anchors
    .map((anchor) => normalizedRaw.startsWith(`${anchor.normalized} `) ? { anchor, suffix: normalizedRaw.slice(anchor.normalized.length).trim(), originalSuffix, attached: false }
      : normalizedRaw.startsWith(anchor.normalized) ? { anchor, suffix: normalizedRaw.slice(anchor.normalized.length).trim(), originalSuffix, attached: true } : null)
    .filter((value) => value?.suffix)
    .sort((left, right) => right.anchor.normalized.length - left.anchor.normalized.length);
  return candidates[0] ?? null;
}

function matchesAnchor(value, anchors) { const normalized = normalizeSeriesTitle(value); return anchors.some((anchor) => anchor.normalized === normalized); }
function isExplicit(candidate) { return ["EXPLICIT_ARABIC", "EXPLICIT_VOLUME", "EXPLICIT_ROMAN_VOLUME", "EXPLICIT_FRACTIONAL", "EXPLICIT_FRACTIONAL_VOLUME", "LABELED"].includes(candidate.kind); }
function isBare(candidate) { return ["BARE_TRAILING_NUMBER", "BARE_TRAILING_FRACTIONAL", "BARE_TRAILING_LABEL", "BARE_TRAILING_ALPHANUMERIC"].includes(candidate.kind); }
function numbered(number, label, code) { return { volumeKind: VolumeKind.NUMBERED, volumeNumber: number, volumeLabel: String(label), sortOrderCandidate: number, evidence: [{ code }] }; }
function fractional(label, code) { return { volumeKind: VolumeKind.FRACTIONAL, volumeNumber: null, volumeLabel: String(label), sortOrderCandidate: Number(label), evidence: [{ code }] }; }
function normalizeNumericLabel(value) { const number = Number(value); return Number.isFinite(number) ? String(number) : String(value); }
function trustedIdentityAliases(aliases) { return aliases.map((alias) => typeof alias === "string" ? { alias, type: SeriesAliasType.IDENTITY_ALIAS, confidence: 1 } : alias).filter((alias) => alias?.type !== SeriesAliasType.SEARCH_ALIAS && Number(alias?.confidence ?? 0) >= TRUSTED_IDENTITY_ALIAS_CONFIDENCE && (alias.alias || alias.normalizedAlias)).map((alias) => ({ ...alias, alias: alias.alias ?? alias.normalizedAlias })); }
function cloneHypothesis(value) { return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value)); }
function hasStableAlphanumericFamily(label, knownVolumes) { const family = alphanumericFamily(label); return knownVolumes.filter((volume) => volume.volumeKind === VolumeKind.ALPHANUMERIC && alphanumericFamily(volume.volumeLabel) === family).length >= 2; }
function alphanumericFamily(label) { return String(label).toUpperCase().replace(/[A-Z]+$/u, "{LETTER}"); }
function alphanumericSort(label) { const match = String(label).toUpperCase().match(/([A-Z])$/u); return match ? match[1].charCodeAt(0) - 64 : null; }
function hasSeriesStructuralTrailingText(hypothesis) {
  const trailingText = String(hypothesis?.trailingText ?? "").trim();
  if (!trailingText || isPromotionalTrailingText(trailingText)) return false;
  return deriveSeriesMarkers(trailingText).length > 0 || hasSeriesStructureExpression(trailingText);
}
function hasSeriesStructureExpression(value) {
  const normalized = String(value ?? "").normalize("NFKC").toLocaleLowerCase("ko-KR").replace(/\s+/gu, " ").trim();
  return /(?:^|\s)(?:part\s*(?:\d+|[ivxlcdm]+)|파트\s*\d+|season\s*\d+|시즌\s*\d+|(?:제\s*)?\d+\s*부)(?=\s|$)/iu.test(normalized);
}
function isPromotionalTrailingText(value) { return /^초판(?:\s+(?:부록|한정\s+카드))?$/u.test(normalizeSeriesTitle(value)); }
