import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

test("health endpoint works without a secret", async () => {
  const response = await worker.fetch(new Request("https://example.test/health"), {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).service, "nemana-api");
});

test("API endpoints require the server secret", async () => {
  const response = await worker.fetch(
    new Request("https://example.test/v1/books/search?q=test"),
    {},
  );
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "aladin_not_configured");
});

test("unsupported methods are rejected", async () => {
  const response = await worker.fetch(
    new Request("https://example.test/v1/books/search", { method: "POST" }),
    {},
  );
  assert.equal(response.status, 405);
});

test("invalid ISBN is rejected before calling upstream", async () => {
  const response = await worker.fetch(
    new Request("https://example.test/v1/books/isbn?isbn=123"),
    { ALADIN_TTB_KEY: "test-secret" },
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_isbn");
});

test("profile login reports missing server configuration", async () => {
  const response = await worker.fetch(new Request("https://example.test/v1/auth/google", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ idToken: "test" }) }), {});
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "auth_not_configured");
});

test("title search excludes author-only matches and requires sequence evidence for bare numbers", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 4, item: [
    { title: "장송의 프리렌 1", author: "야마다 카네히토", publisher: "학산", isbn13: "1111111111111" },
    { title: "야마다의 학급일지 1", author: "아오미 루이", publisher: "대원", isbn13: "2222222222222" },
    { title: "야마다의 학급일지 2", author: "아오미 루이", publisher: "대원", isbn13: "3333333333333" },
    { title: "프로젝트 2024", author: "다른 작가", publisher: "다른 출판사", isbn13: "4444444444444" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=야마다&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.deepEqual(body.items.map((item) => item.title), ["야마다의 학급일지 1", "야마다의 학급일지 2"]);
    assert.equal(body.items[0].volumeNumber, 1);
    assert.equal(body.items[0].volumeConfidence, "medium");
    assert.equal(body.items[0].standalone, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("numbered gaps, named parts, and editions are classified without splitting the series", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 7, item: [
    { title: "테스트 시리즈 1", author: "작가", publisher: "출판사", isbn13: "5111111111111" },
    { title: "테스트 시리즈 3", author: "작가 (지은이)", publisher: "출판사", isbn13: "5222222222222" },
    { title: "테스트 시리즈 4", author: "작가", publisher: "출판사", isbn13: "5333333333333" },
    { title: "테스트 시리즈 완전판 1권", author: "작가", publisher: "출판사", isbn13: "5444444444444" },
    { title: "테스트 시리즈 완전판 2권", author: "작가", publisher: "출판사", isbn13: "5555555555555" },
    { title: "테스트 시리즈 상", author: "작가", publisher: "출판사", isbn13: "5666666666666" },
    { title: "테스트 시리즈 하", author: "작가", publisher: "출판사", isbn13: "5777777777777" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=테스트%20시리즈&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.equal(body.items.every((item) => item.seriesTitle === "테스트 시리즈"), true);
    assert.deepEqual(body.items.slice(0, 3).map((item) => item.volumeNumber), [1, 3, 4]);
    assert.equal(body.items[3].editionName, "완전판");
    assert.deepEqual(body.items.slice(5).map((item) => item.volumeNumber), [1, 2]);
  } finally { globalThis.fetch = originalFetch; }
});

test("publisher imprints are removed after preserving publisher metadata", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 3, item: [
    { title: "던전밥 1 - S코믹스", author: "쿠이 료코", publisher: "소미미디어", pubDate: "2015-12-30", isbn13: "6111111111111" },
    { title: "던전밥 2 - S코믹스", author: "쿠이 료코", publisher: "소미미디어", pubDate: "2016-06-30", isbn13: "6222222222222" },
    { title: "던전밥 3 - S코믹스", author: "쿠이 료코", publisher: "소미미디어", pubDate: "2016-12-29", isbn13: "6333333333333" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=던전밥&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.deepEqual(body.items.map((item) => item.seriesTitle), ["던전밥", "던전밥", "던전밥"]);
    assert.deepEqual(body.items.map((item) => item.volumeNumber), [1, 2, 3]);
    assert.equal(body.items[0].imprint, "S코믹스");
    assert.equal(body.items[0].publisher, "소미미디어");
    assert.equal(body.items[0].publishedAt, "2015-12-30");
  } finally { globalThis.fetch = originalFetch; }
});

test("context filters compound goods but preserves title words", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 5, item: [
    { title: "박스 안의 만화 1", author: "작가", publisher: "출판사", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "7111111111111" },
    { title: "박스 안의 만화 1~5권 박스셋", author: "작가", publisher: "출판사", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "7222222222222" },
    { title: "스파이 패밀리 1 아크릴 스탠드 동봉판", author: "엔도 타츠야", publisher: "학산문화사", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "7333333333333" },
    { title: "스파이 패밀리 직소 퍼즐", author: "", publisher: "", categoryName: "퍼즐/컬러링", isbn13: "7444444444444" },
    { title: "스파이 패밀리 1", author: "엔도 타츠야", publisher: "학산문화사", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "7555555555555" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=만화&type=Keyword"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.deepEqual(body.items.map((item) => item.title), ["박스 안의 만화 1", "스파이 패밀리 1"]);
  } finally { globalThis.fetch = originalFetch; }
});

test("unknown volumes stay unknown and author-created Novelite names are preserved", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 1, item: [
    { title: "별의 노벨라이트", author: "작가", publisher: "출판사", categoryName: "국내도서>만화/라이트노벨>라이트노벨", isbn13: "8111111111111" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=노벨라이트&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.equal(body.items[0].seriesTitle, "별의 노벨라이트");
    assert.equal(body.items[0].volumeNumber, 0);
    assert.equal(body.items[0].volumeConfidence, "unknown");
  } finally { globalThis.fetch = originalFetch; }
});

test("frequency boundary keeps subtitles together while assigning distinct volumes", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 4, item: [
    { title: "별빛 탐정 1 - 사라진 시계", author: "김작가", publisher: "한빛출판", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9111111111111" },
    { title: "별빛 탐정 2 - 붉은 편지", author: "김작가", publisher: "한빛출판", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9222222222222" },
    { title: "별빛 탐정 3 마지막 약속", author: "김작가", publisher: "한빛출판", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9333333333333" },
    { title: "별빛 탐정 2024", author: "다른 작가", publisher: "다른 출판사", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9444444444444" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=별빛%20탐정&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.deepEqual(body.items.slice(0, 3).map((item) => item.seriesTitle), ["별빛 탐정", "별빛 탐정", "별빛 탐정"]);
    assert.deepEqual(body.items.slice(0, 3).map((item) => item.volumeNumber), [1, 2, 3]);
    assert.deepEqual(body.items.slice(0, 3).map((item) => item.subtitle), ["사라진 시계", "붉은 편지", "마지막 약속"]);
    assert.equal(body.items[3].volumeNumber, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("explicit volume markers never collapse every book to volume one", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 3, item: [
    { title: "우주 식당 제1권 시작", author: "박작가", publisher: "은하출판", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9555555555555" },
    { title: "우주 식당 제2권 재회", author: "박작가", publisher: "은하출판", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9666666666666" },
    { title: "우주 식당 3권 - 귀환", author: "박작가", publisher: "은하출판", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9777777777777" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=우주%20식당&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.deepEqual(body.items.map((item) => item.volumeNumber), [1, 2, 3]);
    assert.equal(new Set(body.items.map((item) => item.seriesTitle)).size, 1);
  } finally { globalThis.fetch = originalFetch; }
});

test("search keeps only the physical manga and light-novel catalog root", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 3, item: [
    { title: "아르테 21", author: "오쿠보 케이", publisher: "대원씨아이", categoryName: "국내도서>만화/라이트노벨>본격장르만화>드라마", isbn13: "9780000000001" },
    { title: "아르테미스", author: "앤디 위어", publisher: "RHK", categoryName: "국내도서>소설/시/희곡>과학소설", isbn13: "9780000000002" },
    { title: "아르테 포베라", author: "로버트 럼리", publisher: "열화당", categoryName: "국내도서>예술/대중문화>미술", isbn13: "9780000000003" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=아르테&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.deepEqual(body.items.map((item) => item.title), ["아르테 21"]);
    assert.equal(body.pageSize, 50);
  } finally { globalThis.fetch = originalFetch; }
});

test("a syllable inside a subtitle is not treated as a named volume marker", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 1, item: [
    { title: "신화 2 : 뇌과학을 중심으로 읽기", author: "작가", publisher: "출판사", categoryName: "국내도서>만화/라이트노벨>교양만화", isbn13: "9780000000010" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=신화&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.notEqual(body.items[0].volumeEvidence, "named-volume-marker");
  } finally { globalThis.fetch = originalFetch; }
});

test("series context resolves a single old volume without a title-specific exception", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 1, item: [
    { title: "아르테 3", author: "오쿠보 케이 (지은이)", publisher: "대원씨아이(만화)", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9791133440221" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const url = "https://example.test/v1/books/search?q=아르테%203&type=Title&series=아르테&volume=3&author=오쿠보%20케이&publisher=대원씨아이(만화)&edition=일반판";
    const response = await worker.fetch(new Request(url), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.equal(body.items[0].seriesTitle, "아르테");
    assert.equal(body.items[0].volumeNumber, 3);
    assert.equal(body.items[0].volumeEvidence, "series-context-title-number");
    assert.equal(body.items[0].standalone, false);
  } finally { globalThis.fetch = originalFetch; }
});

test("series context rejects a same-title candidate from another publisher", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 1, item: [
    { title: "아르테 3", author: "오쿠보 케이 (지은이)", publisher: "다른출판사", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9780000000099" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const url = "https://example.test/v1/books/search?q=아르테%203&type=Title&series=아르테&volume=3&author=오쿠보%20케이&publisher=대원씨아이(만화)&edition=일반판";
    const response = await worker.fetch(new Request(url), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.equal(body.items[0].volumeNumber, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("series detail uses only Aladin search variants and ISBN verification", async () => {
  const originalFetch = globalThis.fetch;
  const urls = [];
  globalThis.fetch = async (request) => {
    urls.push(String(request));
    return new Response(JSON.stringify({ totalResults: 1, item: [
      { title: "아르테 21", author: "오쿠보 케이", publisher: "대원씨아이", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9791142343780", cover: "https://example.test/cover.jpg" },
    ] }), { headers: { "content-type": "application/json" } });
  };
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/series?q=아르테%2021&type=Title&series=아르테&volume=21"), { ALADIN_TTB_KEY: "aladin-secret" });
    const body = await response.json();
    assert.equal(body.items[0].verificationStatus, "aladin-verified");
    assert.equal(urls.every((url) => url.includes("aladin.co.kr")), true);
    assert.equal(urls.some((url) => url.includes("Query=%EC%95%84%EB%A5%B4%ED%85%8C+21%EA%B6%8C")), true);
    assert.equal(urls.some((url) => url.includes("ItemLookUp.aspx")), true);
  } finally { globalThis.fetch = originalFetch; }
});

test("records with publisher legal suffixes are excluded instead of merged", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 1, item: [
    { title: "아르테 5", author: "오쿠보 케이 (지은이)", publisher: "대원씨아이(주)", categoryName: "국내도서>만화/라이트노벨>본격장르만화", isbn13: "9791133482160" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=아르테&type=Title"), { ALADIN_TTB_KEY: "aladin-secret" });
    const body = await response.json();
    assert.equal(body.items.length, 0);
  } finally { globalThis.fetch = originalFetch; }
});

test("all common publisher legal qualifier variants are excluded", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ totalResults: 4, item: [
    { title: "Sample 1", author: "Author", publisher: "Clean Publisher", categoryName: "\uAD6D\uB0B4\uB3C4\uC11C>\uB9CC\uD654/\uB77C\uC774\uD2B8\uB178\uBCA8>\uB9CC\uD654", isbn13: "9791111111111" },
    { title: "Sample 2", author: "Author", publisher: "Clean Publisher(\uC8FC)", categoryName: "\uAD6D\uB0B4\uB3C4\uC11C>\uB9CC\uD654/\uB77C\uC774\uD2B8\uB178\uBCA8>\uB9CC\uD654", isbn13: "9791111111112" },
    { title: "Sample 3", author: "Author", publisher: "(\uC8FC)Clean Publisher", categoryName: "\uAD6D\uB0B4\uB3C4\uC11C>\uB9CC\uD654/\uB77C\uC774\uD2B8\uB178\uBCA8>\uB9CC\uD654", isbn13: "9791111111113" },
    { title: "Sample 4", author: "Author", publisher: "Clean Publisher \uC8FC\uC2DD\uD68C\uC0AC", categoryName: "\uAD6D\uB0B4\uB3C4\uC11C>\uB9CC\uD654/\uB77C\uC774\uD2B8\uB178\uBCA8>\uB9CC\uD654", isbn13: "9791111111114" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=Sample&type=Title"), { ALADIN_TTB_KEY: "aladin-secret" });
    const body = await response.json();
    assert.deepEqual(body.items.map((item) => item.isbn13), ["9791111111111"]);
  } finally { globalThis.fetch = originalFetch; }
});

test("franchise source preview returns work candidates without images", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html><body><h2>\uB4F1\uC7A5 \uC791\uD488</h2><a href='/w/Original'>Original Manga</a><a href='/w/SpinOff'>Spin-off Novel</a><img src='https://example.test/cover.jpg'></body></html>", { headers: { "content-type": "text/html" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/admin/franchise-source", {
      method: "POST", headers: { "content-type": "application/json", "x-nemana-admin-secret": "admin-secret" },
      body: JSON.stringify({ franchiseTitle: "Sample Franchise", url: "https://namu.wiki/w/Sample" }),
    }), { DB: {}, NEMANA_ADMIN_SECRET: "admin-secret" });
    const body = await response.json();
    assert.equal(body.status, "confirmation_required");
    assert.equal(Array.isArray(body.observedWorkTitles), true);
    assert.equal(JSON.stringify(body).includes("cover.jpg"), false);
  } finally { globalThis.fetch = originalFetch; }
});

test("release source preview extracts volume candidates without copying page content", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response("<html><body><h2>대한민국 발매 현황</h2><table><tr><td>1권</td><td>2권</td><td>21권</td></tr></table><img src='https://example.test/cover.jpg'></body></html>", { headers: { "content-type": "text/html" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/admin/series-source", {
      method: "POST", headers: { "content-type": "application/json", "x-nemana-admin-secret": "admin-secret" },
      body: JSON.stringify({ seriesTitle: "아르테", url: "https://namu.wiki/w/%EC%95%84%EB%A5%B4%ED%85%8C" }),
    }), { DB: {}, NEMANA_ADMIN_SECRET: "admin-secret" });
    const body = await response.json();
    assert.equal(body.status, "confirmation_required");
    assert.deepEqual(body.observedVolumes, [1, 2, 21]);
    assert.equal(JSON.stringify(body).includes("cover.jpg"), false);
  } finally { globalThis.fetch = originalFetch; }
});

test("release source endpoint rejects non-NamuWiki URLs", async () => {
  const response = await worker.fetch(new Request("https://example.test/v1/admin/series-source", {
    method: "POST", headers: { "content-type": "application/json", "x-nemana-admin-secret": "admin-secret" },
    body: JSON.stringify({ seriesTitle: "아르테", url: "https://example.com/private" }),
  }), { DB: {}, NEMANA_ADMIN_SECRET: "admin-secret" });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "source_not_allowed");
});

test("health reports release hint readiness without exposing the admin secret", async () => {
  const response = await worker.fetch(new Request("https://example.test/health"), { DB: {}, NEMANA_ADMIN_SECRET: "never-return-this" });
  const body = await response.json();
  assert.equal(body.releaseHints, true);
  assert.equal(JSON.stringify(body).includes("never-return-this"), false);
});
