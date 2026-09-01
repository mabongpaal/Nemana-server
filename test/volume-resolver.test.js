import test from "node:test";
import assert from "node:assert/strict";
import { resolveVolume, volumeKey, VolumeKind, VolumeResolutionStatus } from "../src/domain/volume-resolver.js";
import { SeriesAliasType, SeriesResolutionStatus } from "../src/domain/series-resolver.js";

const matched = (rawTitle, overrides = {}) => resolveVolume({
  rawTitle, seriesResolutionStatus: SeriesResolutionStatus.MATCH, seriesId: "ser_test",
  canonicalTitle: "가상 모험", identityAliases: [], knownVolumes: [], ...overrides,
});

test("confirms explicit integer, zero, Vol., and Roman volumes", () => {
  for (const [title, number, label] of [
    ["가상 모험 7권", 7, "7"], ["가상 모험 0권", 0, "0"],
    ["가상 모험 Vol. 7", 7, "7"], ["가상 모험 Volume 12", 12, "12"],
    ["가상 모험 Vol. II", 2, "II"],
  ]) {
    const result = matched(title);
    assert.equal(result.status, VolumeResolutionStatus.CONFIRMED, title);
    assert.equal(result.volumeKind, VolumeKind.NUMBERED, title);
    assert.equal(result.volumeNumber, number, title);
    assert.equal(result.volumeLabel, label, title);
    assert.equal(result.sortOrderCandidate, number, title);
  }
});

test("stores fractional volumes as labels with null volumeNumber", () => {
  for (const [title, label, sort] of [["가상 모험 7.5권", "7.5", 7.5], ["가상 모험 Vol. 10.5", "10.5", 10.5]]) {
    const result = matched(title);
    assert.equal(result.status, VolumeResolutionStatus.CONFIRMED, title);
    assert.equal(result.volumeKind, VolumeKind.FRACTIONAL, title);
    assert.equal(result.volumeNumber, null, title);
    assert.equal(result.volumeLabel, label, title);
    assert.equal(result.sortOrderCandidate, sort, title);
  }
});

test("keeps labeled parts non-numeric while providing stable sort candidates", () => {
  for (const [label, sort] of [["상권", 1], ["중권", 2], ["하권", 3], ["전편", 1], ["후편", 2]]) {
    const result = matched(`가상 모험 ${label}`);
    assert.equal(result.status, VolumeResolutionStatus.CONFIRMED, label);
    assert.equal(result.volumeKind, VolumeKind.LABELED, label);
    assert.equal(result.volumeNumber, null, label);
    assert.equal(result.volumeLabel, label, label);
    assert.equal(result.sortOrderCandidate, sort, label);
  }
});

test("full canonical titles ending in integers or fractions outrank bare suffix hypotheses", () => {
  const project17 = matched("PROJECT 17", { canonicalTitle: "PROJECT 17" });
  assert.equal(project17.status, VolumeResolutionStatus.UNRESOLVED);
  assert.equal(project17.conflicts[0].code, "FULL_TITLE_MATCHES_SERIES_IDENTITY");
  const project25 = matched("PROJECT 2.5", { canonicalTitle: "PROJECT 2.5" });
  assert.equal(project25.status, VolumeResolutionStatus.UNRESOLVED);
  assert.equal(project25.conflicts[0].code, "FULL_TITLE_MATCHES_SERIES_IDENTITY");
});

test("canonical title anchors can confirm a following bare integer", () => {
  const numberedProject = matched("PROJECT 17 4", { canonicalTitle: "PROJECT 17" });
  assert.equal(numberedProject.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(numberedProject.volumeNumber, 4);
  const ordinary = matched("가상 모험 7");
  assert.equal(ordinary.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(ordinary.volumeNumber, 7);
});

test("a single bare number cannot confirm a Volume for a new or unresolved Series", () => {
  const newSeries = resolveVolume({ rawTitle: "가상 모험 7", seriesResolutionStatus: SeriesResolutionStatus.NEW_SERIES });
  assert.equal(newSeries.status, VolumeResolutionStatus.UNRESOLVED);
  const unresolvedSeries = resolveVolume({ rawTitle: "가상 모험 7권", seriesResolutionStatus: SeriesResolutionStatus.UNRESOLVED });
  assert.equal(unresolvedSeries.status, VolumeResolutionStatus.UNRESOLVED);
  assert.equal(unresolvedSeries.conflicts[0].code, "SERIES_UNRESOLVED");
});

test("explicit volume evidence can confirm a Volume for NEW_SERIES", () => {
  const result = resolveVolume({ rawTitle: "가상 모험 1권", seriesResolutionStatus: SeriesResolutionStatus.NEW_SERIES });
  assert.equal(result.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(result.volumeNumber, 1);
});

test("numbers embedded in work titles are not inferred as physical Volumes", () => {
  for (const title of ["86 -에이티식스-", "5등분의 신부", "20세기 소년", "3월의 라이온", "2.5차원의 유혹"]) {
    const result = resolveVolume({ rawTitle: title, seriesResolutionStatus: SeriesResolutionStatus.UNRESOLVED });
    assert.equal(result.status, VolumeResolutionStatus.UNRESOLVED, title);
  }
});

test("fractional and Part titles remain Series identity while explicit suffixes resolve", () => {
  assert.equal(matched("가상 모험 Part 2", { canonicalTitle: "가상 모험 Part 2" }).status, VolumeResolutionStatus.UNRESOLVED);
  for (const structuralTitle of ["가상 모험 Part 2", "가상 모험 Season 2", "가상 모험 시즌 2", "가상 모험 2부"]) {
    assert.equal(matched(structuralTitle, { canonicalTitle: "가상 모험" }).status, VolumeResolutionStatus.UNRESOLVED, structuralTitle);
  }
  const partVolume = matched("가상 모험 Part 2 1권", { canonicalTitle: "가상 모험 Part 2" });
  assert.equal(partVolume.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(partVolume.volumeNumber, 1);
  const fractionalTitleVolume = matched("PROJECT 2.5 3권", { canonicalTitle: "PROJECT 2.5" });
  assert.equal(fractionalTitleVolume.volumeKind, VolumeKind.NUMBERED);
  assert.equal(fractionalTitleVolume.volumeNumber, 3);
});

test("canonical anchored parsing supports a number attached to structural titles", () => {
  const result = matched("가상 모험 외전1", { canonicalTitle: "가상 모험 외전" });
  assert.equal(result.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(result.volumeNumber, 1);
});

test("bare Roman and alphanumeric suffixes remain unresolved without a stable family", () => {
  for (const title of ["가상 모험 II", "가상 모험 A", "가상 모험 B", "가상 모험 SIDE-A"]) {
    assert.equal(matched(title).status, VolumeResolutionStatus.UNRESOLVED, title);
  }
});

test("a repeated known alphanumeric family can confirm a new label without numeric coercion", () => {
  const knownVolumes = [
    { id: "vol_A", volumeKind: "ALPHANUMERIC", volumeNumber: null, volumeLabel: "A" },
    { id: "vol_B", volumeKind: "ALPHANUMERIC", volumeNumber: null, volumeLabel: "B" },
  ];
  const result = matched("가상 모험 E", { knownVolumes });
  assert.equal(result.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(result.volumeKind, VolumeKind.ALPHANUMERIC);
  assert.equal(result.volumeNumber, null);
  assert.equal(result.volumeLabel, "E");
});

test("SEARCH_ALIAS cannot anchor a bare suffix while a trusted identity alias can", () => {
  const search = matched("별칭 작품 3", { identityAliases: [{ alias: "별칭 작품", confidence: 1, type: SeriesAliasType.SEARCH_ALIAS }] });
  assert.equal(search.status, VolumeResolutionStatus.UNRESOLVED);
  const identity = matched("별칭 작품 3", { identityAliases: [{ alias: "별칭 작품", confidence: 1, type: SeriesAliasType.IDENTITY_ALIAS }] });
  assert.equal(identity.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(identity.volumeNumber, 3);
});

test("returns an existing Volume ID for one logical match and CONFLICT for duplicates", () => {
  const one = matched("가상 모험 7권", { knownVolumes: [{ id: "vol_7", volumeKind: "NUMBERED", volumeNumber: 7, volumeLabel: "7", sortOrder: 7 }] });
  assert.equal(one.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(one.existingVolumeId, "vol_7");
  const duplicate = matched("가상 모험 7권", { knownVolumes: [
    { id: "vol_7a", volumeKind: "NUMBERED", volumeNumber: 7, volumeLabel: "7" },
    { id: "vol_7b", volumeKind: "NUMBERED", volumeNumber: 7, volumeLabel: "7권" },
  ] });
  assert.equal(duplicate.status, VolumeResolutionStatus.CONFLICT);
  assert.deepEqual(duplicate.conflicts[0].existingVolumeIds, ["vol_7a", "vol_7b"]);
});

test("volume keys are logical comparison helpers rather than IDs", () => {
  assert.equal(volumeKey({ volumeKind: "NUMBERED", volumeNumber: 7 }), "numbered:7");
  assert.equal(volumeKey({ volumeKind: "FRACTIONAL", volumeLabel: "7.50" }), "fractional:7.5");
  assert.equal(volumeKey({ volumeKind: "LABELED", volumeLabel: "상권" }), "labeled:상");
  assert.equal(volumeKey({ volumeKind: "ALPHANUMERIC", volumeLabel: "SIDE-A" }), "alphanumeric:side-a");
});

test("resolver does not mutate caller-supplied hypotheses", () => {
  const hypotheses = [{ kind: "VOLUME_CANDIDATE", baseTitleCandidate: "가상 모험", volumeCandidate: { kind: "BARE_TRAILING_NUMBER", number: 7, label: "7", confidence: "LOW" } }];
  const snapshot = structuredClone(hypotheses);
  matched("가상 모험 7", { hypotheses });
  assert.deepEqual(hypotheses, snapshot);
});

test("full trusted identity aliases outrank even explicit volume syntax", () => {
  const result = matched("가상 모험 1권", {
    identityAliases: [{ alias: "가상 모험 1권", confidence: 1, type: SeriesAliasType.IDENTITY_ALIAS }],
  });
  assert.equal(result.status, VolumeResolutionStatus.UNRESOLVED);
  assert.equal(result.conflicts[0].code, "FULL_TITLE_MATCHES_SERIES_IDENTITY");
  assert.equal(result.rejectedHypotheses.some((hypothesis) => hypothesis.kind === "VOLUME_CANDIDATE"), true);
});

test("generic attached numbers stay unresolved while spaced numbers and structural attached numbers resolve", () => {
  assert.equal(matched("PROJECT2", { canonicalTitle: "PROJECT" }).status, VolumeResolutionStatus.UNRESOLVED);
  const spaced = matched("PROJECT 2", { canonicalTitle: "PROJECT" });
  assert.equal(spaced.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(spaced.volumeNumber, 2);
  const structural = matched("가상 모험 외전1", { canonicalTitle: "가상 모험 외전" });
  assert.equal(structural.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(structural.volumeNumber, 1);
});

test("structural text after an explicit marker prevents main-Series Volume confirmation", () => {
  for (const marker of ["외전", "앤솔러지", "팬북", "소설판"]) {
    const result = matched(`가상 모험 1권 ${marker}`);
    assert.equal(result.status, VolumeResolutionStatus.UNRESOLVED, marker);
    assert.equal(result.conflicts[0].code, "STRUCTURAL_MARKER_AFTER_VOLUME", marker);
  }
});

test("promotional text after an explicit marker does not block Volume confirmation", () => {
  for (const suffix of ["- 초판", "초판 부록", "초판 한정 카드"]) {
    const result = matched(`가상 모험 1권 ${suffix}`);
    assert.equal(result.status, VolumeResolutionStatus.CONFIRMED, suffix);
    assert.equal(result.volumeNumber, 1, suffix);
  }
});

test("Series structure expressions after an explicit Volume remain unresolved", () => {
  for (const suffix of ["Part 2", "Part2", "Season 2", "시즌2", "제2부", "2부"]) {
    const result = matched(`가상 모험 1권 ${suffix}`);
    assert.equal(result.status, VolumeResolutionStatus.UNRESOLVED, suffix);
    assert.equal(result.conflicts[0].code, "STRUCTURAL_MARKER_AFTER_VOLUME", suffix);
  }
});

test("Series structure inside the canonical identity still permits a following physical Volume", () => {
  for (const [canonicalTitle, rawTitle, number] of [
    ["가상 모험 Part 2", "가상 모험 Part 2 1권", 1],
    ["가상 모험 시즌 2", "가상 모험 시즌 2 3권", 3],
  ]) {
    const result = matched(rawTitle, { canonicalTitle });
    assert.equal(result.status, VolumeResolutionStatus.CONFIRMED, rawTitle);
    assert.equal(result.volumeKind, VolumeKind.NUMBERED, rawTitle);
    assert.equal(result.volumeNumber, number, rawTitle);
  }
});

test("bare labels require an existing Series identity anchor", () => {
  const newSeries = resolveVolume({ rawTitle: "가상 모험 상", seriesResolutionStatus: SeriesResolutionStatus.NEW_SERIES });
  assert.equal(newSeries.status, VolumeResolutionStatus.UNRESOLVED);
  for (const [label, sort] of [["상", 1], ["하", 3]]) {
    const result = matched(`가상 모험 ${label}`);
    assert.equal(result.status, VolumeResolutionStatus.CONFIRMED, label);
    assert.equal(result.volumeKind, VolumeKind.LABELED, label);
    assert.equal(result.volumeNumber, null, label);
    assert.equal(result.volumeLabel, label, label);
    assert.equal(result.sortOrderCandidate, sort, label);
  }
});

test("labeled logical keys normalize bare and explicit Korean forms", () => {
  assert.equal(volumeKey({ volumeKind: "LABELED", volumeLabel: "상" }), volumeKey({ volumeKind: "LABELED", volumeLabel: "상권" }));
  assert.equal(volumeKey({ volumeKind: "LABELED", volumeLabel: "전" }), volumeKey({ volumeKind: "LABELED", volumeLabel: "전편" }));
  assert.equal(volumeKey({ volumeKind: "LABELED", volumeLabel: "상권" }), "labeled:상");
});

test("confirmed bare hypotheses record TITLE_AS_WORK as rejected without mutating inputs", () => {
  const hypotheses = [
    { kind: "TITLE_AS_WORK", baseTitleCandidate: "가상 모험 2", volumeCandidate: null, evidence: "FULL_TITLE_MAY_BE_WORK" },
    { kind: "VOLUME_CANDIDATE", baseTitleCandidate: "가상 모험", volumeCandidate: { kind: "BARE_TRAILING_NUMBER", number: 2, label: "2", confidence: "LOW" } },
  ];
  const snapshot = structuredClone(hypotheses);
  const result = matched("가상 모험 2", { hypotheses });
  assert.equal(result.status, VolumeResolutionStatus.CONFIRMED);
  assert.equal(result.rejectedHypotheses.some((hypothesis) => hypothesis.kind === "TITLE_AS_WORK"), true);
  assert.deepEqual(hypotheses, snapshot);
});
