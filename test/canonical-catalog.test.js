import test from "node:test";
import assert from "node:assert/strict";
import { createItemId, createSeriesId, createVerificationEventId, createVolumeId } from "../src/domain/catalog-ids.js";
import { CanonicalCatalogRepository } from "../src/repositories/canonical-catalog-repository.js";
import { normalizeSeriesTitle, resolveSeries, SeriesAliasType, SeriesResolutionStatus } from "../src/domain/series-resolver.js";

test("canonical IDs use opaque entity prefixes and are unique", () => {
  const cases = [[createSeriesId, "ser_"], [createVolumeId, "vol_"], [createItemId, "item_"], [createVerificationEventId, "verify_"]];
  for (const [createId, prefix] of cases) {
    const first = createId();
    const second = createId();
    assert.match(first, new RegExp(`^${prefix}[0-9a-f]{8}-[0-9a-f-]{27}$`));
    assert.notEqual(first, second);
  }
});

test("canonical IDs do not contain or deterministically derive from metadata", () => {
  const title = "가상 작품 이름";
  const isbn = "9780306406157";
  const ids = [createSeriesId(), createSeriesId(), createVolumeId(), createItemId()];
  assert.equal(ids.some((id) => id.includes(title) || id.includes(isbn)), false);
  assert.notEqual(ids[0], ids[1]);
});

test("series metadata updates keep the caller-provided entity ID", async () => {
  const db = new RecordingD1();
  const repository = new CanonicalCatalogRepository(db);
  await repository.updateSeriesMetadata("ser_existing", { title: "변경된 제목", identityKey: "new-candidate-key", updatedAt: "2026-01-02T00:00:00.000Z" });
  const update = db.calls.find((call) => call.sql.startsWith("UPDATE canonical_series"));
  assert.ok(update);
  assert.equal(/SET\s+id\s*=/u.test(update.sql), false);
  assert.equal(update.args.at(-1), "ser_existing");
});

test("volume metadata updates keep IDs and allow actual volume zero", async () => {
  const zeroRow = { ...volumeRow("vol_existing"), volume_number: 0, volume_label: "0권", logical_key: "numbered:0", sort_order: 0 };
  const correctedRow = { ...zeroRow, volume_label: "프리퀄 0권", updated_at: "2026-01-02T00:00:00.000Z" };
  const db = new RecordingD1({ firstResults: [zeroRow, correctedRow] });
  const repository = new CanonicalCatalogRepository(db);
  const volume = await repository.createVolume({
    id: "vol_existing", seriesId: "ser_existing", volumeKind: "NUMBERED", volumeNumber: 0,
    volumeLabel: "0권", sortOrder: 0, verificationStatus: "PENDING", now: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(volume.id, "vol_existing");
  assert.equal(volume.volumeNumber, 0);
  await repository.updateVolumeMetadata(volume.id, { volumeLabel: "프리퀄 0권", updatedAt: "2026-01-02T00:00:00.000Z" });
  const update = db.calls.find((call) => call.sql.startsWith("UPDATE canonical_volumes"));
  assert.equal(/SET\s+id\s*=/u.test(update.sql), false);
  assert.equal(update.args.at(-1), "vol_existing");
});

test("repository lists canonical volumes as read-only resolver context", async () => {
  const rows = [volumeRow("vol_A"), { ...volumeRow("vol_zero"), volume_number: 0, volume_label: "0권", sort_order: 0 }];
  const db = new RecordingD1({ allResults: rows });
  const volumes = await new CanonicalCatalogRepository(db).listVolumesBySeriesId("ser_test");
  assert.deepEqual(volumes.map((volume) => [volume.id, volume.volumeNumber]), [["vol_A", 1], ["vol_zero", 0]]);
  assert.equal(db.calls[0].sql.includes("WHERE series_id = ? ORDER BY sort_order, id"), true);
  assert.equal(db.calls.some((call) => /\b(?:INSERT|UPDATE|DELETE)\b/iu.test(call.sql)), false);
});

test("primary item assignment rejects a different volume and accepts the same volume", async () => {
  const differentDb = new RecordingD1({ firstResults: [
    volumeRow("vol_A"), itemRow("item_B", "vol_B"),
  ] });
  await assert.rejects(
    () => new CanonicalCatalogRepository(differentDb).setVolumePrimaryItem("vol_A", "item_B"),
    /same canonical volume/u,
  );
  assert.equal(differentDb.calls.some((call) => call.sql.startsWith("UPDATE canonical_volumes SET primary_item_id")), false);

  const sameDb = new RecordingD1({ firstResults: [
    volumeRow("vol_A"), itemRow("item_A", "vol_A"),
  ] });
  await new CanonicalCatalogRepository(sameDb).setVolumePrimaryItem("vol_A", "item_A", "2026-01-02T00:00:00.000Z");
  const update = sameDb.calls.find((call) => call.sql.startsWith("UPDATE canonical_volumes SET primary_item_id"));
  assert.deepEqual(update.args, ["item_A", "2026-01-02T00:00:00.000Z", "vol_A"]);
});

test("primary item can be explicitly cleared after confirming the volume exists", async () => {
  const db = new RecordingD1({ firstResults: [volumeRow("vol_A")] });
  await new CanonicalCatalogRepository(db).setVolumePrimaryItem("vol_A", null, "2026-01-02T00:00:00.000Z");
  const update = db.calls.find((call) => call.sql.startsWith("UPDATE canonical_volumes SET primary_item_id"));
  assert.equal(update.args[0], null);
});

test("repository stores checksum-verified canonical ISBN-13 only", async () => {
  const db = new RecordingD1();
  const repository = new CanonicalCatalogRepository(db);
  const item = await repository.createItem({
    volumeId: "vol_existing", isbn13: "0-306-40615-2", rawTitle: "가상 작품 1권",
    editionClass: "NORMAL", verificationStatus: "VERIFIED", now: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(item.isbn13, "9780306406157");
  await assert.rejects(() => repository.createItem({
    volumeId: "vol_existing", isbn13: "4006381333931", rawTitle: "일반 상품",
    editionClass: "NORMAL", verificationStatus: "VERIFIED",
  }), /Bookland ISBN/u);
});

test("repository exposes identity candidates without merging them", async () => {
  const db = new RecordingD1({ allResults: [
    { id: "ser_one", identity_key: "candidate", title: "가상 작품", normalized_title: "가상 작품", author_display: "", author_key: "", category: "", status: "ACTIVE", created_at: "a", updated_at: "a" },
    { id: "ser_two", identity_key: "candidate", title: "가상 작품", normalized_title: "가상 작품", author_display: "", author_key: "", category: "", status: "ACTIVE", created_at: "b", updated_at: "b" },
  ] });
  const candidates = await new CanonicalCatalogRepository(db).findSeriesCandidatesByIdentityKey("candidate");
  assert.deepEqual(candidates.map((series) => series.id), ["ser_one", "ser_two"]);
});

test("repository exposes exact normalized title and alias reads without writes", async () => {
  const seriesRows = [
    { id: "ser_one", identity_key: "candidate", title: "가상 작품", normalized_title: "가상 작품", author_display: "", author_key: "", category: "", status: "ACTIVE", created_at: "a", updated_at: "a" },
  ];
  const titleDb = new RecordingD1({ allResults: seriesRows });
  const titleRepository = new CanonicalCatalogRepository(titleDb);
  assert.equal((await titleRepository.findSeriesCandidatesByNormalizedTitle("가상 작품"))[0].id, "ser_one");
  assert.equal(titleDb.calls[0].sql.includes("normalized_title = ?"), true);

  const aliasDb = new RecordingD1({ allResults: seriesRows });
  assert.equal((await new CanonicalCatalogRepository(aliasDb).findSeriesCandidatesByNormalizedAlias("가상 별칭"))[0].id, "ser_one");
  assert.equal(aliasDb.calls[0].sql.includes("a.normalized_alias = ?"), true);
  assert.equal(aliasDb.calls[0].sql.includes("a.alias_type = 'IDENTITY_ALIAS'"), true);
});

test("repository lists aliases as read-only resolver evidence", async () => {
  const db = new RecordingD1({ allResults: [
    { series_id: "ser_one", alias: "가상 별칭", normalized_alias: "가상 별칭", source: "catalog", confidence: 1, alias_type: "IDENTITY_ALIAS" },
  ] });
  const aliases = await new CanonicalCatalogRepository(db).listSeriesAliases("ser_one");
  assert.deepEqual(aliases, [{ seriesId: "ser_one", alias: "가상 별칭", normalizedAlias: "가상 별칭", source: "catalog", confidence: 1, type: "IDENTITY_ALIAS" }]);
  assert.equal(db.calls.some((call) => /\b(?:INSERT|UPDATE|DELETE)\b/iu.test(call.sql)), false);
});

test("repository persists identity and search alias types with a backward-compatible default", async () => {
  const db = new RecordingD1();
  const repository = new CanonicalCatalogRepository(db);
  await repository.addSeriesAlias({ seriesId: "ser_one", alias: "기본 별칭", normalizedAlias: "기본 별칭", confidence: 1 });
  await repository.addSeriesAlias({ seriesId: "ser_one", alias: "검색 별칭", normalizedAlias: "검색 별칭", confidence: 1, type: "SEARCH_ALIAS" });
  const inserts = db.calls.filter((call) => call.sql.startsWith("INSERT INTO canonical_series_aliases"));
  assert.equal(inserts[0].args.at(-1), "IDENTITY_ALIAS");
  assert.equal(inserts[1].args.at(-1), "SEARCH_ALIAS");
});

test("repository rejects unsupported alias types before writing", async () => {
  const db = new RecordingD1();
  const repository = new CanonicalCatalogRepository(db);
  await assert.rejects(
    () => repository.addSeriesAlias({
      seriesId: "ser_one", alias: "잘못된 별칭", normalizedAlias: "잘못된 별칭", confidence: 1, type: "OTHER_ALIAS",
    }),
    /alias type must be IDENTITY_ALIAS or SEARCH_ALIAS/u,
  );
  assert.equal(db.calls.length, 0);
});

test("alias types read from storage retain their Series identity semantics", async () => {
  const rows = [
    { series_id: "ser_one", alias: "동일 표기", normalized_alias: "동일 표기", source: "catalog", confidence: 1, alias_type: "IDENTITY_ALIAS" },
    { series_id: "ser_one", alias: "연관 검색", normalized_alias: "연관 검색", source: "catalog", confidence: 1, alias_type: "SEARCH_ALIAS" },
  ];
  const aliases = await new CanonicalCatalogRepository(new RecordingD1({ allResults: rows })).listSeriesAliases("ser_one");
  assert.deepEqual(aliases.map((alias) => alias.type), ["IDENTITY_ALIAS", "SEARCH_ALIAS"]);
  const baseCandidate = { id: "ser_one", title: "별도의 작품명", normalizedTitle: normalizeSeriesTitle("별도의 작품명"), authorDisplay: "작가 A", aliases };
  const searchResult = resolveSeries({ title: "연관 검색", contributors: "작가 A", candidates: [baseCandidate] });
  assert.equal(searchResult.status, SeriesResolutionStatus.UNRESOLVED);
  const identityResult = resolveSeries({ title: "동일 표기", contributors: "작가 A", candidates: [baseCandidate] });
  assert.equal(identityResult.status, SeriesResolutionStatus.MATCH);
  assert.equal(identityResult.evidence.some((value) => value.code === "EXACT_TRUSTED_IDENTITY_ALIAS"), true);
  assert.equal(aliases[0].type, SeriesAliasType.IDENTITY_ALIAS);
});

test("redirect writes reject self links, prefix mismatches, and two-node cycles", async () => {
  const repository = new CanonicalCatalogRepository(new RedirectD1());
  await assert.rejects(() => repository.saveRedirect({ oldId: "ser_A", newId: "ser_A", entityType: "SERIES" }), /point to itself/u);
  await assert.rejects(() => repository.saveRedirect({ oldId: "vol_A", newId: "ser_B", entityType: "SERIES" }), /ser_ prefix/u);

  const cycleDb = new RedirectD1([["ser_A", { old_id: "ser_A", new_id: "ser_B", entity_type: "SERIES", reason: "", created_at: "now" }]]);
  const cycleRepository = new CanonicalCatalogRepository(cycleDb);
  await assert.rejects(() => cycleRepository.saveRedirect({ oldId: "ser_B", newId: "ser_A", entityType: "SERIES" }), /cycle/u);
});

test("normal multi-hop redirects resolve to the final canonical ID", async () => {
  const db = new RedirectD1([
    ["ser_A", { old_id: "ser_A", new_id: "ser_B", entity_type: "SERIES", reason: "merge", created_at: "a" }],
    ["ser_B", { old_id: "ser_B", new_id: "ser_C", entity_type: "SERIES", reason: "merge", created_at: "b" }],
  ]);
  const result = await new CanonicalCatalogRepository(db).resolveRedirect("ser_A", { entityType: "SERIES" });
  assert.deepEqual(result, { id: "ser_C", redirected: true, hops: 2 });
});

class RecordingD1 {
  constructor({ allResults = [], firstResult = null, firstResults = [] } = {}) {
    this.calls = [];
    this.allResults = allResults;
    this.firstResult = firstResult;
    this.firstResults = [...firstResults];
  }

  prepare(sql) {
    const call = { sql, args: [] };
    this.calls.push(call);
    return {
      bind: (...args) => {
        call.args = args;
        return {
          run: async () => ({ success: true }),
          first: async () => this.firstResults.length > 0 ? this.firstResults.shift() : this.firstResult,
          all: async () => ({ results: this.allResults }),
        };
      },
    };
  }
}

class RedirectD1 {
  constructor(entries = []) { this.redirects = new Map(entries); }
  prepare(sql) {
    return { bind: (...args) => ({
      first: async () => sql.startsWith("SELECT * FROM catalog_redirects") ? this.redirects.get(args[0]) || null : null,
      all: async () => ({ results: [] }),
      run: async () => {
        if (sql.startsWith("INSERT INTO catalog_redirects")) {
          this.redirects.set(args[0], { old_id: args[0], new_id: args[1], entity_type: args[2], reason: args[3], created_at: args[4] });
        }
        return { success: true };
      },
    }) };
  }
}

function volumeRow(id) {
  return { id, series_id: "ser_test", volume_kind: "NUMBERED", volume_number: 1, volume_label: "1권", sort_order: 1, primary_item_id: null, verification_status: "PENDING", created_at: "a", updated_at: "a" };
}

function itemRow(id, volumeId) {
  return { id, volume_id: volumeId, isbn13: "9780306406157", raw_title: "가상 작품", publisher: "", published_at: "", cover_url: "", edition_class: "NORMAL", verification_status: "VERIFIED", verified_at: null, created_at: "a", updated_at: "a" };
}
