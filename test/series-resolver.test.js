import test from "node:test";
import assert from "node:assert/strict";
import { CategoryFamily, deriveCategoryFamily, deriveSeriesMarkers, normalizeContributorTokens, normalizeSeriesTitle, resolveSeries, SeriesAliasType, SeriesResolutionStatus, TRUSTED_IDENTITY_ALIAS_CONFIDENCE } from "../src/domain/series-resolver.js";

const candidate = (overrides = {}) => ({
  id: "ser_main", title: "가상 모험", normalizedTitle: normalizeSeriesTitle("가상 모험"),
  authorDisplay: "작가 A", category: "만화", publisher: "출판사 A", aliases: [], ...overrides,
});

test("normalization tolerates spacing, punctuation, and simple separators", () => {
  assert.equal(normalizeSeriesTitle("  가상   모험! "), normalizeSeriesTitle("가상 모험"));
  assert.equal(normalizeSeriesTitle("ALPHA×FAMILY"), normalizeSeriesTitle("alpha family"));
  const result = resolveSeries({ title: "가상·모험", contributors: "작가 A", category: "만화", candidates: [candidate()] });
  assert.equal(result.status, SeriesResolutionStatus.MATCH);
});

test("normalization preserves numbers and semantic words", () => {
  for (const title of ["86 -가상부제-", "5등분의 가상 신부", "2.5차원의 가상 유혹", "가상 Part", "가상 Re", "가상 시즌", "가상 제로"]) {
    const normalized = normalizeSeriesTitle(title);
    for (const number of title.match(/\d+(?:\.\d+)?/gu) ?? []) assert.equal(normalized.includes(number), true, title);
  }
  assert.notEqual(normalizeSeriesTitle("가상 모험"), normalizeSeriesTitle("가상 모험 외전"));
});

test("structural markers distinguish main, side story, and spin-off series", () => {
  assert.deepEqual(deriveSeriesMarkers("가상 모험"), []);
  assert.deepEqual(deriveSeriesMarkers("가상 모험 외전"), ["외전"]);
  assert.deepEqual(deriveSeriesMarkers("가상 모험 스핀오프"), ["스핀오프"]);
  const sideStory = resolveSeries({ title: "가상 모험", candidates: [candidate({ title: "가상 모험 외전", normalizedTitle: normalizeSeriesTitle("가상 모험"), authorDisplay: "" })] });
  assert.equal(sideStory.status, SeriesResolutionStatus.UNRESOLVED);
  assert.equal(sideStory.conflicts.some((value) => value.code === "STRUCTURAL_MARKER_CONFLICT"), true);
});

test("anthology and fanbook markers conflict with an unmarked canonical Series", () => {
  for (const markedTitle of ["가상 모험 앤솔러지", "가상 모험 공식 팬북"]) {
    const result = resolveSeries({
      title: "가상 모험",
      contributors: "작가 A",
      candidates: [candidate({ title: markedTitle, normalizedTitle: normalizeSeriesTitle("가상 모험") })],
    });
    assert.equal(result.status, SeriesResolutionStatus.UNRESOLVED, markedTitle);
    assert.equal(result.conflicts.some((value) => value.code === "STRUCTURAL_MARKER_CONFLICT"), true, markedTitle);
  }
});

test("structural markers recognize anthology spelling variants and attached numbering", () => {
  const cases = [
    ["가상 모험 앤솔러지", "앤솔러지"],
    ["가상 모험 앤솔로지", "앤솔러지"],
    ["가상 모험 외전1", "외전"],
    ["가상 모험 외전 1", "외전"],
    ["가상 모험 공식 팬북2", "팬북"],
    ["가상 모험 가이드북2", "가이드북"],
  ];
  for (const [title, marker] of cases) assert.equal(deriveSeriesMarkers(title).includes(marker), true, title);
});

test("numbered structural works do not match the main Series even through a trusted alias", () => {
  for (const markedTitle of ["가상 모험 앤솔로지2", "가상 모험 외전1", "가상 모험 공식 팬북2"]) {
    const result = resolveSeries({
      title: "가상 모험", contributors: "작가 A",
      candidates: [candidate({
        title: markedTitle, normalizedTitle: normalizeSeriesTitle(markedTitle),
        aliases: [{ alias: "가상 모험", normalizedAlias: "가상 모험", confidence: 1, type: SeriesAliasType.IDENTITY_ALIAS }],
      })],
    });
    assert.equal(result.status, SeriesResolutionStatus.UNRESOLVED, markedTitle);
    assert.equal(result.conflicts.some((value) => value.code === "STRUCTURAL_MARKER_CONFLICT"), true, markedTitle);
  }
});

test("absence of a structural marker does not classify a work as MAIN", () => {
  const result = resolveSeries({ title: "독립적인 고유 작품명", candidates: [] });
  assert.equal(result.status, SeriesResolutionStatus.UNRESOLVED);
  assert.deepEqual(result.resolutionContext.markers, []);
  assert.equal(Object.hasOwn(result, "workType"), false);
});

test("category family blocks manga and novel conflicts", () => {
  assert.equal(deriveCategoryFamily("국내도서>만화/라이트노벨>본격장르만화"), CategoryFamily.MANGA);
  assert.equal(deriveCategoryFamily("라이트노벨"), CategoryFamily.NOVEL);
  const result = resolveSeries({ title: "가상 모험", category: "소설", candidates: [candidate({ category: "만화", authorDisplay: "" })] });
  assert.equal(result.status, SeriesResolutionStatus.UNRESOLVED);
  assert.equal(result.conflicts.some((value) => value.code === "CATEGORY_FAMILY_CONFLICT"), true);
});

test("contributor role variations still produce overlap", () => {
  assert.deepEqual(normalizeContributorTokens("작가 A (지은이)"), ["작가 a"]);
  assert.deepEqual(normalizeContributorTokens("작가 A (원작), 작가 B (그림)"), ["작가 a", "작가 b"]);
  const result = resolveSeries({ title: "가상 모험", contributors: "작가 A (원작), 작가 B (그림)", category: "만화", candidates: [candidate({ authorDisplay: "작가 A (지은이)" })] });
  assert.equal(result.status, SeriesResolutionStatus.MATCH);
  assert.equal(result.evidence.some((value) => value.code === "CONTRIBUTOR_OVERLAP"), true);
});

test("publisher mismatch alone does not reject an otherwise strong match", () => {
  const result = resolveSeries({ title: "가상 모험", contributors: "작가 A", category: "만화", publisher: "출판사 B", candidates: [candidate()] });
  assert.equal(result.status, SeriesResolutionStatus.MATCH);
});

test("clearly conflicting contributors prevent automatic match", () => {
  const result = resolveSeries({ title: "가상 모험", contributors: "작가 B", category: "만화", candidates: [candidate()] });
  assert.equal(result.status, SeriesResolutionStatus.UNRESOLVED);
  assert.equal(result.conflicts.some((value) => value.code === "CONTRIBUTOR_CONFLICT"), true);
});

test("an exact registered alias can match while fuzzy titles cannot", () => {
  const aliasMatch = resolveSeries({ title: "가상 모험담", contributors: "작가 A", candidates: [candidate({ aliases: ["가상 모험담"] })] });
  assert.equal(aliasMatch.status, SeriesResolutionStatus.MATCH);
  assert.equal(aliasMatch.evidence.some((value) => value.code === "EXACT_TRUSTED_IDENTITY_ALIAS"), true);
  const fuzzy = resolveSeries({ title: "가상 모험딤", candidates: [candidate()] });
  assert.equal(fuzzy.status, SeriesResolutionStatus.UNRESOLVED);
  assert.deepEqual(fuzzy.candidateSeriesIds, []);
});

test("exact title requires corroboration beyond identity equality", () => {
  const exactOnly = resolveSeries({ title: "가상 모험", candidates: [candidate()] });
  assert.equal(exactOnly.status, SeriesResolutionStatus.UNRESOLVED);
  assert.equal(exactOnly.conflicts.some((value) => value.code === "INSUFFICIENT_CORROBORATION"), true);

  const contributor = resolveSeries({ title: "가상 모험", contributors: "작가 A", candidates: [candidate()] });
  assert.equal(contributor.status, SeriesResolutionStatus.MATCH);

  const categoryOnly = resolveSeries({ title: "가상 모험", category: "만화", candidates: [candidate()] });
  assert.equal(categoryOnly.status, SeriesResolutionStatus.UNRESOLVED);

  const publisherOnly = resolveSeries({ title: "가상 모험", publisher: "출판사 A", candidates: [candidate()] });
  assert.equal(publisherOnly.status, SeriesResolutionStatus.UNRESOLVED);

  const composite = resolveSeries({ title: "가상 모험", category: "만화", publisher: "출판사 A", candidates: [candidate()] });
  assert.equal(composite.status, SeriesResolutionStatus.MATCH);
});

test("only trusted identity aliases participate in Series identity matching", () => {
  assert.equal(TRUSTED_IDENTITY_ALIAS_CONFIDENCE, 0.8);
  const trusted = resolveSeries({
    title: "가상 모험 별칭", contributors: "작가 A",
    candidates: [candidate({ aliases: [{ alias: "가상 모험 별칭", confidence: 0.9, type: SeriesAliasType.IDENTITY_ALIAS }] })],
  });
  assert.equal(trusted.status, SeriesResolutionStatus.MATCH);

  const lowConfidence = resolveSeries({
    title: "가상 모험 별칭", contributors: "작가 A",
    candidates: [candidate({ aliases: [{ alias: "가상 모험 별칭", confidence: 0.5, type: SeriesAliasType.IDENTITY_ALIAS }] })],
  });
  assert.equal(lowConfidence.status, SeriesResolutionStatus.UNRESOLVED);

  const searchAlias = resolveSeries({
    title: "연관 검색 작품명", contributors: "작가 A",
    candidates: [candidate({ aliases: [{ alias: "연관 검색 작품명", confidence: 1, type: SeriesAliasType.SEARCH_ALIAS }] })],
  });
  assert.equal(searchAlias.status, SeriesResolutionStatus.UNRESOLVED);
  assert.deepEqual(searchAlias.candidateSeriesIds, []);
});

test("equal top candidates remain unresolved instead of using query order", () => {
  const result = resolveSeries({ title: "가상 모험", candidates: [candidate({ id: "ser_A", authorDisplay: "" }), candidate({ id: "ser_B", authorDisplay: "" })] });
  assert.equal(result.status, SeriesResolutionStatus.UNRESOLVED);
  assert.equal(result.conflicts.some((value) => value.code === "AMBIGUOUS_TOP_CANDIDATES"), true);
});

test("a single bare trailing number is insufficient for NEW_SERIES", () => {
  const volumeCandidate = { kind: "BARE_TRAILING_NUMBER", number: 7, confidence: "LOW", evidence: "UNQUALIFIED_TRAILING_NUMBER" };
  const result = resolveSeries({ baseTitle: "가상 모험", volumeCandidate, candidates: [] });
  assert.equal(result.status, SeriesResolutionStatus.UNRESOLVED);
  assert.strictEqual(result.resolutionContext.volumeCandidate, volumeCandidate);
  assert.equal(volumeCandidate.confidence, "LOW");
});

test("explicit volume structure permits NEW_SERIES without issuing an ID", () => {
  const volumeCandidate = { kind: "EXPLICIT_ARABIC", number: 1, confidence: "HIGH" };
  const result = resolveSeries({ baseTitle: "가상 모험", volumeCandidate, candidates: [] });
  assert.equal(result.status, SeriesResolutionStatus.NEW_SERIES);
  assert.equal(result.seriesId, null);
});

test("multiple distinct observed volumes permit NEW_SERIES including volume zero", () => {
  const result = resolveSeries({
    baseTitle: "가상 모험", volumeCandidate: { kind: "BARE_TRAILING_NUMBER", number: 0, confidence: "LOW" },
    sequenceContext: { observedVolumeCandidates: [
      { baseTitle: "가상 모험", number: 0 }, { baseTitle: "가상·모험", number: 1 }, { baseTitle: "가상 모험", number: 2 },
    ] }, candidates: [],
  });
  assert.equal(result.status, SeriesResolutionStatus.NEW_SERIES);
  assert.equal(result.evidence.some((value) => value.code === "MULTI_VOLUME_SEQUENCE_OBSERVED" && value.distinctCount === 3), true);
  assert.equal(result.resolutionContext.volumeCandidate.number, 0);
});

test("sequence evidence excludes other titles and title-less volume numbers", () => {
  const volumeCandidate = { kind: "BARE_TRAILING_NUMBER", number: 1, confidence: "LOW" };
  const mixedTitles = resolveSeries({
    baseTitle: "가상 모험", volumeCandidate,
    sequenceContext: { observedVolumeCandidates: [
      { baseTitle: "가상 모험", number: 1 },
      { baseTitle: "다른 작품", number: 2 },
      { baseTitle: "또 다른 작품", number: 3 },
    ] }, candidates: [],
  });
  assert.equal(mixedTitles.status, SeriesResolutionStatus.UNRESOLVED);

  const titleLess = resolveSeries({
    baseTitle: "가상 모험", volumeCandidate,
    sequenceContext: { observedVolumeCandidates: [{ number: 0 }, { number: 1 }, { number: 2 }] }, candidates: [],
  });
  assert.equal(titleLess.status, SeriesResolutionStatus.UNRESOLVED);
});

test("known volume zero is supporting evidence for an existing Series without changing the candidate", () => {
  const volumeCandidate = { kind: "EXPLICIT_ARABIC", number: 0, confidence: "HIGH" };
  const result = resolveSeries({
    baseTitle: "가상 모험", volumeCandidate,
    candidates: [candidate({ knownVolumeNumbers: [0, 1] })],
  });
  assert.equal(result.status, SeriesResolutionStatus.MATCH);
  assert.equal(result.evidence.some((value) => value.code === "SERIES_SEQUENCE_CONTEXT"), true);
  assert.strictEqual(result.resolutionContext.volumeCandidate, volumeCandidate);
});
