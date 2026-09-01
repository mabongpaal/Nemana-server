const EXPLICIT_ARABIC = /(?:^|\s)(?:제\s*)?(\d+(?:\.\d+)?)\s*권(?=\s|$|[-–—:])/iu;
const EXPLICIT_VOLUME = /(?:^|\s)(?:vol(?:ume)?\.?)[\s]*(\d+(?:\.\d+)?|[IVXLCDM]+)(?=\s|$|[-–—:])/iu;
const LABELED_VOLUME = /(?:^|\s)(상권|중권|하권|전편|후편)(?=\s|$|[-–—:])/u;
const BARE_TRAILING_NUMBER = /(?:^|\s)(\d+)\s*$/u;
const BARE_TRAILING_FRACTIONAL = /(?:^|\s)(\d+\.\d+)\s*$/u;
const BARE_TRAILING_ALPHANUMERIC = /(?:^|\s)(SIDE-[A-Z]|\d+[A-Z]|[A-Z])\s*$/iu;
const BARE_TRAILING_LABEL = /(?:^|\s)(상|중|하|전|후)\s*$/u;
const EDITION_MARKERS = /완전판|애장판|신장판|개정판|합본판|문고판|소장판|(?:올\s*)?컬러판|디럭스\s*판|프리미엄\s*판|복각판|특장판|특별판|(?:별도\s*)?한정판|한정\s*에디션/giu;

/**
 * Extracts title evidence without deciding series identity or standalone status.
 * @param {string} rawTitle
 * @returns {{rawTitle: string, baseTitleCandidate: string, normalizedBaseTitle: string, volumeCandidate: object|null, workMarkers: string[]}}
 */
export function parseTitle(rawTitle) {
  const raw = typeof rawTitle === "string" ? rawTitle : "";
  const title = normalizeWhitespace(raw);
  const workMarkers = [...title.matchAll(EDITION_MARKERS)].map((match) => match[0]);

  const explicitArabic = EXPLICIT_ARABIC.exec(title);
  if (explicitArabic) {
    const label = explicitArabic[1];
    const fractional = label.includes(".");
    return result(raw, title, explicitArabic, {
      kind: fractional ? "EXPLICIT_FRACTIONAL" : "EXPLICIT_ARABIC",
      number: fractional ? null : Number(label),
      label,
      sortOrderCandidate: Number(label),
      evidence: fractional ? "EXPLICIT_FRACTIONAL_KWON_MARKER" : "EXPLICIT_KWON_MARKER",
      confidence: "HIGH",
    }, workMarkers);
  }

  const explicitVolume = EXPLICIT_VOLUME.exec(title);
  if (explicitVolume) {
    const token = explicitVolume[1];
    const fractional = /^\d+\.\d+$/u.test(token);
    const number = /^\d+$/u.test(token) ? Number(token) : fractional ? null : romanToInteger(token);
    if (number !== null || fractional) {
      return result(raw, title, explicitVolume, {
        kind: fractional ? "EXPLICIT_FRACTIONAL_VOLUME" : /^\d+$/u.test(token) ? "EXPLICIT_VOLUME" : "EXPLICIT_ROMAN_VOLUME",
        number,
        label: token,
        sortOrderCandidate: fractional ? Number(token) : number,
        evidence: fractional ? "EXPLICIT_FRACTIONAL_VOLUME_MARKER" : "EXPLICIT_VOLUME_MARKER",
        confidence: "HIGH",
      }, workMarkers);
    }
  }

  const bareFractional = BARE_TRAILING_FRACTIONAL.exec(title);
  if (bareFractional) {
    return result(raw, title, bareFractional, {
      kind: "BARE_TRAILING_FRACTIONAL",
      number: null,
      label: bareFractional[1],
      sortOrderCandidate: Number(bareFractional[1]),
      evidence: "UNQUALIFIED_TRAILING_FRACTIONAL",
      confidence: "LOW",
    }, workMarkers);
  }

  const labeled = LABELED_VOLUME.exec(title);
  if (labeled) {
    return result(raw, title, labeled, {
      kind: "LABELED",
      number: null,
      label: labeled[1],
      sortOrderCandidate: null,
      evidence: "LABELED_PART_MARKER",
      confidence: "HIGH",
    }, workMarkers);
  }

  const bare = BARE_TRAILING_NUMBER.exec(title);
  if (bare) {
    return result(raw, title, bare, {
      kind: "BARE_TRAILING_NUMBER",
      number: Number(bare[1]),
      label: bare[1],
      sortOrderCandidate: Number(bare[1]),
      evidence: "UNQUALIFIED_TRAILING_NUMBER",
      confidence: "LOW",
    }, workMarkers);
  }

  return {
    rawTitle: raw,
    baseTitleCandidate: title,
    normalizedBaseTitle: normalizeBaseTitle(title),
    volumeCandidate: null,
    workMarkers,
  };
}

/**
 * Returns competing title/volume hypotheses without selecting a physical Volume.
 * @param {string} rawTitle
 */
export function extractVolumeHypotheses(rawTitle) {
  const parsed = parseTitle(rawTitle);
  const hypotheses = [{
    kind: "TITLE_AS_WORK",
    baseTitleCandidate: typeof rawTitle === "string" ? normalizeWhitespace(rawTitle) : "",
    volumeCandidate: null,
    evidence: "FULL_TITLE_MAY_BE_WORK",
  }];
  if (parsed.volumeCandidate) hypotheses.push({
    kind: "VOLUME_CANDIDATE",
    baseTitleCandidate: parsed.baseTitleCandidate,
    normalizedBaseTitle: parsed.normalizedBaseTitle,
    prefix: parsed.prefix,
    trailingText: parsed.trailingText,
    volumeCandidate: { ...parsed.volumeCandidate },
    evidence: parsed.volumeCandidate.evidence,
  });
  const title = typeof rawTitle === "string" ? normalizeWhitespace(rawTitle) : "";
  const bareLabel = BARE_TRAILING_LABEL.exec(title);
  if (bareLabel && !parsed.volumeCandidate) hypotheses.push({
    kind: "VOLUME_CANDIDATE",
    baseTitleCandidate: title.slice(0, bareLabel.index).trim(),
    normalizedBaseTitle: normalizeBaseTitle(title.slice(0, bareLabel.index).trim()),
    volumeCandidate: {
      kind: "BARE_TRAILING_LABEL", number: null, label: bareLabel[1], sortOrderCandidate: null,
      evidence: "UNQUALIFIED_TRAILING_LABEL", confidence: "LOW",
    },
    evidence: "UNQUALIFIED_TRAILING_LABEL",
  });
  const alpha = BARE_TRAILING_ALPHANUMERIC.exec(title);
  if (alpha && !parsed.volumeCandidate && !bareLabel) hypotheses.push({
    kind: "VOLUME_CANDIDATE",
    baseTitleCandidate: title.slice(0, alpha.index).trim(),
    normalizedBaseTitle: normalizeBaseTitle(title.slice(0, alpha.index).trim()),
    volumeCandidate: {
      kind: "BARE_TRAILING_ALPHANUMERIC", number: null, label: alpha[1], sortOrderCandidate: null,
      evidence: "UNQUALIFIED_TRAILING_ALPHANUMERIC", confidence: "LOW",
    },
    evidence: "UNQUALIFIED_TRAILING_ALPHANUMERIC",
  });
  return hypotheses;
}

function result(rawTitle, title, match, volumeCandidate, workMarkers) {
  const prefix = title.slice(0, match.index).trim().replace(/[-–—:]\s*$/u, "").trim();
  const suffix = title.slice(match.index + match[0].length).trim().replace(/^[-–—:]\s*/u, "").trim();
  const baseTitleCandidate = prefix || suffix || title;
  return {
    rawTitle,
    baseTitleCandidate,
    normalizedBaseTitle: normalizeBaseTitle(baseTitleCandidate),
    volumeCandidate,
    workMarkers,
    prefix,
    trailingText: suffix,
  };
}

function normalizeBaseTitle(value) {
  return normalizeWhitespace(value).normalize("NFKC").toLocaleLowerCase("ko-KR");
}

function normalizeWhitespace(value) {
  return value.replace(/\s+/gu, " ").trim();
}

function romanToInteger(value) {
  const roman = value.toUpperCase();
  if (!/^(?=[IVXLCDM]+$)M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/u.test(roman)) return null;
  const values = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let total = 0;
  for (let index = 0; index < roman.length; index += 1) {
    const current = values[roman[index]];
    const next = values[roman[index + 1]] || 0;
    total += current < next ? -current : current;
  }
  return total;
}
