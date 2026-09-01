import test from "node:test";
import assert from "node:assert/strict";
import { classifyEdition, EditionClassification } from "../src/domain/edition-classifier.js";
import { parseTitle } from "../src/domain/title-parser.js";
import { canonicalizeIsbn, isbn10ToIsbn13, isValidIsbn10, isValidIsbn13, normalizeIsbn } from "../src/domain/isbn.js";

test("parses bare trailing numbers as low-confidence candidates", () => {
  const parsed = parseTitle("가상 모험 7");
  assert.equal(parsed.baseTitleCandidate, "가상 모험");
  assert.deepEqual(parsed.volumeCandidate, {
    kind: "BARE_TRAILING_NUMBER", number: 7, label: "7", sortOrderCandidate: 7,
    evidence: "UNQUALIFIED_TRAILING_NUMBER", confidence: "LOW",
  });
});

test("parses explicit Korean and Vol. volume markers including zero", () => {
  assert.equal(parseTitle("가상 모험 제7권").volumeCandidate.number, 7);
  assert.equal(parseTitle("가상 모험 7권").volumeCandidate.confidence, "HIGH");
  assert.equal(parseTitle("가상 모험 Vol. 7").volumeCandidate.kind, "EXPLICIT_VOLUME");
  assert.equal(parseTitle("가상 모험 0권").volumeCandidate.number, 0);
  assert.equal(parseTitle("가상 모험 Vol. 0").volumeCandidate.number, 0);
});

test("parses explicit and bare fractional volume candidates without using volumeNumber", () => {
  const explicit = parseTitle("가상 모험 7.5권").volumeCandidate;
  assert.equal(explicit.kind, "EXPLICIT_FRACTIONAL");
  assert.equal(explicit.number, null);
  assert.equal(explicit.label, "7.5");
  assert.equal(explicit.sortOrderCandidate, 7.5);
  const vol = parseTitle("가상 모험 Vol. 10.5").volumeCandidate;
  assert.equal(vol.kind, "EXPLICIT_FRACTIONAL_VOLUME");
  assert.equal(vol.number, null);
  const bare = parseTitle("가상 모험 2.5").volumeCandidate;
  assert.equal(bare.kind, "BARE_TRAILING_FRACTIONAL");
  assert.equal(bare.confidence, "LOW");
});

test("preserves named parts as labels without inventing numeric volumes", () => {
  for (const [title, label] of [["가상 서사 상권", "상권"], ["가상 서사 중권", "중권"], ["가상 서사 하권", "하권"], ["가상 서사 전편", "전편"], ["가상 서사 후편", "후편"]]) {
    const candidate = parseTitle(title).volumeCandidate;
    assert.equal(candidate.kind, "LABELED");
    assert.equal(candidate.label, label);
    assert.equal(candidate.number, null);
  }
});

test("does not infer a standalone Roman numeral but accepts an explicit Roman volume", () => {
  assert.equal(parseTitle("가상 연대기 II").volumeCandidate, null);
  const explicit = parseTitle("가상 연대기 Vol. II").volumeCandidate;
  assert.equal(explicit.kind, "EXPLICIT_ROMAN_VOLUME");
  assert.equal(explicit.number, 2);
});

test("does not damage numbers that belong to the work title", () => {
  for (const title of ["86 -에이티식스-", "5등분의 신부", "3월의 기록", "2.5차원의 유혹"]) {
    const parsed = parseTitle(title);
    assert.equal(parsed.baseTitleCandidate, title);
    assert.equal(parsed.volumeCandidate, null);
  }
});

test("does not infer standalone status when no volume evidence exists", () => {
  const parsed = parseTitle("가상 단편집");
  assert.equal(parsed.volumeCandidate, null);
  assert.equal(Object.hasOwn(parsed, "standalone"), false);
});

test("classifies ordinary and non-standard editions", () => {
  assert.equal(classifyEdition({ title: "가상 모험 1권", category: "국내도서>만화" }).classification, EditionClassification.NORMAL);
  for (const marker of ["완전판", "애장판", "신장판", "개정판", "합본판", "문고판", "소장판", "컬러판", "디럭스판", "프리미엄판", "복각판", "특장판", "특별판", "한정판", "한정 에디션"]) {
    const result = classifyEdition(`가상 모험 ${marker}`);
    assert.equal(result.classification, EditionClassification.NON_STANDARD, marker);
    assert.equal(result.eligible, false, marker);
  }
  assert.equal(classifyEdition({ title: "가상 모험 1권", category: "국내도서>만화>특장판" }).classification, EditionClassification.NON_STANDARD);
});

test("returns UNKNOWN when title and category evidence are absent", () => {
  assert.deepEqual(classifyEdition({}), {
    classification: EditionClassification.UNKNOWN,
    eligible: false,
    reasons: ["MISSING_EDITION_EVIDENCE"],
  });
});

test("keeps first-print promotions eligible and separate from edition rejection", () => {
  for (const title of ["가상 모험 1권 초판", "가상 모험 1권 초판 한정 카드", "가상 모험 1권 초판 부록"]) {
    const result = classifyEdition(title);
    assert.equal(result.classification, EditionClassification.PROMOTIONAL_NORMAL);
    assert.equal(result.eligible, true);
  }
});

test("edition classifier does not take ownership of product filters", () => {
  const result = classifyEdition({ title: "가상 모험 세트", category: "굿즈 패키지" });
  assert.equal(result.classification, EditionClassification.NORMAL);
  assert.equal(result.eligible, true);
});

test("normalizes and validates ISBN checksums", () => {
  assert.equal(normalizeIsbn("0-306-40615-2"), "0306406152");
  assert.equal(isValidIsbn10("0-306-40615-2"), true);
  assert.equal(isValidIsbn13("978-0-306-40615-7"), true);
  assert.equal(isValidIsbn13("979-1-23456-789-6"), true);
  assert.equal(isValidIsbn10("0-306-40615-3"), false);
  assert.equal(isValidIsbn13("978-0-306-40615-8"), false);
});

test("rejects checksum-valid EAN-13 values outside the Bookland prefixes", () => {
  const generalEan13 = "4006381333931";
  assert.equal(isValidIsbn13(generalEan13), false);
  assert.equal(canonicalizeIsbn(generalEan13), null);
});

test("converts valid ISBN-10 to canonical ISBN-13 and rejects invalid input", () => {
  assert.equal(isbn10ToIsbn13("0-306-40615-2"), "9780306406157");
  assert.equal(canonicalizeIsbn("0-306-40615-2"), "9780306406157");
  assert.equal(canonicalizeIsbn("978-0-306-40615-7"), "9780306406157");
  assert.equal(isbn10ToIsbn13("0306406153"), null);
  assert.equal(canonicalizeIsbn("1234567890123"), null);
});
