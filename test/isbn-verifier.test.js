import test from "node:test";
import assert from "node:assert/strict";
import { verifyIsbnCandidate, IsbnVerificationStatus } from "../src/domain/isbn-verifier.js";
import { SeriesAliasType, SeriesResolutionStatus } from "../src/domain/series-resolver.js";
import { VolumeKind } from "../src/domain/volume-resolver.js";
import { classifyPublicationProduct } from "../src/domain/publication-eligibility.js";

const ISBN = "9780306406157";
const OTHER_ISBN = "9791133440221";
const CATEGORY = "국내도서>만화/라이트노벨>본격장르만화";
const expectedSeries = {
  status: SeriesResolutionStatus.MATCH,
  seriesId: "ser_adventure",
  canonicalTitle: "가상 모험",
  contributors: ["가상 작가"],
  category: CATEGORY,
  publisher: "가상출판",
  aliases: [],
  knownVolumes: [],
};

function lookup(title = "가상 모험 7권", overrides = {}) {
  return { isbn13: ISBN, title, author: "가상 작가", publisher: "가상출판", category: CATEGORY, pubDate: "2025-01-02", cover: "https://example.test/cover.jpg", ...overrides };
}
function verify(overrides = {}) {
  return verifyIsbnCandidate({
    discoveredIsbn: ISBN,
    lookupItem: lookup(),
    expectedSeries,
    expectedVolume: { volumeKind: VolumeKind.NUMBERED, volumeNumber: 7, volumeLabel: "7" },
    ...overrides,
  });
}
function codes(values) { return values.map((value) => value.code); }

test("valid ISBN-13 and equivalent ISBN-10 use one canonical ISBN", () => {
  assert.equal(verify().status, IsbnVerificationStatus.VERIFIED);
  const isbn10 = verify({ discoveredIsbn: "0-306-40615-2" });
  assert.equal(isbn10.status, IsbnVerificationStatus.VERIFIED);
  assert.equal(isbn10.isbn13, ISBN);
});

test("invalid, non-Bookland, missing, and mismatched lookup ISBNs never verify", () => {
  assert.equal(verify({ discoveredIsbn: "9780306406158" }).status, IsbnVerificationStatus.REJECTED);
  assert.equal(verify({ discoveredIsbn: "4006381333931" }).status, IsbnVerificationStatus.REJECTED);
  assert.equal(verify({ lookupItem: null }).status, IsbnVerificationStatus.REJECTED);
  const mismatch = verify({ lookupItem: lookup(undefined, { isbn13: OTHER_ISBN }) });
  assert.equal(mismatch.status, IsbnVerificationStatus.CONFLICTED);
  assert.deepEqual(codes(mismatch.conflicts), ["LOOKUP_ISBN_MISMATCH"]);
});

test("VERIFIED output uses authoritative ItemLookup bibliographic metadata", () => {
  const result = verify();
  assert.deepEqual(result.item, {
    isbn13: ISBN, rawTitle: "가상 모험 7권", author: "가상 작가", publisher: "가상출판",
    category: CATEGORY, publishedAt: "2025-01-02", coverUrl: "https://example.test/cover.jpg",
  });
  assert.deepEqual(codes(result.evidence), [
    "ISBN_CHECKSUM_VALID", "LOOKUP_ISBN_MATCH", "PHYSICAL_BOOK_CONFIRMED",
    "CANONICAL_MANGA_SCOPE_CONFIRMED", "NORMAL_EDITION_CONFIRMED", "SERIES_IDENTITY_CONFIRMED", "VOLUME_IDENTITY_CONFIRMED",
  ]);
});

test("non-physical and non-book lookup products are rejected", () => {
  for (const [item, reason] of [
    [lookup(undefined, { category: `${CATEGORY}>전자책` }), "NON_PHYSICAL_PRODUCT"],
    [lookup("가상 모험 DVD", { category: "DVD/블루레이" }), "NON_PHYSICAL_PRODUCT"],
    [lookup("가상 모험 아크릴 스탠드", { category: "문구>굿즈" }), "NON_BOOK_PRODUCT"],
  ]) {
    const result = verify({ lookupItem: item });
    assert.equal(result.status, IsbnVerificationStatus.REJECTED);
    assert.equal(codes(result.reasons).includes(reason), true);
  }
});

test("only clean NORMAL editions proceed while promotions and non-standard editions reject", () => {
  assert.equal(verify().status, IsbnVerificationStatus.VERIFIED);
  for (const title of [
    "가상 모험 7권 초판", "가상 모험 7권 초판 부록", "가상 모험 7권 초판 한정 카드",
    "가상 모험 7권 초판 한정 카드 포함", "가상 모험 7권 초판 한정 엽서", "가상 모험 7권 초판 특전",
  ]) {
    const promotion = verify({ lookupItem: lookup(title) });
    assert.equal(promotion.status, IsbnVerificationStatus.REJECTED, title);
    assert.equal(codes(promotion.reasons).includes("NON_CANONICAL_PROMOTION"), true, title);
  }
  for (const marker of ["완전판", "애장판", "특장판", "한정판"]) {
    const result = verify({ lookupItem: lookup(`가상 모험 ${marker} 7권`) });
    assert.equal(result.status, IsbnVerificationStatus.REJECTED, marker);
    assert.equal(codes(result.reasons).includes("NON_STANDARD_EDITION"), true, marker);
  }
  const unknown = verify({ lookupItem: { isbn13: ISBN } });
  assert.equal(unknown.status, IsbnVerificationStatus.REJECTED);
  assert.equal(codes(unknown.reasons).includes("UNKNOWN_EDITION"), true);
});

test("lookup Series must resolve to the expected canonical Series", () => {
  assert.equal(verify().status, IsbnVerificationStatus.VERIFIED);
  const otherCandidate = {
    id: "ser_other", title: "다른 모험", contributors: ["가상 작가"], category: CATEGORY,
    publisher: "가상출판", knownVolumeNumbers: [7], aliases: [],
  };
  const mismatch = verify({
    lookupItem: lookup("다른 모험 7권"),
    expectedSeries: { ...expectedSeries, candidates: [otherCandidate] },
  });
  assert.equal(mismatch.status, IsbnVerificationStatus.CONFLICTED);
  assert.deepEqual(codes(mismatch.conflicts), ["SERIES_IDENTITY_MISMATCH"]);

  const unresolved = verify({ lookupItem: lookup("연관 검색 작품 7권") });
  assert.equal(unresolved.status, IsbnVerificationStatus.REJECTED);
  assert.equal(codes(unresolved.reasons).includes("SERIES_INSUFFICIENT_EVIDENCE"), true);

  const searchAliasOnly = verify({ expectedSeries: { ...expectedSeries, canonicalTitle: "다른 제목", aliases: [{ alias: "가상 모험", type: SeriesAliasType.SEARCH_ALIAS, confidence: 1 }] } });
  assert.equal(searchAliasOnly.status, IsbnVerificationStatus.REJECTED);
});

test("NEW_SERIES verification requires compatible lookup identity and a resolved Volume", () => {
  const newSeries = { status: SeriesResolutionStatus.NEW_SERIES, canonicalTitle: "가상 모험", aliases: [] };
  assert.equal(verify({ expectedSeries: newSeries }).status, IsbnVerificationStatus.VERIFIED);
  const contradiction = verify({ expectedSeries: newSeries, lookupItem: lookup("다른 모험 7권") });
  assert.equal(contradiction.status, IsbnVerificationStatus.REJECTED);
  assert.equal(codes(contradiction.reasons).includes("SERIES_INSUFFICIENT_EVIDENCE"), true);
});

test("P0 canonical manga scope rejects supplemental and reference books", () => {
  const newSeries = (title) => ({ status: SeriesResolutionStatus.NEW_SERIES, canonicalTitle: title, aliases: [] });
  for (const title of [
    "가상 모험 공식 팬북 1권", "가상 모험 가이드북 1권", "가상 모험 설정집 1권",
    "가상 모험 화집 1권", "가상 모험 일러스트집 1권", "가상 모험 아트북 1권",
  ]) {
    const result = verify({
      lookupItem: lookup(title), expectedSeries: newSeries(title.replace(/\s+1권$/u, "")),
      expectedVolume: { volumeKind: VolumeKind.NUMBERED, volumeNumber: 1, volumeLabel: "1" },
    });
    assert.equal(result.status, IsbnVerificationStatus.REJECTED, title);
    assert.equal(codes(result.reasons).includes("NON_CATALOG_BOOK_TYPE"), true, title);
  }
});

test("canonical category scope uses Series CategoryFamily semantics and rejects novels", () => {
  const novel = verify({ lookupItem: lookup(undefined, { category: "국내도서>만화/라이트노벨>라이트노벨" }) });
  assert.equal(novel.status, IsbnVerificationStatus.REJECTED);
  assert.equal(codes(novel.reasons).includes("NON_MANGA_CATEGORY"), true);
  assert.equal(verify().status, IsbnVerificationStatus.VERIFIED);
});

test("strict goods bundles reject separately from same-ISBN promotions", () => {
  for (const title of [
    "가상 모험 7권 + 카드", "가상 모험 7권 + 포토카드", "가상 모험 7권 + 엽서",
    "가상 모험 7권 + 스티커", "가상 모험 7권 + 아크릴 스탠드", "가상 모험 7권 + 키링",
    "가상 모험 7권 + 피규어", "가상 모험 7권 + 인형", "가상 모험 7권 + 포스터",
    "가상 모험 7권 + 캘린더", "가상 모험 7권 + 다이어리",
    "가상 모험 7권 아크릴 스탠드 세트",
  ]) {
    const result = verify({ lookupItem: lookup(title) });
    assert.equal(result.status, IsbnVerificationStatus.REJECTED, title);
    assert.equal(codes(result.reasons).includes("BUNDLED_GOODS_PRODUCT"), true, title);
  }
  for (const title of ["가상 모험 7권 초판 부록", "가상 모험 7권 초판 한정 카드"]) {
    const result = verify({ lookupItem: lookup(title) });
    assert.equal(result.status, IsbnVerificationStatus.REJECTED);
    assert.equal(codes(result.reasons).includes("NON_CANONICAL_PROMOTION"), true);
  }
});

test("strict plus-goods scope does not narrow generic publication eligibility", () => {
  for (const title of ["가상 모험 7권 + 포토카드", "가상 모험 7권 + 캘린더", "가상 모험 7권 플러스 다이어리"]) {
    const generic = classifyPublicationProduct({ title, category: CATEGORY });
    assert.equal(generic.eligible, true, title);
  }
});

test("canonical promotion wording rejects sales suffixes without narrowing generic eligibility", () => {
  for (const title of [
    "가상 모험 7권 특전 포함", "가상 모험 7권 부록 포함", "가상 모험 7권 한정 엽서",
    "가상 모험 7권 한정 카드", "가상 모험 7권 초회 특전", "가상 모험 7권 초회 한정",
    "가상 모험 7권 띠지 포함", "가상 모험 7권 + 특전",
  ]) {
    const result = verify({ lookupItem: lookup(title) });
    assert.equal(result.status, IsbnVerificationStatus.REJECTED, title);
    assert.equal(codes(result.reasons).includes("NON_CANONICAL_PROMOTION"), true, title);
    assert.equal(classifyPublicationProduct({ title, category: CATEGORY }).eligible, true, `generic: ${title}`);
  }
});

test("canonical promotion guard preserves clean explicit Volume forms", () => {
  for (const title of ["가상 모험 7권", "가상 모험 제7권", "가상 모험 Vol. 7"]) {
    const result = verify({ lookupItem: lookup(title) });
    assert.equal(result.status, IsbnVerificationStatus.VERIFIED, title);
    assert.equal(result.volumeResolution.volumeNumber, 7, title);
  }
});

test("canonical promotion wording is robust to Korean spacing and sales suffix compounds", () => {
  for (const title of [
    "가상 모험 7권 초회한정", "가상 모험 7권 초회 한정", "가상 모험 7권 한정특전",
    "가상 모험 7권 한정 특전", "가상 모험 7권 특전판", "가상 모험 7권 부록판",
    "가상 모험 7권 예약특전", "가상 모험 7권 구매특전",
  ]) {
    const result = verify({ lookupItem: lookup(title) });
    assert.equal(result.status, IsbnVerificationStatus.REJECTED, title);
    assert.equal(codes(result.reasons).includes("NON_CANONICAL_PROMOTION"), true, title);
    assert.equal(classifyPublicationProduct({ title, category: CATEGORY }).eligible, true, `generic: ${title}`);
  }
});

test("한정판 retains the existing non-standard edition meaning", () => {
  const result = verify({ lookupItem: lookup("가상 모험 7권 한정판") });
  assert.equal(result.status, IsbnVerificationStatus.REJECTED);
  assert.equal(codes(result.reasons).includes("NON_STANDARD_EDITION"), true);
});

test("Volume verification compares logical keys including labels, fractions, and zero", () => {
  assert.equal(verify().status, IsbnVerificationStatus.VERIFIED);
  const mismatch = verify({ expectedVolume: { volumeKind: VolumeKind.NUMBERED, volumeNumber: 8, volumeLabel: "8" } });
  assert.equal(mismatch.status, IsbnVerificationStatus.CONFLICTED);
  assert.deepEqual(codes(mismatch.conflicts), ["VOLUME_IDENTITY_MISMATCH"]);

  const labeled = verify({ lookupItem: lookup("가상 모험 상권"), expectedVolume: { volumeKind: VolumeKind.LABELED, volumeNumber: null, volumeLabel: "상" } });
  assert.equal(labeled.status, IsbnVerificationStatus.VERIFIED);
  const fractional = verify({ lookupItem: lookup("가상 모험 7.50권"), expectedVolume: { volumeKind: VolumeKind.FRACTIONAL, volumeNumber: null, volumeLabel: "7.5" } });
  assert.equal(fractional.status, IsbnVerificationStatus.VERIFIED);
  const zero = verify({ lookupItem: lookup("가상 모험 0권"), expectedVolume: { volumeKind: VolumeKind.NUMBERED, volumeNumber: 0, volumeLabel: "0" } });
  assert.equal(zero.status, IsbnVerificationStatus.VERIFIED);
  const unresolved = verify({ lookupItem: lookup("가상 모험") });
  assert.equal(unresolved.status, IsbnVerificationStatus.REJECTED);
  assert.equal(codes(unresolved.reasons).includes("VOLUME_UNRESOLVED"), true);
});
