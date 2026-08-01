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
  assert.equal((await response.json()).error, "server_not_configured");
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
    { title: "박스 안의 만화 1", author: "작가", publisher: "출판사", categoryName: "국내도서>만화", isbn13: "7111111111111" },
    { title: "박스 안의 만화 1~5권 박스셋", author: "작가", publisher: "출판사", categoryName: "국내도서>만화", isbn13: "7222222222222" },
    { title: "스파이 패밀리 1 아크릴 스탠드 동봉판", author: "엔도 타츠야", publisher: "학산문화사", categoryName: "국내도서>만화", isbn13: "7333333333333" },
    { title: "스파이 패밀리 직소 퍼즐", author: "", publisher: "", categoryName: "퍼즐/컬러링", isbn13: "7444444444444" },
    { title: "스파이 패밀리 1", author: "엔도 타츠야", publisher: "학산문화사", categoryName: "국내도서>만화", isbn13: "7555555555555" },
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
    { title: "별의 노벨라이트", author: "작가", publisher: "출판사", categoryName: "국내도서>소설", isbn13: "8111111111111" },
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
    { title: "별빛 탐정 1 - 사라진 시계", author: "김작가", publisher: "한빛출판", categoryName: "국내도서>만화", isbn13: "9111111111111" },
    { title: "별빛 탐정 2 - 붉은 편지", author: "김작가", publisher: "한빛출판", categoryName: "국내도서>만화", isbn13: "9222222222222" },
    { title: "별빛 탐정 3 마지막 약속", author: "김작가", publisher: "한빛출판", categoryName: "국내도서>만화", isbn13: "9333333333333" },
    { title: "별빛 탐정 2024", author: "다른 작가", publisher: "다른 출판사", categoryName: "국내도서>만화", isbn13: "9444444444444" },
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
    { title: "우주 식당 제1권 시작", author: "박작가", publisher: "은하출판", categoryName: "국내도서>만화", isbn13: "9555555555555" },
    { title: "우주 식당 제2권 재회", author: "박작가", publisher: "은하출판", categoryName: "국내도서>만화", isbn13: "9666666666666" },
    { title: "우주 식당 3권 - 귀환", author: "박작가", publisher: "은하출판", categoryName: "국내도서>만화", isbn13: "9777777777777" },
  ] }), { headers: { "content-type": "application/json" } });
  try {
    const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=우주%20식당&type=Title"), { ALADIN_TTB_KEY: "test" });
    const body = await response.json();
    assert.deepEqual(body.items.map((item) => item.volumeNumber), [1, 2, 3]);
    assert.equal(new Set(body.items.map((item) => item.seriesTitle)).size, 1);
  } finally { globalThis.fetch = originalFetch; }
});
