import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";
import { normalizeSeriesTitle, resolveSeries, SeriesResolutionStatus } from "../src/domain/series-resolver.js";
import { CanonicalCatalogRepository } from "../src/repositories/canonical-catalog-repository.js";
import { getCanonicalSeriesDetail, searchCanonicalSeries } from "../src/services/canonical-series-query-service.js";
import { resolveCanonicalIsbn, resolveCanonicalIsbns } from "../src/services/canonical-isbn-query-service.js";

const NOW = "2026-08-29T00:00:00.000Z";
const CATEGORY = "국내도서>만화/라이트노벨>만화";
const ISBNS = ["9780306406157", "9780131103627", "9781861972712", "9783161484100", "9780201633610", "9780262033848"];

test("search ranks title and alias matches deterministically and normalizes punctuation", async () => {
  const context = database();
  await usableSeries(context, "ser_title", "가상 모험", ISBNS[0]);
  await usableSeries(context, "ser_identity", "다른 작품 A", ISBNS[1]);
  await context.repository.addSeriesAlias({ seriesId: "ser_identity", alias: "가상 모험", normalizedAlias: normalizeSeriesTitle("가상 모험"), confidence: 1, type: "IDENTITY_ALIAS" });
  await usableSeries(context, "ser_search", "다른 작품 B", ISBNS[2]);
  await context.repository.addSeriesAlias({ seriesId: "ser_search", alias: "가상 모험", normalizedAlias: normalizeSeriesTitle("가상 모험"), confidence: 1, type: "SEARCH_ALIAS" });
  await usableSeries(context, "ser_prefix", "가상 모험 외전", ISBNS[3]);
  await usableSeries(context, "ser_contains", "위대한 가상 모험 이야기", ISBNS[4]);

  const first = await searchCanonicalSeries({ query: "가상·모험!", page: 1, limit: 20 }, { repository: context.repository });
  const second = await searchCanonicalSeries({ query: "가상 더미".replace("더미", "모험"), page: 1, limit: 20 }, { repository: context.repository });
  assert.deepEqual(first.items.map((item) => item.seriesId), ["ser_title", "ser_identity", "ser_search", "ser_prefix", "ser_contains"]);
  assert.deepEqual(second.items.map((item) => item.seriesId), first.items.map((item) => item.seriesId));
  assert.equal(first.items[0].volumeCount, 1);
  assert.equal(Object.hasOwn(first.items[0], "identityKey"), false);
});

test("SEARCH_ALIAS discovers a Series without becoming S3 identity evidence", async () => {
  const context = database();
  await usableSeries(context, "ser_search_alias", "독립 작품", ISBNS[0]);
  await context.repository.addSeriesAlias({ seriesId: "ser_search_alias", alias: "연관 검색명", normalizedAlias: normalizeSeriesTitle("연관 검색명"), confidence: 1, type: "SEARCH_ALIAS" });
  const result = await searchCanonicalSeries({ query: "연관 검색명" }, { repository: context.repository });
  assert.deepEqual(result.items.map((item) => item.seriesId), ["ser_search_alias"]);

  const candidates = [{ id: "ser_search_alias", title: "독립 작품", normalizedTitle: normalizeSeriesTitle("독립 작품"), authorDisplay: "작가", aliases: await context.repository.listSeriesAliases("ser_search_alias") }];
  const identity = resolveSeries({ title: "연관 검색명", contributors: "작가", candidates });
  assert.equal(identity.status, SeriesResolutionStatus.UNRESOLVED);
});

test("search deduplicates title/alias hits and resolves old Series IDs to one final Series", async () => {
  const context = database();
  await usableSeries(context, "ser_final", "최종 모험", ISBNS[0]);
  await context.repository.addSeriesAlias({ seriesId: "ser_final", alias: "최종 모험", normalizedAlias: normalizeSeriesTitle("최종 모험"), confidence: 1 });
  await context.repository.createSeries({ id: "ser_old", title: "옛 모험", normalizedTitle: normalizeSeriesTitle("옛 모험"), authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  await context.repository.addSeriesAlias({ seriesId: "ser_old", alias: "옛 별칭", normalizedAlias: normalizeSeriesTitle("옛 별칭"), confidence: 1, type: "SEARCH_ALIAS" });
  await context.repository.saveRedirect({ oldId: "ser_old", newId: "ser_final", entityType: "SERIES", reason: "merge", createdAt: NOW });
  const duplicate = await searchCanonicalSeries({ query: "최종 모험" }, { repository: context.repository });
  assert.deepEqual(duplicate.items.map((item) => item.seriesId), ["ser_final"]);
  const redirected = await searchCanonicalSeries({ query: "옛 별칭" }, { repository: context.repository });
  assert.deepEqual(redirected.items.map((item) => item.seriesId), ["ser_final"]);
});

test("search hides empty shells and Series without VERIFIED NORMAL Items", async () => {
  const context = database();
  await usableSeries(context, "ser_visible", "공통 검색 visible", ISBNS[0]);
  await context.repository.createSeries({ id: "ser_empty", title: "공통 검색 empty", normalizedTitle: normalizeSeriesTitle("공통 검색 empty"), authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  await context.repository.createSeries({ id: "ser_no_item", title: "공통 검색 no item", normalizedTitle: normalizeSeriesTitle("공통 검색 no item"), authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  await context.repository.createVolume({ id: "vol_no_item", seriesId: "ser_no_item", volumeKind: "NUMBERED", volumeNumber: 1, volumeLabel: "1", sortOrder: 1, verificationStatus: "VERIFIED", now: NOW });
  await context.repository.createSeries({ id: "ser_pending", title: "공통 검색 pending", normalizedTitle: normalizeSeriesTitle("공통 검색 pending"), authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  await context.repository.createVolume({ id: "vol_pending", seriesId: "ser_pending", volumeKind: "NUMBERED", volumeNumber: 1, volumeLabel: "1", sortOrder: 1, verificationStatus: "VERIFIED", now: NOW });
  await context.repository.createItem({ id: "item_pending", volumeId: "vol_pending", isbn13: ISBNS[1], rawTitle: "pending", editionClass: "NORMAL", verificationStatus: "PENDING", now: NOW });
  const result = await searchCanonicalSeries({ query: "공통 검색" }, { repository: context.repository });
  assert.deepEqual(result.items.map((item) => item.seriesId), ["ser_visible"]);
});

test("literal SQL wildcard queries do not broaden canonical search", async () => {
  const context = database();
  await usableSeries(context, "ser_percent", "100% 모험", ISBNS[0]);
  await usableSeries(context, "ser_plain", "일반 모험", ISBNS[1]);
  await usableSeries(context, "ser_backslash", "역슬래시\\모험", ISBNS[2]);
  context.db.boundStatements = [];
  const percent = await searchCanonicalSeries({ query: "%" }, { repository: context.repository });
  assert.deepEqual(percent.items.map((item) => item.seriesId), ["ser_percent"]);
  const underscoreNormalized = await searchCanonicalSeries({ query: "_" }, { repository: context.repository }).catch((error) => error);
  assert.equal(underscoreNormalized.code, "QUERY_REQUIRED");
  const backslash = await searchCanonicalSeries({ query: "\\" }, { repository: context.repository });
  assert.deepEqual(backslash.items.map((item) => item.seriesId), ["ser_backslash"]);
  const discoverySql = context.db.boundStatements.find((statement) => statement.sql.includes("matched_normalized"))?.sql ?? "";
  assert.equal(/\b(?:LIKE|GLOB)\b/iu.test(discoverySql), false);
  assert.equal(discoverySql.includes("instr("), true);
});

test("D1-safe instr search supports long Korean title and alias exact, prefix, and contains matches", async () => {
  const context = database();
  const longTitle = "아주긴한국어작품제목으로구성된가상의모험이야기와별들의기록을담은연대기";
  await usableSeries(context, "ser_long_title", longTitle, isbnFor(1400));
  const exact = await searchCanonicalSeries({ query: longTitle }, { repository: context.repository });
  assert.deepEqual(exact.items.map((item) => item.seriesId), ["ser_long_title"]);
  const prefix = await searchCanonicalSeries({ query: longTitle.slice(0, 20) }, { repository: context.repository });
  assert.equal(prefix.items[0].seriesId, "ser_long_title");
  const contains = await searchCanonicalSeries({ query: longTitle.slice(12, 32) }, { repository: context.repository });
  assert.equal(contains.items[0].seriesId, "ser_long_title");

  await usableSeries(context, "ser_long_identity", "긴 별칭 대상 A", isbnFor(1401));
  const identityAlias = "매우긴한국어아이덴티티별칭으로검색되는별도의가상작품이름";
  await context.repository.addSeriesAlias({ seriesId: "ser_long_identity", alias: identityAlias, normalizedAlias: normalizeSeriesTitle(identityAlias), confidence: 1, type: "IDENTITY_ALIAS" });
  await usableSeries(context, "ser_long_search", "긴 별칭 대상 B", isbnFor(1402));
  const searchAlias = "매우긴한국어서치별칭으로검색가능한또다른가상작품의연관이름";
  await context.repository.addSeriesAlias({ seriesId: "ser_long_search", alias: searchAlias, normalizedAlias: normalizeSeriesTitle(searchAlias), confidence: 1, type: "SEARCH_ALIAS" });
  assert.equal((await searchCanonicalSeries({ query: identityAlias }, { repository: context.repository })).items[0].seriesId, "ser_long_identity");
  assert.equal((await searchCanonicalSeries({ query: searchAlias }, { repository: context.repository })).items[0].seriesId, "ser_long_search");
});

test("search pagination defaults safely and enforces the maximum limit", async () => {
  const context = database();
  for (let index = 0; index < 4; index += 1) await usableSeries(context, `ser_page_${index}`, `페이지 작품 ${index}`, ISBNS[index]);
  const first = await searchCanonicalSeries({ query: "페이지 작품", page: 1, limit: 2 }, { repository: context.repository });
  const second = await searchCanonicalSeries({ query: "페이지 작품", page: 2, limit: 2 }, { repository: context.repository });
  assert.equal(first.items.length, 2);
  assert.equal(second.items.length, 2);
  assert.equal(new Set([...first.items, ...second.items].map((item) => item.seriesId)).size, 4);
  const bounded = await searchCanonicalSeries({ query: "페이지 작품", page: 0, limit: 500 }, { repository: context.repository });
  assert.equal(bounded.page, 1);
  assert.equal(bounded.limit, 50);
});

test("globally ranked discovery finds an exact title beyond 100 matching empty shells", async () => {
  const context = database();
  for (let index = 0; index < 100; index += 1) await emptySeries(context, `ser_exact_shell_${index}`, `정확 작품 빈 껍데기 ${String(index).padStart(3, "0")}`);
  await usableSeries(context, "ser_exact_after_shells", "정확 작품", isbnFor(1000));
  const result = await searchCanonicalSeries({ query: "정확 작품", limit: 1 }, { repository: context.repository, discoveryChunkSize: 10 });
  assert.deepEqual(result.items.map((item) => item.seriesId), ["ser_exact_after_shells"]);
});

test("chunk traversal does not let 150 unusable prefix hits hide a usable contains hit", async () => {
  const context = database();
  for (let index = 0; index < 150; index += 1) await emptySeries(context, `ser_contains_shell_${index}`, `포괄 검색 빈 껍데기 ${String(index).padStart(3, "0")}`);
  await usableSeries(context, "ser_contains_after_shells", "마지막 포괄 검색 작품", isbnFor(1001));
  const result = await searchCanonicalSeries({ query: "포괄 검색", limit: 1 }, { repository: context.repository, discoveryChunkSize: 17 });
  assert.deepEqual(result.items.map((item) => item.seriesId), ["ser_contains_after_shells"]);
});

test("more than 100 duplicate alias and redirected hits cannot consume another usable result", async () => {
  const context = database();
  await usableSeries(context, "ser_alias_final", "별도 최종 작품", isbnFor(1100));
  await context.repository.createSeries({ id: "ser_alias_old", title: "과거 별도 작품", normalizedTitle: normalizeSeriesTitle("과거 별도 작품"), authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  for (let index = 0; index < 105; index += 1) {
    const alias = `중복 검색 별칭 ${String(index).padStart(3, "0")}`;
    await context.repository.addSeriesAlias({ seriesId: "ser_alias_old", alias, normalizedAlias: normalizeSeriesTitle(alias), confidence: 1, type: "SEARCH_ALIAS" });
  }
  await context.repository.saveRedirect({ oldId: "ser_alias_old", newId: "ser_alias_final", entityType: "SERIES", reason: "merge", createdAt: NOW });
  await usableSeries(context, "ser_alias_next", "후속 중복 검색 작품", isbnFor(1101));
  const result = await searchCanonicalSeries({ query: "중복 검색", limit: 2 }, { repository: context.repository, discoveryChunkSize: 11 });
  assert.deepEqual(result.items.map((item) => item.seriesId), ["ser_alias_final", "ser_alias_next"]);
});

test("pagination remains complete and disjoint across repeated raw discovery chunks", async () => {
  const context = database();
  for (let index = 0; index < 12; index += 1) await usableSeries(context, `ser_boundary_${String(index).padStart(2, "0")}`, `페이지 경계 작품 ${String(index).padStart(2, "0")}`, isbnFor(1200 + index));
  const pages = [];
  for (let page = 1; page <= 3; page += 1) {
    pages.push(await searchCanonicalSeries({ query: "페이지 경계 작품", page, limit: 4 }, { repository: context.repository, discoveryChunkSize: 3 }));
  }
  assert.deepEqual(pages.map((value) => value.items.length), [4, 4, 4]);
  assert.equal(new Set(pages.flatMap((value) => value.items.map((item) => item.seriesId))).size, 12);
  const exhausted = await searchCanonicalSeries({ query: "페이지 경계 작품", page: 4, limit: 4 }, { repository: context.repository, discoveryChunkSize: 3 });
  assert.deepEqual(exhausted.items, []);
});

test("SQL matchRank outranks insertion order and preserves exact identity/search alias priority", async () => {
  const context = database();
  await usableSeries(context, "ser_rank_contains", "먼저 삽입한 순위 검색 작품", isbnFor(1300));
  await usableSeries(context, "ser_rank_search", "검색 별칭 작품", isbnFor(1301));
  await context.repository.addSeriesAlias({ seriesId: "ser_rank_search", alias: "순위 검색", normalizedAlias: normalizeSeriesTitle("순위 검색"), confidence: 1, type: "SEARCH_ALIAS" });
  await usableSeries(context, "ser_rank_identity", "동일 별칭 작품", isbnFor(1302));
  await context.repository.addSeriesAlias({ seriesId: "ser_rank_identity", alias: "순위 검색", normalizedAlias: normalizeSeriesTitle("순위 검색"), confidence: 1, type: "IDENTITY_ALIAS" });
  await usableSeries(context, "ser_rank_exact", "순위 검색", isbnFor(1303));
  await usableSeries(context, "ser_rank_prefix", "순위 검색 외전", isbnFor(1304));
  const result = await searchCanonicalSeries({ query: "순위 검색", limit: 10 }, { repository: context.repository, discoveryChunkSize: 2 });
  assert.deepEqual(result.items.map((item) => item.seriesId), ["ser_rank_exact", "ser_rank_identity", "ser_rank_search", "ser_rank_prefix", "ser_rank_contains"]);
});

test("summary reads batch 101 and 250 IDs into D1-safe statements without omissions", async () => {
  const context = database();
  const ids = [];
  for (let index = 0; index < 250; index += 1) {
    const id = `ser_d1_batch_${String(index).padStart(3, "0")}`;
    ids.push(id);
    await usableSeries(context, id, `D1 대량 작품 ${String(index).padStart(3, "0")}`, isbnFor(2000 + index));
  }

  context.db.boundStatements = [];
  const first = await context.repository.getSeriesSearchSummariesByIds(ids.slice(0, 101));
  assert.equal(first.length, 101);
  let summaryBinds = context.db.boundStatements.filter((statement) => statement.sql.includes("representative_cover_url")).map((statement) => statement.args.length);
  assert.deepEqual(summaryBinds, [100, 1]);

  context.db.boundStatements = [];
  const all = await context.repository.getSeriesSearchSummariesByIds(ids);
  assert.equal(all.length, 250);
  assert.deepEqual(all.map((summary) => summary.series.id), ids);
  summaryBinds = context.db.boundStatements.filter((statement) => statement.sql.includes("representative_cover_url")).map((statement) => statement.args.length);
  assert.deepEqual(summaryBinds, [100, 100, 50]);
  assert.equal(summaryBinds.every((count) => count <= 100), true);

  context.db.boundStatements = [];
  const pageFour = await searchCanonicalSeries({ query: "D1 대량 작품", page: 4, limit: 50 }, { repository: context.repository, discoveryChunkSize: 500 });
  assert.equal(pageFour.items.length, 50);
  summaryBinds = context.db.boundStatements.filter((statement) => statement.sql.includes("representative_cover_url")).map((statement) => statement.args.length);
  assert.deepEqual(summaryBinds, [100, 100, 50]);
});

test("query byte and search window limits reject before any D1 traversal", async () => {
  const neverDb = { prepare() { throw new Error("D1 traversal must not start"); } };
  const tooLong = "가".repeat(67);
  const longResponse = await worker.fetch(new Request(`https://example.test/v1/series/search?q=${encodeURIComponent(tooLong)}`), { DB: neverDb });
  assert.equal(longResponse.status, 400);
  assert.equal((await longResponse.json()).error, "QUERY_TOO_LONG");
  const hugePage = await worker.fetch(new Request("https://example.test/v1/series/search?q=작품&page=21&limit=50"), { DB: neverDb });
  assert.equal(hugePage.status, 400);
  assert.equal((await hugePage.json()).error, "SEARCH_WINDOW_EXCEEDED");

  const context = database();
  const insideWindow = await searchCanonicalSeries({ query: "없는 작품", page: 20, limit: 50 }, { repository: context.repository });
  assert.deepEqual(insideWindow.items, []);
});

test("detail Item reads batch 100, 101, and 250 Volume IDs with stable ordering", async () => {
  const context = database();
  await context.repository.createSeries({ id: "ser_long_detail", title: "장편 상세", normalizedTitle: normalizeSeriesTitle("장편 상세"), authorDisplay: "장편 작가", authorKey: "장편 작가", category: CATEGORY, now: NOW });
  const volumeIds = [];
  for (let index = 1; index <= 101; index += 1) {
    const suffix = String(index).padStart(3, "0");
    const volumeId = `vol_long_${suffix}`;
    const itemId = `item_long_${suffix}`;
    volumeIds.push(volumeId);
    await context.repository.createVolume({ id: volumeId, seriesId: "ser_long_detail", volumeKind: "NUMBERED", volumeNumber: index, volumeLabel: String(index), sortOrder: index, verificationStatus: "VERIFIED", now: NOW });
    await context.repository.createItem({ id: itemId, volumeId, isbn13: isbnFor(3000 + index), rawTitle: `장편 상세 ${index}권`, publishedAt: `2026-01-${String((index % 28) + 1).padStart(2, "0")}`, editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
    await context.repository.setVolumePrimaryItem(volumeId, itemId, NOW);
  }

  context.db.boundStatements = [];
  assert.equal((await context.repository.listVerifiedNormalItemsByVolumeIds(volumeIds.slice(0, 100))).length, 100);
  let itemBinds = itemReadBindCounts(context.db);
  assert.deepEqual(itemBinds, [100]);

  context.db.boundStatements = [];
  const beforeDetail = context.db.mutationCount;
  const detail = await getCanonicalSeriesDetail({ seriesId: "ser_long_detail" }, { repository: context.repository });
  assert.equal(detail.volumes.length, 101);
  assert.equal(detail.volumes.every((volume) => volume.items.length === 1), true);
  assert.equal(detail.volumes.every((volume) => volume.primaryItem?.itemId === volume.items[0].itemId), true);
  assert.equal(detail.volumes[99].volumeId, "vol_long_100");
  assert.equal(detail.volumes[100].volumeId, "vol_long_101");
  assert.equal(context.db.mutationCount, beforeDetail);
  itemBinds = itemReadBindCounts(context.db);
  assert.deepEqual(itemBinds, [100, 1]);

  for (let index = 102; index <= 250; index += 1) {
    const suffix = String(index).padStart(3, "0");
    const volumeId = `vol_long_${suffix}`;
    volumeIds.push(volumeId);
    await context.repository.createVolume({ id: volumeId, seriesId: "ser_long_detail", volumeKind: "NUMBERED", volumeNumber: index, volumeLabel: String(index), sortOrder: index, verificationStatus: "VERIFIED", now: NOW });
    await context.repository.createItem({ id: `item_long_${suffix}`, volumeId, isbn13: isbnFor(3000 + index), rawTitle: `장편 상세 ${index}권`, publishedAt: "2026-02-01", editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
  }
  context.db.boundStatements = [];
  const items = await context.repository.listVerifiedNormalItemsByVolumeIds([...volumeIds].reverse());
  assert.equal(items.length, 250);
  assert.deepEqual(itemReadBindCounts(context.db), [100, 100, 50]);
  assert.equal(itemReadBindCounts(context.db).every((count) => count <= 100), true);
  assert.deepEqual(items.map((item) => item.volumeId), [...volumeIds].sort());
});

test("raw discovery budget rejects incomplete searches without returning partial results", async () => {
  const calls = [];
  const repository = {
    async listSeriesRedirects() { calls.push({ type: "redirect" }); return []; },
    async findSeriesForSearch(query, options) {
      calls.push({ type: "discovery", ...options });
      return Array.from({ length: options.limit }, (_, index) => ({
        series: { id: `ser_raw_${options.offset + index}`, normalizedTitle: query, createdAt: NOW },
        matchRank: 6,
      }));
    },
    async getSeriesSearchSummariesByIds(ids) {
      calls.push({ type: "summary", count: ids.length });
      return ids[0] === "ser_raw_0" ? [{
        series: { id: "ser_raw_0", title: "부분 결과", normalizedTitle: "부분 결과", authorDisplay: "작가", category: CATEGORY, createdAt: NOW },
        volumeCount: 1, representativeCoverUrl: null,
      }] : [];
    },
  };
  await assert.rejects(
    () => searchCanonicalSeries({ query: "병적 검색", limit: 2 }, { repository, discoveryChunkSize: 2, maxDiscoveryRows: 5 }),
    (error) => error.code === "SEARCH_SCAN_LIMIT_EXCEEDED" && error.status === 503,
  );
  assert.deepEqual(calls.filter((call) => call.type === "discovery").map((call) => [call.offset, call.limit]), [[0, 2], [2, 2], [4, 1]]);
  assert.equal(calls.filter((call) => call.type === "discovery").length, 3);
});

test("detail preserves canonical Volume shapes, deterministic order, multiple ISBNs, and valid primary only", async () => {
  const context = database();
  await context.repository.createSeries({ id: "ser_detail", title: "상세 모험", normalizedTitle: normalizeSeriesTitle("상세 모험"), authorDisplay: "상세 작가", authorKey: "상세 작가", category: CATEGORY, now: NOW });
  const shapes = [
    ["vol_zero", "NUMBERED", 0, "0", 0],
    ["vol_fractional", "FRACTIONAL", null, "7.5", 7.5],
    ["vol_labeled_b", "LABELED", null, "상", 8],
    ["vol_labeled_a", "LABELED", null, "중", 8],
    ["vol_alpha", "ALPHANUMERIC", null, "A", 9],
  ];
  for (const [id, volumeKind, volumeNumber, volumeLabel, sortOrder] of shapes) {
    await context.repository.createVolume({ id, seriesId: "ser_detail", volumeKind, volumeNumber, volumeLabel, sortOrder, verificationStatus: "VERIFIED", now: NOW });
  }
  await context.repository.createItem({ id: "item_zero_a", volumeId: "vol_zero", isbn13: ISBNS[0], rawTitle: "상세 모험 0권", publisher: "출판", publishedAt: "2026-01-01", coverUrl: "zero.jpg", editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
  await context.repository.createItem({ id: "item_zero_b", volumeId: "vol_zero", isbn13: ISBNS[1], rawTitle: "상세 모험 0권 재쇄", publisher: "출판", publishedAt: "2026-02-01", coverUrl: "zero-b.jpg", editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
  await context.repository.setVolumePrimaryItem("vol_zero", "item_zero_a", NOW);
  await context.repository.createItem({ id: "item_fractional_bad", volumeId: "vol_fractional", isbn13: ISBNS[2], rawTitle: "특장판", editionClass: "NON_STANDARD", verificationStatus: "VERIFIED", now: NOW });
  await context.repository.setVolumePrimaryItem("vol_fractional", "item_fractional_bad", NOW);
  await context.repository.createItem({ id: "item_fractional_good", volumeId: "vol_fractional", isbn13: ISBNS[3], rawTitle: "상세 모험 7.5권", editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
  await context.repository.createItem({ id: "item_pending", volumeId: "vol_alpha", isbn13: ISBNS[4], rawTitle: "pending", editionClass: "NORMAL", verificationStatus: "PENDING", now: NOW });
  await context.repository.createItem({ id: "item_alpha", volumeId: "vol_alpha", isbn13: ISBNS[5], rawTitle: "상세 모험 A", editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });

  const detail = await getCanonicalSeriesDetail({ seriesId: "ser_detail" }, { repository: context.repository });
  assert.deepEqual(detail.volumes.map((volume) => volume.volumeId), ["vol_zero", "vol_fractional", "vol_labeled_a", "vol_labeled_b", "vol_alpha"]);
  assert.deepEqual(detail.volumes.map((volume) => [volume.volumeKind, volume.volumeNumber, volume.volumeLabel]), [
    ["NUMBERED", 0, "0"], ["FRACTIONAL", null, "7.5"], ["LABELED", null, "중"], ["LABELED", null, "상"], ["ALPHANUMERIC", null, "A"],
  ]);
  assert.deepEqual(detail.volumes[0].items.map((item) => item.itemId), ["item_zero_a", "item_zero_b"]);
  assert.equal(detail.volumes[0].primaryItem.itemId, "item_zero_a");
  assert.equal(detail.volumes[1].primaryItem, null);
  assert.deepEqual(detail.volumes[1].items.map((item) => item.itemId), ["item_fractional_good"]);
  assert.deepEqual(detail.volumes.at(-1).items.map((item) => item.itemId), ["item_alpha"]);
  assert.equal(JSON.stringify(detail).includes("logicalKey"), false);
});

test("detail resolves old IDs, returns 404 contracts, and performs no writes", async () => {
  const context = database();
  await usableSeries(context, "ser_detail_final", "리다이렉트 상세", ISBNS[0]);
  await context.repository.saveRedirect({ oldId: "ser_detail_old", newId: "ser_detail_final", entityType: "SERIES", reason: "merge", createdAt: NOW });
  const before = context.db.mutationCount;
  const detail = await getCanonicalSeriesDetail({ seriesId: "ser_detail_old" }, { repository: context.repository });
  assert.equal(detail.seriesId, "ser_detail_final");
  assert.equal(detail.redirectedFrom, "ser_detail_old");
  assert.equal(context.db.mutationCount, before);
  await assert.rejects(() => getCanonicalSeriesDetail({ seriesId: "ser_missing" }, { repository: context.repository }), (error) => error.code === "SERIES_NOT_FOUND" && error.status === 404);
  await assert.rejects(() => getCanonicalSeriesDetail({ seriesId: "bad" }, { repository: context.repository }), (error) => error.code === "SERIES_NOT_FOUND");
});

test("public canonical endpoints are read-only, do not call Aladin, and expose stable contracts", async () => {
  const context = database();
  await usableSeries(context, "ser_http", "HTTP 모험", ISBNS[0], "http-cover.jpg");
  const before = context.db.mutationCount;
  const originalFetch = globalThis.fetch;
  let outboundCalls = 0;
  globalThis.fetch = async () => { outboundCalls += 1; throw new Error("outbound fetch forbidden"); };
  try {
    const searchResponse = await worker.fetch(new Request("https://example.test/v1/series/search?q=HTTP%20모험&page=1&limit=20"), { DB: context.db, ALADIN_TTB_KEY: "must-not-be-used" });
    assert.equal(searchResponse.status, 200);
    const search = await searchResponse.json();
    assert.equal(search.items[0].seriesId, "ser_http");
    assert.equal(search.items[0].representativeCoverUrl, "http-cover.jpg");
    const detailResponse = await worker.fetch(new Request("https://example.test/v1/series/ser_http"), { DB: context.db, ALADIN_TTB_KEY: "must-not-be-used" });
    assert.equal(detailResponse.status, 200);
    assert.equal((await detailResponse.json()).seriesId, "ser_http");
    assert.equal((await worker.fetch(new Request("https://example.test/v1/series/search"), { DB: context.db })).status, 400);
    assert.equal((await worker.fetch(new Request("https://example.test/v1/series/ser_missing"), { DB: context.db })).status, 404);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(outboundCalls, 0);
  assert.equal(context.db.mutationCount, before);
});

test("canonical ISBN resolves verified NORMAL data, ISBN-10, multiple ISBNs, and Volume zero", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_isbn", volumeId: "vol_isbn_zero", itemId: "item_isbn_a", isbn13: ISBNS[0], volumeNumber: 0 });
  await context.repository.createItem({ id: "item_isbn_b", volumeId: "vol_isbn_zero", isbn13: ISBNS[1], rawTitle: "가상 모험 0권", publisher: "출판사", publishedAt: "2026-01-01", editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
  const first = await resolveCanonicalIsbn({ isbn: "0-306-40615-2" }, { repository: context.repository });
  const second = await resolveCanonicalIsbn({ isbn: ISBNS[1] }, { repository: context.repository });
  assert.equal(first.isbn13, ISBNS[0]);
  assert.equal(first.volume.volumeNumber, 0);
  assert.equal(first.volume.volumeId, "vol_isbn_zero");
  assert.equal(second.volume.volumeId, "vol_isbn_zero");
  assert.notEqual(first.item.itemId, second.item.itemId);
});

test("canonical ISBN defensively hides absent, pending, promotional, and non-standard Items", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_filter", volumeId: "vol_filter", itemId: "item_pending", isbn13: isbnFor(501), verificationStatus: "PENDING" });
  await context.repository.createItem({ id: "item_promo", volumeId: "vol_filter", isbn13: isbnFor(502), rawTitle: "프로모션", editionClass: "PROMOTIONAL_NORMAL", verificationStatus: "VERIFIED", now: NOW });
  await context.repository.createItem({ id: "item_nonstandard", volumeId: "vol_filter", isbn13: isbnFor(503), rawTitle: "완전판", editionClass: "NON_STANDARD", verificationStatus: "VERIFIED", now: NOW });
  const result = await resolveCanonicalIsbns({ isbns: [isbnFor(500), isbnFor(501), isbnFor(502), isbnFor(503)] }, { repository: context.repository });
  assert.deepEqual(result.items.map((item) => item.status), ["NOT_FOUND", "NOT_FOUND", "NOT_FOUND", "NOT_FOUND"]);
});

test("canonical ISBN preserves fractional, labeled, and alphanumeric Volume shapes", async () => {
  const context = database();
  const shapes = [
    ["fraction", "FRACTIONAL", null, "7.5", 7.5, isbnFor(510)],
    ["label", "LABELED", null, "상", 1, isbnFor(511)],
    ["alpha", "ALPHANUMERIC", null, "A", 1, isbnFor(512)],
  ];
  for (const [suffix, volumeKind, volumeNumber, volumeLabel, sortOrder, isbn13] of shapes) {
    await canonicalIsbnFixture(context, { seriesId: `ser_${suffix}`, volumeId: `vol_${suffix}`, itemId: `item_${suffix}`, isbn13, volumeKind, volumeNumber, volumeLabel, sortOrder });
  }
  const result = await resolveCanonicalIsbns({ isbns: shapes.map((shape) => shape[5]) }, { repository: context.repository });
  assert.deepEqual(result.items.map((item) => item.detail.volume.volumeKind), ["FRACTIONAL", "LABELED", "ALPHANUMERIC"]);
  assert.deepEqual(result.items.map((item) => item.detail.volume.volumeNumber), [null, null, null]);
  assert.deepEqual(result.items.map((item) => item.detail.volume.volumeLabel), ["7.5", "상", "A"]);
});

test("canonical ISBN follows Volume and Series redirects to the final graph", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_old_graph", volumeId: "vol_old_graph", itemId: "item_old_graph", isbn13: isbnFor(520) });
  await context.repository.createSeries({ id: "ser_middle_graph", title: "중간 작품", normalizedTitle: "중간 작품", authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  await context.repository.createSeries({ id: "ser_new_graph", title: "최종 작품", normalizedTitle: "최종 작품", authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  await context.repository.createVolume({ id: "vol_new_graph", seriesId: "ser_middle_graph", volumeKind: "NUMBERED", volumeNumber: 1, volumeLabel: "1", sortOrder: 1, verificationStatus: "VERIFIED", now: NOW });
  await context.repository.saveRedirect({ oldId: "vol_old_graph", newId: "vol_new_graph", entityType: "VOLUME", reason: "merge", createdAt: NOW });
  await context.repository.saveRedirect({ oldId: "ser_middle_graph", newId: "ser_new_graph", entityType: "SERIES", reason: "merge", createdAt: NOW });
  const result = await resolveCanonicalIsbn({ isbn: isbnFor(520) }, { repository: context.repository });
  assert.equal(result.volume.volumeId, "vol_new_graph");
  assert.equal(result.series.seriesId, "ser_new_graph");
  assert.equal(result.redirectedVolumeFrom, "vol_old_graph");
  assert.equal(result.redirectedSeriesFrom, "ser_middle_graph");

  await canonicalIsbnFixture(context, { seriesId: "ser_series_only_old", volumeId: "vol_series_only", itemId: "item_series_only", isbn13: isbnFor(521) });
  await context.repository.createSeries({ id: "ser_series_only_new", title: "시리즈 최종", normalizedTitle: "시리즈 최종", authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  await context.repository.saveRedirect({ oldId: "ser_series_only_old", newId: "ser_series_only_new", entityType: "SERIES", reason: "merge", createdAt: NOW });
  const seriesOnly = await resolveCanonicalIsbn({ isbn: isbnFor(521) }, { repository: context.repository });
  assert.equal(seriesOnly.volume.volumeId, "vol_series_only");
  assert.equal(seriesOnly.series.seriesId, "ser_series_only_new");
});

test("canonical ISBN GET distinguishes invalid, absent, and redirect corruption without writes or outbound calls", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_http_isbn", volumeId: "vol_http_isbn", itemId: "item_http_isbn", isbn13: isbnFor(530) });
  const before = context.db.mutationCount;
  const originalFetch = globalThis.fetch;
  let outbound = 0;
  globalThis.fetch = async () => { outbound += 1; throw new Error("forbidden"); };
  try {
    const ok = await worker.fetch(new Request(`https://example.test/v1/catalog/isbn/${isbnFor(530)}`), { DB: context.db, ALADIN_TTB_KEY: "unused" });
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).volume.volumeId, "vol_http_isbn");
    assert.equal((await worker.fetch(new Request("https://example.test/v1/catalog/isbn/bad"), { DB: context.db })).status, 400);
    assert.equal((await worker.fetch(new Request(`https://example.test/v1/catalog/isbn/${isbnFor(531)}`), { DB: context.db })).status, 404);
  } finally { globalThis.fetch = originalFetch; }
  assert.equal(outbound, 0);
  assert.equal(context.db.mutationCount, before);
});

test("canonical ISBN batch preserves order and duplicates with mixed per-item statuses", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_batch", volumeId: "vol_batch", itemId: "item_batch", isbn13: isbnFor(540) });
  const input = [isbnFor(541), isbnFor(540), "bad", isbnFor(540)];
  const response = await worker.fetch(new Request("https://example.test/v1/catalog/isbn/resolve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ isbns: input }) }), { DB: context.db });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body.items.map((item) => item.status), ["NOT_FOUND", "RESOLVED", "INVALID_ISBN", "RESOLVED"]);
  assert.equal(body.items[1].volumeId, body.items[3].volumeId);
  assert.equal(body.items[1].isbn13, input[1]);
  assert.equal(body.items[2].isbn, "bad");
});

test("canonical ISBN batch enforces size and resolves 100 ISBNs with bounded non-N+1 reads", async () => {
  const context = database();
  const isbns = [];
  for (let index = 0; index < 100; index += 1) {
    const isbn13 = isbnFor(600 + index);
    isbns.push(isbn13);
    await canonicalIsbnFixture(context, { seriesId: `ser_bulk_${index}`, volumeId: `vol_bulk_${index}`, itemId: `item_bulk_${index}`, isbn13 });
  }
  context.db.boundStatements = [];
  const before = context.db.mutationCount;
  const result = await resolveCanonicalIsbns({ isbns }, { repository: context.repository });
  assert.equal(result.items.length, 100);
  assert.equal(result.items.every((item) => item.status === "RESOLVED"), true);
  assert.equal(Math.max(...context.db.boundStatements.map((statement) => statement.args.length)), 100);
  assert.equal(context.db.boundStatements.length <= 5, true);
  assert.equal(context.db.mutationCount, before);
  await assert.rejects(() => resolveCanonicalIsbns({ isbns: [...isbns, isbnFor(999)] }, { repository: context.repository }), (error) => error.code === "BATCH_TOO_LARGE" && error.status === 400);
  await assert.rejects(() => resolveCanonicalIsbns({ isbns: [] }, { repository: context.repository }), (error) => error.code === "ISBN_LIST_REQUIRED");
});

test("canonical ISBN redirect cycles return explicit server failure", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_cycle", volumeId: "vol_cycle_a", itemId: "item_cycle", isbn13: isbnFor(550) });
  await context.repository.createVolume({ id: "vol_cycle_b", seriesId: "ser_cycle", volumeKind: "NUMBERED", volumeNumber: 2, volumeLabel: "2", sortOrder: 2, verificationStatus: "VERIFIED", now: NOW });
  context.sql.exec(`INSERT INTO catalog_redirects (old_id,new_id,entity_type,reason,created_at) VALUES ('vol_cycle_a','vol_cycle_b','VOLUME','bad','${NOW}'), ('vol_cycle_b','vol_cycle_a','VOLUME','bad','${NOW}')`);
  const response = await worker.fetch(new Request(`https://example.test/v1/catalog/isbn/${isbnFor(550)}`), { DB: context.db });
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "CANONICAL_REDIRECT_INVALID");
  const batch = await resolveCanonicalIsbns({ isbns: [isbnFor(550)] }, { repository: context.repository });
  assert.deepEqual(batch.items[0], { isbn13: isbnFor(550), status: "CONFLICTED", reason: "CANONICAL_REDIRECT_INVALID" });
});

test("eligible canonical Items with missing or non-VERIFIED final Volumes are graph conflicts", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_missing_volume", volumeId: "vol_missing_source", itemId: "item_missing_volume", isbn13: isbnFor(560) });
  await context.repository.saveRedirect({ oldId: "vol_missing_source", newId: "vol_missing_final", entityType: "VOLUME", reason: "broken", createdAt: NOW });
  await canonicalIsbnFixture(context, { seriesId: "ser_pending_volume", volumeId: "vol_pending_source", itemId: "item_pending_volume_source", isbn13: isbnFor(561) });
  await context.repository.createVolume({ id: "vol_pending_final", seriesId: "ser_pending_volume", volumeKind: "NUMBERED", volumeNumber: 2, volumeLabel: "2", sortOrder: 2, verificationStatus: "PENDING", now: NOW });
  await context.repository.saveRedirect({ oldId: "vol_pending_source", newId: "vol_pending_final", entityType: "VOLUME", reason: "broken", createdAt: NOW });
  const before = context.db.mutationCount;
  const batch = await resolveCanonicalIsbns({ isbns: [isbnFor(560), isbnFor(561)] }, { repository: context.repository });
  assert.deepEqual(batch.items.map((item) => [item.status, item.reason]), [
    ["CONFLICTED", "CANONICAL_GRAPH_INVALID"], ["CONFLICTED", "CANONICAL_GRAPH_INVALID"],
  ]);
  for (const isbn of [isbnFor(560), isbnFor(561)]) {
    const response = await worker.fetch(new Request(`https://example.test/v1/catalog/isbn/${isbn}`), { DB: context.db });
    assert.equal(response.status, 500);
    assert.equal((await response.json()).error, "CANONICAL_GRAPH_INVALID");
  }
  assert.equal(context.db.mutationCount, before);
});

test("missing final Series and Series redirect cycles are conflicts rather than NOT_FOUND", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_missing_source", volumeId: "vol_missing_series", itemId: "item_missing_series", isbn13: isbnFor(570) });
  await context.repository.saveRedirect({ oldId: "ser_missing_source", newId: "ser_missing_final", entityType: "SERIES", reason: "broken", createdAt: NOW });
  await canonicalIsbnFixture(context, { seriesId: "ser_cycle_a", volumeId: "vol_series_cycle", itemId: "item_series_cycle", isbn13: isbnFor(571) });
  await context.repository.createSeries({ id: "ser_cycle_b", title: "cycle", normalizedTitle: "cycle", authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  context.sql.exec(`INSERT INTO catalog_redirects (old_id,new_id,entity_type,reason,created_at) VALUES ('ser_cycle_a','ser_cycle_b','SERIES','bad','${NOW}'), ('ser_cycle_b','ser_cycle_a','SERIES','bad','${NOW}')`);
  const batch = await resolveCanonicalIsbns({ isbns: [isbnFor(570), isbnFor(571)] }, { repository: context.repository });
  assert.deepEqual(batch.items.map((item) => [item.status, item.reason]), [
    ["CONFLICTED", "CANONICAL_GRAPH_INVALID"], ["CONFLICTED", "CANONICAL_REDIRECT_INVALID"],
  ]);
  const missing = await worker.fetch(new Request(`https://example.test/v1/catalog/isbn/${isbnFor(570)}`), { DB: context.db });
  const cycle = await worker.fetch(new Request(`https://example.test/v1/catalog/isbn/${isbnFor(571)}`), { DB: context.db });
  assert.equal(missing.status, 500); assert.equal((await missing.json()).error, "CANONICAL_GRAPH_INVALID");
  assert.equal(cycle.status, 500); assert.equal((await cycle.json()).error, "CANONICAL_REDIRECT_INVALID");
});

test("canonical ISBN enforces the repository-compatible 20-hop redirect limit and preserves mixed batch order", async () => {
  const context = database();
  await canonicalIsbnFixture(context, { seriesId: "ser_hop", volumeId: "vol_hop_0", itemId: "item_hop", isbn13: isbnFor(580) });
  await canonicalIsbnFixture(context, { seriesId: "ser_mixed_ok", volumeId: "vol_mixed_ok", itemId: "item_mixed_ok", isbn13: isbnFor(581) });
  const redirectValues = [];
  for (let index = 0; index < 20; index += 1) redirectValues.push(`('vol_hop_${index}','vol_hop_${index + 1}','VOLUME','hop','${NOW}')`);
  context.sql.exec(`INSERT INTO catalog_redirects (old_id,new_id,entity_type,reason,created_at) VALUES ${redirectValues.join(",")}`);
  const input = [isbnFor(581), isbnFor(582), "bad", isbnFor(580)];
  const before = context.db.mutationCount;
  const result = await resolveCanonicalIsbns({ isbns: input }, { repository: context.repository });
  assert.deepEqual(result.items.map((item) => item.status), ["RESOLVED", "NOT_FOUND", "INVALID_ISBN", "CONFLICTED"]);
  assert.equal(result.items[3].reason, "CANONICAL_REDIRECT_INVALID");
  const single = await worker.fetch(new Request(`https://example.test/v1/catalog/isbn/${isbnFor(580)}`), { DB: context.db });
  assert.equal(single.status, 500);
  assert.equal((await single.json()).error, "CANONICAL_REDIRECT_INVALID");
  assert.equal(context.db.mutationCount, before);
});

async function canonicalIsbnFixture(context, options) {
  const volumeKind = options.volumeKind || "NUMBERED";
  const volumeNumber = Object.hasOwn(options, "volumeNumber") ? options.volumeNumber : 1;
  const volumeLabel = options.volumeLabel || String(volumeNumber);
  const sortOrder = options.sortOrder ?? volumeNumber ?? 1;
  await context.repository.createSeries({ id: options.seriesId, title: `작품 ${options.seriesId}`, normalizedTitle: `작품 ${options.seriesId}`, authorDisplay: "작가", authorKey: "작가", category: CATEGORY, now: NOW });
  await context.repository.createVolume({ id: options.volumeId, seriesId: options.seriesId, volumeKind, volumeNumber, volumeLabel, sortOrder, verificationStatus: "VERIFIED", now: NOW });
  await context.repository.createItem({ id: options.itemId, volumeId: options.volumeId, isbn13: options.isbn13, rawTitle: `작품 ${volumeLabel}`, publisher: "출판사", publishedAt: "2026-01-01", coverUrl: "cover.jpg", editionClass: options.editionClass || "NORMAL", verificationStatus: options.verificationStatus || "VERIFIED", now: NOW });
}

async function usableSeries(context, seriesId, title, isbn13, coverUrl = `${seriesId}.jpg`) {
  await context.repository.createSeries({ id: seriesId, title, normalizedTitle: normalizeSeriesTitle(title), authorDisplay: "가상 작가", authorKey: "가상 작가", category: CATEGORY, now: NOW });
  const volumeId = `vol_${seriesId.slice(4)}`;
  const itemId = `item_${seriesId.slice(4)}`;
  await context.repository.createVolume({ id: volumeId, seriesId, volumeKind: "NUMBERED", volumeNumber: 1, volumeLabel: "1", sortOrder: 1, verificationStatus: "VERIFIED", now: NOW });
  await context.repository.createItem({ id: itemId, volumeId, isbn13, rawTitle: `${title} 1권`, publisher: "가상출판", publishedAt: "2026-01-01", coverUrl, editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
  await context.repository.setVolumePrimaryItem(volumeId, itemId, NOW);
}

async function emptySeries(context, seriesId, title) {
  await context.repository.createSeries({ id: seriesId, title, normalizedTitle: normalizeSeriesTitle(title), authorDisplay: "가상 작가", authorKey: "가상 작가", category: CATEGORY, now: NOW });
}

function isbnFor(index) {
  const firstTwelve = `978${String(index).padStart(9, "0")}`;
  let sum = 0;
  for (let position = 0; position < firstTwelve.length; position += 1) sum += Number(firstTwelve[position]) * (position % 2 === 0 ? 1 : 3);
  return `${firstTwelve}${(10 - (sum % 10)) % 10}`;
}

function itemReadBindCounts(db) {
  return db.boundStatements
    .filter((statement) => statement.sql.includes("FROM canonical_items") && statement.sql.includes("volume_id IN"))
    .map((statement) => statement.args.length);
}

function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys = ON");
  for (const migration of ["0007_canonical_catalog.sql", "0008_series_alias_type.sql", "0009_canonical_persistence_guards.sql"]) {
    sql.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
  }
  const db = new SqliteD1(sql);
  return { sql, db, repository: new CanonicalCatalogRepository(db) };
}

class SqliteD1 {
  constructor(database) { this.database = database; this.mutationCount = 0; this.boundStatements = []; }
  prepare(sql) { return new SqliteD1Statement(this, sql); }
  async batch(statements) {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      this.database.exec("COMMIT");
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

class SqliteD1Statement {
  constructor(owner, sql) { this.owner = owner; this.sql = sql; this.args = []; }
  bind(...args) { this.args = args; this.owner.boundStatements.push({ sql: this.sql, args: [...args] }); return this; }
  async run() {
    const result = this.owner.database.prepare(this.sql).run(...this.args);
    if (/^\s*(?:INSERT|UPDATE|DELETE)/iu.test(this.sql)) this.owner.mutationCount += 1;
    return { success: true, meta: { changes: result.changes } };
  }
  async first() { return this.owner.database.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: this.owner.database.prepare(this.sql).all(...this.args) }; }
}
