import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { CanonicalCatalogRepository } from "../src/repositories/canonical-catalog-repository.js";
import { persistVerifiedCatalogResult } from "../src/services/canonical-catalog-persistence-service.js";
import { SeriesResolutionStatus } from "../src/domain/series-resolver.js";
import { VolumeKind } from "../src/domain/volume-resolver.js";

const ISBN_A = "9780306406157";
const ISBN_B = "9791133440221";
const CATEGORY = "국내도서>만화/라이트노벨>본격장르만화";
const NOW = "2026-08-29T00:00:00.000Z";

test("non-VERIFIED and malformed results perform zero writes", async () => {
  const { db, repository } = database();
  for (const verification of [{ status: "REJECTED" }, { status: "LOOKUP_FAILED" }, { status: "VERIFIED" }]) {
    const before = db.mutationCount;
    const output = await persistVerifiedCatalogResult({ verification }, { repository });
    assert.equal(output.status, verification.status === "VERIFIED" ? "CONFLICTED" : "SKIPPED");
    assert.equal(db.mutationCount, before);
  }
});

test("MATCH creates a missing Volume and Item atomically and assigns first primary", async () => {
  const context = await matchDatabase();
  const output = await persist(context, { isbn: ISBN_A, number: 7 });
  assert.equal(output.status, "PERSISTED");
  assert.equal(output.createdSeries, false);
  assert.equal(output.createdVolume, true);
  assert.equal(output.createdItem, true);
  assert.equal(output.primaryItemChanged, true);
  assert.equal((await context.repository.getVolumeById(output.volumeId)).primaryItemId, output.itemId);
  assert.equal((await context.repository.getItemByIsbn(ISBN_A)).volumeId, output.volumeId);
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM catalog_verification_events"), 1);
});

test("existing logical Volume receives multiple ISBNs without replacing its primary", async () => {
  const context = await matchDatabase();
  await seedVolume(context.repository, "vol_existing", 7);
  const first = await persist(context, { isbn: ISBN_A, number: 7 });
  const second = await persist(context, { isbn: ISBN_B, number: 7 });
  assert.equal(first.volumeId, "vol_existing");
  assert.equal(second.volumeId, "vol_existing");
  assert.equal(second.primaryItemChanged, false);
  assert.equal((await context.repository.getVolumeById("vol_existing")).primaryItemId, first.itemId);
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_volumes"), 1);
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_items"), 2);
});

test("same ISBN is idempotent but a different canonical mapping conflicts", async () => {
  const context = await matchDatabase();
  const first = await persist(context, { isbn: ISBN_A, number: 7 });
  const second = await persist(context, { isbn: ISBN_A, number: 7 });
  assert.equal(second.status, "ALREADY_PRESENT");
  assert.equal(second.itemId, first.itemId);
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_items"), 1);
  const conflict = await persist(context, { isbn: ISBN_A, number: 8 });
  assert.equal(conflict.status, "CONFLICTED");
  assert.equal(conflict.conflicts[0].code, "ISBN_CANONICAL_MAPPING_CONFLICT");
});

test("Volume redirect makes an existing ISBN mapping idempotent", async () => {
  const context = await matchDatabase();
  await context.repository.createSeries({ id: "ser_old", title: "가상 모험 구 ID", normalizedTitle: "가상 모험 구 id", authorDisplay: "가상 작가", authorKey: "가상 작가", category: CATEGORY, now: NOW });
  await seedVolume(context.repository, "vol_old", 7, "ser_old");
  await seedVolume(context.repository, "vol_new", 7);
  await context.repository.createItem({ id: "item_old", volumeId: "vol_old", isbn13: ISBN_A, rawTitle: "가상 모험 7권", editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
  await context.repository.saveRedirect({ oldId: "ser_old", newId: "ser_existing", entityType: "SERIES", createdAt: NOW });
  await context.repository.saveRedirect({ oldId: "vol_old", newId: "vol_new", entityType: "VOLUME", createdAt: NOW });
  const output = await persist(context, { isbn: ISBN_A, number: 7 });
  assert.equal(output.status, "ALREADY_PRESENT");
  assert.equal(output.volumeId, "vol_new");
});

test("logical label, fractional, and zero Volumes reuse or create correctly", async () => {
  const context = await matchDatabase();
  await context.repository.createVolume({ id: "vol_top", seriesId: "ser_existing", volumeKind: "LABELED", volumeNumber: null, volumeLabel: "상권", sortOrder: 1, verificationStatus: "VERIFIED", now: NOW });
  await context.repository.createVolume({ id: "vol_half", seriesId: "ser_existing", volumeKind: "FRACTIONAL", volumeNumber: null, volumeLabel: "7.5", sortOrder: 7.5, verificationStatus: "VERIFIED", now: NOW });
  assert.equal((await persist(context, { isbn: ISBN_A, kind: "LABELED", label: "상", number: null, sort: 1 })).volumeId, "vol_top");
  assert.equal((await persist(context, { isbn: ISBN_B, kind: "FRACTIONAL", label: "7.50", number: null, sort: 7.5 })).volumeId, "vol_half");
  const zero = await persist(context, { isbn: "9791142343780", number: 0 });
  assert.equal(zero.status, "PERSISTED");
  assert.equal((await context.repository.getVolumeById(zero.volumeId)).volumeNumber, 0);
});

test("duplicate logical Volumes and missing sort order stop without writes", async () => {
  const context = await matchDatabase();
  await seedVolume(context.repository, "vol_7a", 7);
  const originalList = context.repository.listVolumesBySeriesId.bind(context.repository);
  context.repository.listVolumesBySeriesId = async (seriesId) => {
    const values = await originalList(seriesId);
    return seriesId === "ser_existing" ? [...values, { ...values[0], id: "vol_legacy_duplicate" }] : values;
  };
  const before = context.db.mutationCount;
  const duplicate = await persist(context, { isbn: ISBN_A, number: 7 });
  assert.equal(duplicate.status, "CONFLICTED");
  assert.equal(duplicate.conflicts[0].code, "DUPLICATE_LOGICAL_VOLUME");
  const missingSort = await persist(context, { isbn: ISBN_A, number: 8, sort: null });
  assert.equal(missingSort.status, "CONFLICTED");
  assert.equal(missingSort.conflicts[0].code, "MISSING_VOLUME_SORT_ORDER");
  assert.equal(context.db.mutationCount, before);
});

test("NEW_SERIES creates opaque entities when current state remains new", async () => {
  const context = database();
  const output = await persist(context, { isbn: ISBN_A, number: 1, newSeries: true });
  assert.equal(output.status, "PERSISTED");
  assert.match(output.seriesId, /^ser_[0-9a-f-]{36}$/u);
  assert.match(output.volumeId, /^vol_[0-9a-f-]{36}$/u);
  assert.match(output.itemId, /^item_[0-9a-f-]{36}$/u);
  assert.equal((await context.repository.getSeriesById(output.seriesId)).title, "가상 모험");
});

test("NEW_SERIES revalidation reuses a newly matching Series", async () => {
  const context = await matchDatabase();
  const output = await persist(context, { isbn: ISBN_A, number: 1, newSeries: true });
  assert.equal(output.status, "PERSISTED");
  assert.equal(output.seriesId, "ser_existing");
  assert.equal(output.createdSeries, false);
});

test("ambiguous NEW_SERIES current state and missing MATCH target do not write", async () => {
  const context = await matchDatabase();
  await context.repository.createSeries({ id: "ser_second", title: "가상 모험", normalizedTitle: "가상 모험", authorDisplay: "가상 작가", authorKey: "가상 작가", category: CATEGORY, now: NOW });
  const before = context.db.mutationCount;
  const ambiguous = await persist(context, { isbn: ISBN_A, number: 1, newSeries: true });
  assert.equal(ambiguous.status, "CONFLICTED");
  assert.equal(ambiguous.conflicts[0].code, "SERIES_STATE_CHANGED_TO_UNRESOLVED");
  const missing = await persist({ ...context, expectedSeries: { status: "MATCH", seriesId: "ser_missing" } }, { isbn: ISBN_A, number: 1 });
  assert.equal(missing.status, "CONFLICTED");
  assert.equal(missing.conflicts[0].code, "SERIES_TARGET_MISSING");
  assert.equal(context.db.mutationCount, before);
});

for (const [name, pattern] of [
  ["Item insert", /INSERT INTO canonical_items/u],
  ["primary update", /UPDATE canonical_volumes SET primary_item_id/u],
  ["verification event", /INSERT INTO catalog_verification_events/u],
]) {
  test(`${name} failure rolls back the complete atomic write plan`, async () => {
    const context = database();
    context.db.failPattern = pattern;
    const output = await persist(context, { isbn: ISBN_A, number: 1, newSeries: true });
    assert.equal(output.status, "CONFLICTED");
    assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_series"), 0);
    assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_volumes"), 0);
    assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_items"), 0);
    assert.equal(context.sql.scalar("SELECT COUNT(*) FROM catalog_verification_events"), 0);
  });
}

test("UNIQUE race recovery distinguishes same and different mappings", async () => {
  for (const same of [true, false]) {
    const context = await matchDatabase();
    await seedVolume(context.repository, "vol_target", 7);
    if (!same) await seedVolume(context.repository, "vol_other", 8);
    const baseCommit = context.repository.commitVerifiedCatalogWritePlan.bind(context.repository);
    context.repository.commitVerifiedCatalogWritePlan = async (plan) => {
      await context.repository.createItem({ id: "item_racer", volumeId: same ? "vol_target" : "vol_other", isbn13: ISBN_A, rawTitle: "racer", editionClass: "NORMAL", verificationStatus: "VERIFIED", now: NOW });
      return baseCommit(plan);
    };
    const output = await persist(context, { isbn: ISBN_A, number: 7 });
    assert.equal(output.status, same ? "ALREADY_PRESENT" : "CONFLICTED");
    assert.equal(output.conflicts[0]?.code, same ? undefined : "ISBN_CANONICAL_MAPPING_CONFLICT");
  }
});

test("Series redirect persists only under the final canonical Series", async () => {
  const context = database();
  await context.repository.createSeries({ id: "ser_new", title: "가상 모험", normalizedTitle: "가상 모험", authorDisplay: "가상 작가", authorKey: "가상 작가", category: CATEGORY, now: NOW });
  await context.repository.saveRedirect({ oldId: "ser_old", newId: "ser_new", entityType: "SERIES", createdAt: NOW });
  const output = await persist({ ...context, expectedSeries: { status: "MATCH", seriesId: "ser_old" } }, { isbn: ISBN_A, number: 7 });
  assert.equal(output.status, "PERSISTED");
  assert.equal(output.seriesId, "ser_new");
  assert.equal((await context.repository.getVolumeById(output.volumeId)).seriesId, "ser_new");
});

test("redirect errors stop all writes", async () => {
  const context = await matchDatabase();
  context.repository.resolveRedirect = async () => { throw new Error("cycle"); };
  const before = context.db.mutationCount;
  const output = await persist(context, { isbn: ISBN_A, number: 7 });
  assert.equal(output.status, "CONFLICTED");
  assert.equal(output.conflicts[0].code, "REDIRECT_RESOLUTION_FAILED");
  assert.equal(context.db.mutationCount, before);
});

test("S5 Volume and Series resolution are authoritative over caller context", async () => {
  const context = await matchDatabase();
  await context.repository.createSeries({ id: "ser_other", title: "다른 모험", normalizedTitle: "다른 모험", authorDisplay: "다른 작가", authorKey: "다른 작가", category: CATEGORY, now: NOW });
  const volumeMismatch = buildInput(context, { isbn: ISBN_A, number: 7 });
  volumeMismatch.expectedVolume = { ...volumeMismatch.expectedVolume, volumeNumber: 8, volumeLabel: "8", sortOrderCandidate: 8 };
  const before = context.db.mutationCount;
  const volumeOutput = await persistVerifiedCatalogResult(volumeMismatch, { repository: context.repository });
  assert.equal(volumeOutput.status, "CONFLICTED");
  assert.equal(volumeOutput.conflicts[0].code, "VERIFICATION_CONTEXT_MISMATCH");
  assert.equal(volumeOutput.conflicts[0].verifiedVolumeKey, "numbered:7");
  assert.equal(volumeOutput.conflicts[0].expectedVolumeKey, "numbered:8");

  const seriesMismatch = buildInput(context, { isbn: ISBN_A, number: 7 });
  seriesMismatch.expectedSeries = { status: "MATCH", seriesId: "ser_other" };
  const seriesOutput = await persistVerifiedCatalogResult(seriesMismatch, { repository: context.repository });
  assert.equal(seriesOutput.status, "CONFLICTED");
  assert.equal(seriesOutput.conflicts[0].code, "VERIFICATION_CONTEXT_MISMATCH");

  const newMismatch = buildInput(context, { isbn: ISBN_A, number: 7, newSeries: true });
  newMismatch.expectedSeries = { status: "MATCH", seriesId: "ser_existing", canonicalTitle: "가상 모험" };
  const newOutput = await persistVerifiedCatalogResult(newMismatch, { repository: context.repository });
  assert.equal(newOutput.status, "CONFLICTED");
  assert.equal(context.db.mutationCount, before);
});

test("verification and expected Series IDs may differ when redirects share a final target", async () => {
  const context = await matchDatabase();
  await context.repository.saveRedirect({ oldId: "ser_old", newId: "ser_existing", entityType: "SERIES", createdAt: NOW });
  const input = buildInput(context, { isbn: ISBN_A, number: 7 });
  input.verification.seriesResolution.seriesId = "ser_old";
  input.expectedSeries = { status: "MATCH", seriesId: "ser_existing" };
  const output = await persistVerifiedCatalogResult(input, { repository: context.repository });
  assert.equal(output.status, "PERSISTED");
  assert.equal(output.seriesId, "ser_existing");
});

test("cross-Series Volume redirects are rejected unless Series redirects share the final graph", async () => {
  const context = await matchDatabase();
  await context.repository.createSeries({ id: "ser_B", title: "B 작품", normalizedTitle: "b 작품", authorDisplay: "작가 B", authorKey: "작가 b", category: CATEGORY, now: NOW });
  await seedVolume(context.repository, "vol_A7", 7, "ser_existing");
  await seedVolume(context.repository, "vol_B7", 7, "ser_B");
  await context.repository.saveRedirect({ oldId: "vol_A7", newId: "vol_B7", entityType: "VOLUME", createdAt: NOW });
  const blocked = await persist(context, { isbn: ISBN_A, number: 7 });
  assert.equal(blocked.status, "CONFLICTED");
  assert.equal(blocked.conflicts[0].code, "VOLUME_REDIRECT_SERIES_CONFLICT");
  await context.repository.saveRedirect({ oldId: "ser_existing", newId: "ser_B", entityType: "SERIES", createdAt: NOW });
  const allowedInput = buildInput(context, { isbn: ISBN_A, number: 7 });
  allowedInput.verification.seriesResolution.seriesId = "ser_existing";
  allowedInput.expectedSeries = { status: "MATCH", seriesId: "ser_B" };
  const allowed = await persistVerifiedCatalogResult(allowedInput, { repository: context.repository });
  assert.equal(allowed.status, "PERSISTED");
  assert.equal(allowed.volumeId, "vol_B7");
});

test("0009 backfills S4-compatible logical keys and rejects silent duplicates", () => {
  const sql = migratedThrough0008();
  insertLegacyVolume(sql, "vol_n", "ser_a", "NUMBERED", 0, "0");
  insertLegacyVolume(sql, "vol_f", "ser_a", "FRACTIONAL", null, "7.50");
  insertLegacyVolume(sql, "vol_l", "ser_a", "LABELED", null, "상권");
  sql.exec(readFileSync(new URL("../migrations/0009_canonical_persistence_guards.sql", import.meta.url), "utf8"));
  const rows = sql.prepare("SELECT id, logical_key FROM canonical_volumes ORDER BY id").all();
  assert.deepEqual(rows.map((row) => [row.id, row.logical_key]), [["vol_f", "fractional:7.5"], ["vol_l", "labeled:상"], ["vol_n", "numbered:0"]]);

  const duplicate = migratedThrough0008();
  insertLegacyVolume(duplicate, "vol_a", "ser_a", "LABELED", null, "상");
  insertLegacyVolume(duplicate, "vol_b", "ser_a", "LABELED", null, "상권");
  assert.throws(() => duplicate.exec(readFileSync(new URL("../migrations/0009_canonical_persistence_guards.sql", import.meta.url), "utf8")), /UNIQUE constraint failed/u);

  const malformed = migratedThrough0008();
  insertLegacyVolume(malformed, "vol_bad_shape", "ser_a", "FRACTIONAL", 7, "7.5");
  assert.throws(() => malformed.exec(readFileSync(new URL("../migrations/0009_canonical_persistence_guards.sql", import.meta.url), "utf8")), /CHECK constraint failed/u);
});

for (const scenario of [
  { name: "numbered", options: { number: 7 }, competitor: { volumeKind: "NUMBERED", volumeNumber: 7, volumeLabel: "7", logicalKey: "numbered:7", sortOrder: 7 } },
  { name: "labeled", options: { kind: "LABELED", label: "상", number: null, sort: 1 }, competitor: { volumeKind: "LABELED", volumeNumber: null, volumeLabel: "상권", logicalKey: "labeled:상", sortOrder: 1 } },
  { name: "fractional", options: { kind: "FRACTIONAL", label: "7.50", number: null, sort: 7.5 }, competitor: { volumeKind: "FRACTIONAL", volumeNumber: null, volumeLabel: "7.5", logicalKey: "fractional:7.5", sortOrder: 7.5 } },
]) {
  test(`${scenario.name} logical Volume race recovers to one Volume and preserves first primary`, async () => {
    const context = await matchDatabase();
    const baseCommit = context.repository.commitVerifiedCatalogWritePlan.bind(context.repository);
    let raced = false;
    context.repository.commitVerifiedCatalogWritePlan = async (plan) => {
      if (!raced) {
        raced = true;
        const volumeId = `vol_racer_${scenario.name}`;
        const itemId = `item_racer_${scenario.name}`;
        await baseCommit({
          volume: { id: volumeId, seriesId: "ser_existing", ...scenario.competitor, verificationStatus: "VERIFIED", createdAt: NOW, updatedAt: NOW },
          item: { id: itemId, volumeId, isbn13: ISBN_A, rawTitle: "racer", editionClass: "NORMAL", verificationStatus: "VERIFIED", verifiedAt: NOW, createdAt: NOW, updatedAt: NOW },
          primaryItem: { volumeId, itemId, updatedAt: NOW },
          verificationEvent: { id: `verify_racer_${scenario.name}`, entityType: "ITEM", entityId: itemId, status: "VERIFIED", evidence: [], createdAt: NOW },
        });
      }
      return baseCommit(plan);
    };
    const output = await persist(context, { ...scenario.options, isbn: ISBN_B });
    assert.equal(output.status, "PERSISTED");
    assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_volumes"), 1);
    assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_items"), 2);
    const volume = await context.repository.getVolumeById(output.volumeId);
    assert.equal(volume.primaryItemId, `item_racer_${scenario.name}`);
    assert.equal(output.primaryItemChanged, false);
  });
}

test("NEW_SERIES creation guard race re-resolves and reuses one graph", async () => {
  const context = database();
  const baseCommit = context.repository.commitVerifiedCatalogWritePlan.bind(context.repository);
  let raced = false;
  context.repository.commitVerifiedCatalogWritePlan = async (plan) => {
    if (!raced) {
      raced = true;
      await baseCommit(competitorNewSeriesPlan(plan, ISBN_A));
    }
    return baseCommit(plan);
  };
  const output = await persist(context, { isbn: ISBN_B, number: 1, newSeries: true });
  assert.equal(output.status, "PERSISTED");
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_series"), 1);
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_volumes"), 1);
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_items"), 2);
  assert.equal(output.seriesId, "ser_racer");
});

test("creation guard collision without an S3 MATCH never creates a duplicate Series", async () => {
  const context = database();
  const input = buildInput(context, { isbn: ISBN_B, number: 1, newSeries: true });
  const guard = "가상 모험::가상 작가::MANGA";
  await context.repository.createSeries({ id: "ser_collision", creationGuardKey: guard, title: "가상 모험", normalizedTitle: "가상 모험", authorDisplay: "충돌 작가", authorKey: "충돌 작가", category: CATEGORY, now: NOW });
  const output = await persistVerifiedCatalogResult(input, { repository: context.repository });
  assert.equal(output.status, "CONFLICTED");
  assert.equal(output.conflicts[0].code, "SERIES_STATE_CHANGED_TO_UNRESOLVED");
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_series"), 1);
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_items"), 0);
});

test("same-ISBN NEW_SERIES race returns the racer's real graph when equivalent", async () => {
  const context = database();
  const baseCommit = context.repository.commitVerifiedCatalogWritePlan.bind(context.repository);
  let raced = false;
  context.repository.commitVerifiedCatalogWritePlan = async (plan) => {
    if (!raced) {
      raced = true;
      await baseCommit(competitorNewSeriesPlan(plan, ISBN_A));
    }
    return baseCommit(plan);
  };
  const output = await persist(context, { isbn: ISBN_A, number: 1, newSeries: true });
  assert.equal(output.status, "ALREADY_PRESENT");
  assert.equal(output.seriesId, "ser_racer");
  assert.equal(output.volumeId, "vol_racer");
  assert.equal(output.itemId, "item_racer");
});

test("same-ISBN NEW_SERIES race with a different graph conflicts", async () => {
  const context = database();
  const baseCommit = context.repository.commitVerifiedCatalogWritePlan.bind(context.repository);
  let raced = false;
  context.repository.commitVerifiedCatalogWritePlan = async (plan) => {
    if (!raced) {
      raced = true;
      await baseCommit({
        series: { ...plan.series, id: "ser_other_racer", title: "다른 작품", normalizedTitle: "다른 작품", creationGuardKey: "다른 작품::다른 작가::MANGA", authorDisplay: "다른 작가", authorKey: "다른 작가" },
        volume: { ...plan.volume, id: "vol_other_racer", seriesId: "ser_other_racer", volumeNumber: 8, volumeLabel: "8", logicalKey: "numbered:8", sortOrder: 8 },
        item: { ...plan.item, id: "item_other_racer", volumeId: "vol_other_racer", isbn13: ISBN_A },
        primaryItem: { volumeId: "vol_other_racer", itemId: "item_other_racer", updatedAt: NOW },
        verificationEvent: { id: "verify_other_racer", entityType: "ITEM", entityId: "item_other_racer", status: "VERIFIED", evidence: [], createdAt: NOW },
      });
    }
    return baseCommit(plan);
  };
  const output = await persist(context, { isbn: ISBN_A, number: 1, newSeries: true });
  assert.equal(output.status, "CONFLICTED");
  assert.equal(output.conflicts[0].code, "ISBN_CANONICAL_MAPPING_CONFLICT");
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_series"), 1);
});

test("canonical uniqueness recovery retries at most once", async () => {
  const context = await matchDatabase();
  let calls = 0;
  context.repository.commitVerifiedCatalogWritePlan = async () => { calls += 1; throw new Error("UNIQUE constraint failed: synthetic race"); };
  const output = await persist(context, { isbn: ISBN_A, number: 7 });
  assert.equal(output.status, "CONFLICTED");
  assert.equal(output.conflicts[0].code, "CONCURRENT_CANONICAL_STATE_CHANGED");
  assert.equal(calls, 2);
  assert.equal(context.sql.scalar("SELECT COUNT(*) FROM canonical_items"), 0);
});

test("createVolume derives logical identity and rejects a caller mismatch before writing", async () => {
  const context = await matchDatabase();
  const explicit = await context.repository.createVolume({
    id: "vol_explicit_7", seriesId: "ser_existing", volumeKind: "NUMBERED", volumeNumber: 7,
    volumeLabel: "7", logicalKey: "numbered:7", sortOrder: 7, verificationStatus: "VERIFIED", now: NOW,
  });
  assert.equal(explicit.logicalKey, "numbered:7");
  const derived = await context.repository.createVolume({
    id: "vol_derived_8", seriesId: "ser_existing", volumeKind: "NUMBERED", volumeNumber: 8,
    volumeLabel: "8", sortOrder: 8, verificationStatus: "VERIFIED", now: NOW,
  });
  assert.equal(derived.logicalKey, "numbered:8");
  const before = context.db.mutationCount;
  await assert.rejects(() => context.repository.createVolume({
    id: "vol_bad_key", seriesId: "ser_existing", volumeKind: "NUMBERED", volumeNumber: 9,
    volumeLabel: "9", logicalKey: "numbered:8", sortOrder: 9, verificationStatus: "VERIFIED", now: NOW,
  }), /VOLUME_LOGICAL_KEY_MISMATCH/u);
  assert.equal(context.db.mutationCount, before);
});

test("createVolume enforces every supported canonical Volume shape before writing", async () => {
  const context = await matchDatabase();
  const valid = [
    { id: "vol_shape_n7", volumeKind: "NUMBERED", volumeNumber: 7, volumeLabel: "7", sortOrder: 7 },
    { id: "vol_shape_n0", volumeKind: "NUMBERED", volumeNumber: 0, volumeLabel: "0", sortOrder: 0 },
    { id: "vol_shape_f", volumeKind: "FRACTIONAL", volumeNumber: null, volumeLabel: "7.5", sortOrder: 7.5 },
    { id: "vol_shape_l", volumeKind: "LABELED", volumeNumber: null, volumeLabel: "상", sortOrder: 1 },
    { id: "vol_shape_a", volumeKind: "ALPHANUMERIC", volumeNumber: null, volumeLabel: "A", sortOrder: 1 },
  ];
  for (const volume of valid) {
    const created = await context.repository.createVolume({ ...volume, seriesId: "ser_existing", verificationStatus: "VERIFIED", now: NOW });
    assert.ok(created.logicalKey);
  }

  const invalid = [
    [{ volumeKind: "NUMBERED", volumeNumber: 7.5, volumeLabel: "7.5" }, /NUMBERED_VOLUME_REQUIRES_NONNEGATIVE_INTEGER/u],
    [{ volumeKind: "NUMBERED", volumeNumber: -1, volumeLabel: "-1" }, /NUMBERED_VOLUME_REQUIRES_NONNEGATIVE_INTEGER/u],
    [{ volumeKind: "NUMBERED", volumeNumber: null, volumeLabel: "?" }, /NUMBERED_VOLUME_REQUIRES_NONNEGATIVE_INTEGER/u],
    [{ volumeKind: "FRACTIONAL", volumeNumber: 7, volumeLabel: "7.5" }, /NON_NUMBERED_VOLUME_NUMBER_MUST_BE_NULL/u],
    [{ volumeKind: "LABELED", volumeNumber: 1, volumeLabel: "상" }, /NON_NUMBERED_VOLUME_NUMBER_MUST_BE_NULL/u],
    [{ volumeKind: "ALPHANUMERIC", volumeNumber: 1, volumeLabel: "A" }, /NON_NUMBERED_VOLUME_NUMBER_MUST_BE_NULL/u],
    [{ volumeKind: "UNKNOWN", volumeNumber: null, volumeLabel: "?" }, /UNSUPPORTED_VOLUME_KIND/u],
  ];
  const before = context.db.mutationCount;
  for (const [volume, expected] of invalid) {
    await assert.rejects(() => context.repository.createVolume({
      id: `vol_invalid_${volume.volumeKind}_${String(volume.volumeNumber)}`, seriesId: "ser_existing", ...volume,
      sortOrder: 1, verificationStatus: "VERIFIED", now: NOW,
    }), expected);
  }
  assert.equal(context.db.mutationCount, before);
});

test("atomic write plans reject a mismatched Volume logical key before batch execution", async () => {
  const context = await matchDatabase();
  const before = context.db.mutationCount;
  await assert.rejects(() => context.repository.commitVerifiedCatalogWritePlan({
    volume: {
      id: "vol_bad_plan", seriesId: "ser_existing", volumeKind: "NUMBERED", volumeNumber: 7,
      volumeLabel: "7", logicalKey: "numbered:8", sortOrder: 7, verificationStatus: "VERIFIED",
      createdAt: NOW, updatedAt: NOW,
    },
  }), /VOLUME_LOGICAL_KEY_MISMATCH/u);
  assert.equal(context.db.mutationCount, before);
});

test("atomic write plans reject malformed numbered and non-numbered shapes before batch execution", async () => {
  const context = await matchDatabase();
  const malformed = [
    { id: "vol_plan_fractional", volumeKind: "FRACTIONAL", volumeNumber: 7, volumeLabel: "7.5", sortOrder: 7.5 },
    { id: "vol_plan_numbered", volumeKind: "NUMBERED", volumeNumber: 7.5, volumeLabel: "7.5", sortOrder: 7.5 },
  ];
  const before = context.db.mutationCount;
  for (const volume of malformed) {
    await assert.rejects(() => context.repository.commitVerifiedCatalogWritePlan({
      volume: { ...volume, seriesId: "ser_existing", verificationStatus: "VERIFIED", createdAt: NOW, updatedAt: NOW },
    }), /(?:NON_NUMBERED_VOLUME_NUMBER_MUST_BE_NULL|NUMBERED_VOLUME_REQUIRES_NONNEGATIVE_INTEGER)/u);
  }
  assert.equal(context.db.mutationCount, before);
});

test("Volume metadata updates preserve logical identity while allowing representation corrections", async () => {
  const context = await matchDatabase();
  await context.repository.createVolume({ id: "vol_numbered", seriesId: "ser_existing", volumeKind: "NUMBERED", volumeNumber: 7, volumeLabel: "7", sortOrder: 7, verificationStatus: "PENDING", now: NOW });
  await assert.rejects(() => context.repository.updateVolumeMetadata("vol_numbered", { volumeNumber: 8, volumeLabel: "8" }), /VOLUME_LOGICAL_IDENTITY_IMMUTABLE/u);
  const metadataOnly = await context.repository.updateVolumeMetadata("vol_numbered", { sortOrder: 7.1, verificationStatus: "VERIFIED", updatedAt: NOW });
  assert.equal(metadataOnly.logicalKey, "numbered:7");
  assert.equal(metadataOnly.verificationStatus, "VERIFIED");
  await assert.rejects(() => context.repository.updateVolumeMetadata("vol_numbered", { seriesId: "ser_other" }), /VOLUME_SERIES_IMMUTABLE/u);
  await assert.rejects(() => context.repository.updateVolumeMetadata("vol_numbered", { logicalKey: "numbered:8" }), /VOLUME_LOGICAL_KEY_DIRECT_UPDATE_FORBIDDEN/u);
  await assert.rejects(() => context.repository.updateVolumeMetadata("vol_numbered", { volumeNumber: 7.5 }), /NUMBERED_VOLUME_REQUIRES_NONNEGATIVE_INTEGER/u);

  await context.repository.createVolume({ id: "vol_labeled", seriesId: "ser_existing", volumeKind: "LABELED", volumeNumber: null, volumeLabel: "상권", sortOrder: 1, verificationStatus: "VERIFIED", now: NOW });
  const labeled = await context.repository.updateVolumeMetadata("vol_labeled", { volumeLabel: "상", updatedAt: NOW });
  assert.equal(labeled.logicalKey, "labeled:상");
  await assert.rejects(() => context.repository.updateVolumeMetadata("vol_labeled", { volumeLabel: "하" }), /VOLUME_LOGICAL_IDENTITY_IMMUTABLE/u);
  await assert.rejects(() => context.repository.updateVolumeMetadata("vol_labeled", { volumeNumber: 1 }), /NON_NUMBERED_VOLUME_NUMBER_MUST_BE_NULL/u);

  await context.repository.createVolume({ id: "vol_fractional", seriesId: "ser_existing", volumeKind: "FRACTIONAL", volumeNumber: null, volumeLabel: "7.50", sortOrder: 7.5, verificationStatus: "VERIFIED", now: NOW });
  const fractional = await context.repository.updateVolumeMetadata("vol_fractional", { volumeLabel: "7.5", updatedAt: NOW });
  assert.equal(fractional.logicalKey, "fractional:7.5");
  await assert.rejects(() => context.repository.updateVolumeMetadata("vol_fractional", { volumeLabel: "8.5" }), /VOLUME_LOGICAL_IDENTITY_IMMUTABLE/u);
  await assert.rejects(() => context.repository.updateVolumeMetadata("vol_fractional", { volumeNumber: 7 }), /NON_NUMBERED_VOLUME_NUMBER_MUST_BE_NULL/u);
});

test("0009 DB guards reject mismatched direct INSERT and stale-key identity UPDATE", async () => {
  const context = await matchDatabase();
  assert.throws(() => context.rawSql.prepare(`INSERT INTO canonical_volumes
    (id, series_id, volume_kind, volume_number, volume_label, logical_key, sort_order, primary_item_id, verification_status, created_at, updated_at)
    VALUES (?, ?, 'NUMBERED', 7, '7', 'numbered:8', 7, NULL, 'VERIFIED', ?, ?)`)
    .run("vol_direct_bad", "ser_existing", NOW, NOW), /logical_key mismatch/u);
  await seedVolume(context.repository, "vol_direct_update", 7);
  assert.throws(() => context.rawSql.prepare("UPDATE canonical_volumes SET volume_number = 8, volume_label = '8' WHERE id = ?")
    .run("vol_direct_update"), /logical identity mismatch/u);
});

test("0009 DB structural guards reject malformed shapes and allow direct NUMBERED zero", async () => {
  const context = await matchDatabase();
  const insert = context.rawSql.prepare(`INSERT INTO canonical_volumes
    (id, series_id, volume_kind, volume_number, volume_label, logical_key, sort_order, primary_item_id, verification_status, created_at, updated_at)
    VALUES (?, 'ser_existing', ?, ?, ?, ?, ?, NULL, 'VERIFIED', ?, ?)`);
  const malformed = [
    ["vol_db_nfrac", "NUMBERED", 7.5, "7.5", "numbered:7.5", 7.5],
    ["vol_db_fnum", "FRACTIONAL", 7, "7.5", "fractional:7.5", 7.5],
    ["vol_db_lnum", "LABELED", 1, "상", "labeled:상", 1],
    ["vol_db_anum", "ALPHANUMERIC", 1, "A", "alphanumeric:a", 1],
  ];
  for (const values of malformed) assert.throws(() => insert.run(...values, NOW, NOW), /shape invalid/u);
  insert.run("vol_db_zero", "NUMBERED", 0, "0", "numbered:0", 0, NOW, NOW);
  assert.equal(context.sql.scalar("SELECT volume_number FROM canonical_volumes WHERE id = 'vol_db_zero'"), 0);
});

async function matchDatabase() {
  const context = database();
  await context.repository.createSeries({ id: "ser_existing", title: "가상 모험", normalizedTitle: "가상 모험", authorDisplay: "가상 작가", authorKey: "가상 작가", category: CATEGORY, now: NOW });
  return context;
}

function database() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys = ON");
  sql.exec(readFileSync(new URL("../migrations/0007_canonical_catalog.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../migrations/0008_series_alias_type.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../migrations/0009_canonical_persistence_guards.sql", import.meta.url), "utf8"));
  const db = new SqliteD1(sql);
  return { rawSql: sql, sql: { scalar: (query) => sql.prepare(query).get()[Object.keys(sql.prepare(query).get())[0]] }, db, repository: new CanonicalCatalogRepository(db), expectedSeries: { status: "MATCH", seriesId: "ser_existing" } };
}

async function seedVolume(repository, id, number, seriesId = "ser_existing") {
  return repository.createVolume({ id, seriesId, volumeKind: "NUMBERED", volumeNumber: number, volumeLabel: String(number), sortOrder: number, verificationStatus: "VERIFIED", now: NOW });
}

async function persist(context, options = {}) {
  return persistVerifiedCatalogResult(buildInput(context, options), { repository: context.repository });
}

function buildInput(context, options = {}) {
  const number = options.number ?? 7;
  const kind = options.kind ?? VolumeKind.NUMBERED;
  const label = options.label ?? String(number);
  const sort = Object.hasOwn(options, "sort") ? options.sort : number;
  const volume = { status: "CONFIRMED", volumeKind: kind, volumeNumber: options.number === null ? null : number, volumeLabel: label, sortOrderCandidate: sort };
  const expectedSeries = options.newSeries ? { status: SeriesResolutionStatus.NEW_SERIES, canonicalTitle: "가상 모험" } : context.expectedSeries;
  const rawTitle = kind === "LABELED" ? `가상 모험 ${label}` : `가상 모험 ${label}권`;
  const verification = {
    status: "VERIFIED", isbn13: options.isbn ?? ISBN_A, rawTitle, author: "가상 작가", publisher: "가상출판", category: CATEGORY,
    publishedAt: "2026-01-01", coverUrl: "https://example.test/cover.jpg", item: { isbn13: options.isbn ?? ISBN_A, rawTitle, editionClass: "NORMAL" },
    seriesResolution: { status: expectedSeries.status, seriesId: expectedSeries.seriesId ?? null }, volumeResolution: volume, evidence: [{ code: "S5_TEST_VERIFIED" }],
  };
  return { verification, expectedSeries, expectedVolume: volume, now: NOW };
}

function migratedThrough0008() {
  const sql = new DatabaseSync(":memory:");
  sql.exec("PRAGMA foreign_keys = ON");
  sql.exec(readFileSync(new URL("../migrations/0007_canonical_catalog.sql", import.meta.url), "utf8"));
  sql.exec(readFileSync(new URL("../migrations/0008_series_alias_type.sql", import.meta.url), "utf8"));
  sql.prepare(`INSERT INTO canonical_series
    (id, identity_key, title, normalized_title, author_display, author_key, category, status, created_at, updated_at)
    VALUES (?, NULL, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?)`)
    .run("ser_a", "가상 모험", "가상 모험", "가상 작가", "가상 작가", CATEGORY, NOW, NOW);
  return sql;
}

function insertLegacyVolume(sql, id, seriesId, kind, number, label) {
  sql.prepare(`INSERT INTO canonical_volumes
    (id, series_id, volume_kind, volume_number, volume_label, sort_order, primary_item_id, verification_status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, 'VERIFIED', ?, ?)`)
    .run(id, seriesId, kind, number, label, number ?? 1, NOW, NOW);
}

function competitorNewSeriesPlan(plan, isbn13) {
  return {
    series: { ...plan.series, id: "ser_racer" },
    volume: { ...plan.volume, id: "vol_racer", seriesId: "ser_racer" },
    item: { ...plan.item, id: "item_racer", volumeId: "vol_racer", isbn13 },
    primaryItem: { volumeId: "vol_racer", itemId: "item_racer", updatedAt: NOW },
    verificationEvent: { id: "verify_racer", entityType: "ITEM", entityId: "item_racer", status: "VERIFIED", evidence: [], createdAt: NOW },
  };
}

class SqliteD1 {
  constructor(database) { this.database = database; this.mutationCount = 0; this.failPattern = null; }
  prepare(sql) { return new SqliteD1Statement(this, sql); }
  async batch(statements) {
    this.database.exec("BEGIN IMMEDIATE");
    try {
      const results = [];
      for (const statement of statements) {
        if (this.failPattern?.test(statement.sql)) throw new Error("injected batch failure");
        results.push(statement.executeRun());
      }
      this.database.exec("COMMIT");
      this.mutationCount += statements.length;
      return results;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }
}

class SqliteD1Statement {
  constructor(owner, sql, args = []) { this.owner = owner; this.sql = sql; this.args = args; }
  bind(...args) { return new SqliteD1Statement(this.owner, this.sql, args); }
  async run() { this.owner.mutationCount += 1; return this.executeRun(); }
  async first() { return this.owner.database.prepare(this.sql).get(...this.args) ?? null; }
  async all() { return { results: this.owner.database.prepare(this.sql).all(...this.args) }; }
  executeRun() { return this.owner.database.prepare(this.sql).run(...this.args); }
}
