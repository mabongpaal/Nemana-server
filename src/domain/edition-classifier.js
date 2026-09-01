export const EditionClassification = Object.freeze({
  NORMAL: "NORMAL",
  PROMOTIONAL_NORMAL: "PROMOTIONAL_NORMAL",
  NON_STANDARD: "NON_STANDARD",
  UNKNOWN: "UNKNOWN",
});

const NON_STANDARD_MARKERS = Object.freeze([
  ["완전판", /완전판/iu],
  ["애장판", /애장판/iu],
  ["신장판", /신장판/iu],
  ["개정판", /개정판/iu],
  ["합본판", /합본판/iu],
  ["문고판", /문고판/iu],
  ["소장판", /소장판/iu],
  ["컬러판", /(?:올\s*)?컬러판/iu],
  ["디럭스판", /디럭스\s*판/iu],
  ["프리미엄판", /프리미엄\s*판/iu],
  ["복각판", /복각판/iu],
  ["특장판", /특장판/iu],
  ["특별판", /특별판/iu],
  ["한정판", /(?:별도\s*)?한정판/iu],
  ["한정 에디션", /한정\s*에디션/iu],
]);

const PROMOTIONAL_MARKERS = Object.freeze([
  ["초판", /초판/iu],
  ["초판 한정 카드", /초판\s*한정\s*카드/iu],
  ["초판 부록", /초판\s*부록/iu],
]);

/**
 * Classifies edition wording only. Product eligibility such as box sets, goods,
 * or bundles remains the responsibility of the Publication/Product filter.
 *
 * @param {{title?: string, category?: string}|string} input
 * @param {string} [category]
 * @returns {{classification: string, eligible: boolean, reasons: string[]}}
 */
export function classifyEdition(input, category = "") {
  const title = typeof input === "string" ? input : input?.title;
  const categoryText = typeof input === "string" ? category : input?.category;
  const evidenceText = [title, categoryText]
    .filter((value) => typeof value === "string" && value.trim())
    .join(" ");

  if (!evidenceText) {
    return { classification: EditionClassification.UNKNOWN, eligible: false, reasons: ["MISSING_EDITION_EVIDENCE"] };
  }

  const nonStandard = matchingLabels(evidenceText, NON_STANDARD_MARKERS);
  if (nonStandard.length > 0) {
    return {
      classification: EditionClassification.NON_STANDARD,
      eligible: false,
      reasons: nonStandard.map((label) => `NON_STANDARD_MARKER:${label}`),
    };
  }

  const promotional = matchingLabels(evidenceText, PROMOTIONAL_MARKERS);
  if (promotional.length > 0) {
    return {
      classification: EditionClassification.PROMOTIONAL_NORMAL,
      eligible: true,
      reasons: promotional.map((label) => `PROMOTIONAL_MARKER:${label}`),
    };
  }

  return { classification: EditionClassification.NORMAL, eligible: true, reasons: ["NO_EDITION_MARKER"] };
}

function matchingLabels(value, markers) {
  return markers.filter(([, pattern]) => pattern.test(value)).map(([label]) => label);
}
