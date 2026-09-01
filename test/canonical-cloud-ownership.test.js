import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.js";
import { CanonicalCatalogRepository } from "../src/repositories/canonical-catalog-repository.js";

const NOW = "2026-09-01T00:00:00.000Z";
const SECRET = "s11a-test-secret";
const ISBN = "9780306406157";

test("canonical ownership GET requires authentication", async () => {
  const context = database();
  const response = await worker.fetch(new Request("https://example.test/v1/profile/ownership"), env(context));
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "unauthorized");
});

test("canonical ownership mutation POST requires authentication", async () => {
  const context = database();
  const response = await worker.fetch(jsonRequest("/v1/profile/ownership/mutations", { mutations: [] }), env(context));
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, "unauthorized");
});

test("untouched user GET is safely empty and uninitialized", async () => {
  const context = database();
  const response = await ownershipGet(context);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { revision: 0, initialized: false, ownedVolumeIds: [] });
});

test("owning one exact canonical Volume creates ownership", async () => {
  const context = database();
  createVolume(context, "vol_one", 1);
  const body = await mutate(context, [{ mutationId: "m-one", volumeId: "vol_one", owned: true }]);
  assert.deepEqual(body, { revision: 1, initialized: true, ownedVolumeIds: ["vol_one"] });
});

test("unowning one canonical Volume removes ownership", async () => {
  const context = database();
  createVolume(context, "vol_remove", 1);
  await mutate(context, [{ mutationId: "m-add", volumeId: "vol_remove", owned: true }]);
  const body = await mutate(context, [{ mutationId: "m-remove", volumeId: "vol_remove", owned: false }]);
  assert.deepEqual(body, { revision: 2, initialized: true, ownedVolumeIds: [] });
});

test("owning multiple Volumes returns deterministic sorted IDs", async () => {
  const context = database();
  createVolume(context, "vol_z", 1);
  createVolume(context, "vol_a", 2);
  const body = await mutate(context, [
    { mutationId: "m-z", volumeId: "vol_z", owned: true },
    { mutationId: "m-a", volumeId: "vol_a", owned: true },
  ]);
  assert.deepEqual(body.ownedVolumeIds, ["vol_a", "vol_z"]);
  assert.equal(body.revision, 2);
});

test("mutationId is an idempotency key even when replay fields differ", async () => {
  const context = database();
  createVolume(context, "vol_idempotent", 1);
  await mutate(context, [{ mutationId: "same-id", volumeId: "vol_idempotent", owned: true }]);
  const body = await mutate(context, [{ mutationId: "same-id", volumeId: "not an id", owned: "invalid" }]);
  assert.deepEqual(body, { revision: 1, initialized: true, ownedVolumeIds: ["vol_idempotent"] });
});

test("duplicate mutationId does not increment revision", async () => {
  const context = database();
  createVolume(context, "vol_duplicate", 1);
  const first = await mutate(context, [{ mutationId: "duplicate", volumeId: "vol_duplicate", owned: true }]);
  const second = await mutate(context, [{ mutationId: "duplicate", volumeId: "vol_duplicate", owned: true }]);
  assert.equal(first.revision, 1);
  assert.equal(second.revision, 1);
});

test("new mutations are applied in request order", async () => {
  const context = database();
  createVolume(context, "vol_order", 1);
  const body = await mutate(context, [
    { mutationId: "order-1", volumeId: "vol_order", owned: true },
    { mutationId: "order-2", volumeId: "vol_order", owned: false },
    { mutationId: "order-3", volumeId: "vol_order", owned: true },
  ]);
  assert.deepEqual(body.ownedVolumeIds, ["vol_order"]);
  assert.equal(body.revision, 3);
});

test("exactly 100 mutations are accepted", async () => {
  const context = database();
  const mutations = [];
  for (let index = 0; index < 100; index += 1) {
    const volumeId = `vol_bulk_${String(index).padStart(3, "0")}`;
    createVolume(context, volumeId, index);
    mutations.push({ mutationId: `bulk-${index}`, volumeId, owned: true });
  }
  const body = await mutate(context, mutations);
  assert.equal(body.revision, 100);
  assert.equal(body.ownedVolumeIds.length, 100);
});

test("more than 100 mutations are rejected without writes", async () => {
  const context = database();
  const mutations = Array.from({ length: 101 }, (_, index) => ({ mutationId: `too-many-${index}`, volumeId: "vol_unused", owned: true }));
  const response = await mutationResponse(context, mutations);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "TOO_MANY_MUTATIONS");
  assert.equal(count(context, "user_ownership_mutations"), 0);
});

test("malformed volumeId is rejected", async () => {
  const context = database();
  const response = await mutationResponse(context, [{ mutationId: "bad-volume", volumeId: "9780306406157", owned: true }]);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "INVALID_VOLUME_ID");
});

test("unknown canonical Volume is rejected", async () => {
  const context = database();
  const response = await mutationResponse(context, [{ mutationId: "unknown", volumeId: "vol_unknown", owned: true }]);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "CANONICAL_VOLUME_NOT_FOUND");
});

test("malformed mutation is rejected", async () => {
  const context = database();
  const response = await mutationResponse(context, [{ volumeId: "vol_missing_id", owned: true }]);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "INVALID_MUTATION_ID");
});

test("one invalid unseen mutation rejects the atomic batch and persists none", async () => {
  const context = database();
  createVolume(context, "vol_atomic", 1);
  const response = await mutationResponse(context, [
    { mutationId: "atomic-valid", volumeId: "vol_atomic", owned: true },
    { mutationId: "atomic-invalid", volumeId: "vol_missing", owned: true },
  ]);
  assert.equal(response.status, 404);
  assert.equal(count(context, "user_owned_volumes"), 0);
  assert.equal(count(context, "user_ownership_mutations"), 0);
  assert.equal(count(context, "user_ownership_state"), 0);
});

test("owning an old Volume redirect stores and exposes only the final ID", async () => {
  const context = database();
  createVolume(context, "vol_new", 1);
  redirect(context, "vol_old", "vol_new");
  const body = await mutate(context, [{ mutationId: "redirect-own", volumeId: "vol_old", owned: true }]);
  assert.deepEqual(body.ownedVolumeIds, ["vol_new"]);
  assert.deepEqual(rows(context, "SELECT volume_id FROM user_owned_volumes").map((row) => ({ ...row })), [{ volume_id: "vol_new" }]);
});

test("GET normalizes a historical redirected ownership row", async () => {
  const context = database();
  createVolume(context, "vol_history_new", 1);
  redirect(context, "vol_history_old", "vol_history_new");
  rawOwnership(context, 1, "vol_history_old");
  const body = await (await ownershipGet(context)).json();
  assert.deepEqual(body.ownedVolumeIds, ["vol_history_new"]);
});

test("GET deduplicates old and final redirected ownership rows", async () => {
  const context = database();
  createVolume(context, "vol_dedup_new", 1);
  redirect(context, "vol_dedup_old", "vol_dedup_new");
  rawOwnership(context, 1, "vol_dedup_old");
  rawOwnership(context, 1, "vol_dedup_new");
  const body = await (await ownershipGet(context)).json();
  assert.deepEqual(body.ownedVolumeIds, ["vol_dedup_new"]);
});

test("unowning final ID removes historical old-ID logical ownership", async () => {
  const context = database();
  createVolume(context, "vol_unown_new", 1);
  redirect(context, "vol_unown_old", "vol_unown_new");
  rawOwnership(context, 1, "vol_unown_old");
  const body = await mutate(context, [{ mutationId: "redirect-unown", volumeId: "vol_unown_new", owned: false }]);
  assert.deepEqual(body.ownedVolumeIds, []);
  assert.equal(count(context, "user_owned_volumes"), 0);
});

test("cyclic or entity-mismatched redirect graphs fail explicitly", async () => {
  const cycle = database();
  cycle.sql.exec(`INSERT INTO catalog_redirects (old_id, new_id, entity_type, reason, created_at) VALUES
    ('vol_cycle_a', 'vol_cycle_b', 'VOLUME', 'bad', '${NOW}'),
    ('vol_cycle_b', 'vol_cycle_a', 'VOLUME', 'bad', '${NOW}')`);
  let response = await mutationResponse(cycle, [{ mutationId: "cycle", volumeId: "vol_cycle_a", owned: true }]);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "CANONICAL_REDIRECT_INVALID");

  const mismatch = database();
  mismatch.sql.exec(`INSERT INTO catalog_redirects (old_id, new_id, entity_type, reason, created_at)
    VALUES ('vol_wrong_type', 'ser_default', 'SERIES', 'bad', '${NOW}')`);
  response = await mutationResponse(mismatch, [{ mutationId: "mismatch", volumeId: "vol_wrong_type", owned: true }]);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "CANONICAL_REDIRECT_INVALID");
});

test("ISBN is never accepted as cloud ownership identity", async () => {
  const context = database();
  createVolume(context, "vol_isbn_target", 1);
  createItem(context, "vol_isbn_target", ISBN);
  const response = await mutationResponse(context, [{ mutationId: "isbn-identity", volumeId: ISBN, owned: true }]);
  assert.equal(response.status, 400);
  assert.equal(count(context, "user_owned_volumes"), 0);
});

test("title is never accepted as cloud ownership identity", async () => {
  const context = database();
  createVolume(context, "vol_title_target", 1);
  const response = await mutationResponse(context, [{ mutationId: "title-identity", volumeId: "Canonical Test Series", owned: true }]);
  assert.equal(response.status, 400);
  assert.equal(count(context, "user_owned_volumes"), 0);
});

test("canonical ownership is isolated by authenticated user", async () => {
  const context = database();
  createUser(context, 2);
  createVolume(context, "vol_private", 1);
  await mutate(context, [{ mutationId: "private", volumeId: "vol_private", owned: true }], 1);
  const other = await (await ownershipGet(context, 2)).json();
  assert.deepEqual(other, { revision: 0, initialized: false, ownedVolumeIds: [] });
});

test("revision is monotonic and increments once per new mutation", async () => {
  const context = database();
  createVolume(context, "vol_revision_a", 1);
  createVolume(context, "vol_revision_b", 2);
  const first = await mutate(context, [{ mutationId: "revision-1", volumeId: "vol_revision_a", owned: true }]);
  const second = await mutate(context, [
    { mutationId: "revision-2", volumeId: "vol_revision_b", owned: true },
    { mutationId: "revision-3", volumeId: "vol_revision_a", owned: false },
  ]);
  assert.deepEqual([first.revision, second.revision], [1, 3]);
});

test("replaying an applied batch does not change revision or snapshot", async () => {
  const context = database();
  createVolume(context, "vol_replay", 1);
  const request = [{ mutationId: "replay", volumeId: "vol_replay", owned: true }];
  const first = await mutate(context, request);
  const replay = await mutate(context, request);
  assert.deepEqual(replay, first);
  assert.equal(count(context, "user_ownership_mutations"), 1);
});

test("canonical mutations leave legacy profile library unchanged", async () => {
  const context = database();
  createVolume(context, "vol_legacy_safe", 1);
  const legacy = [{ workId: 17, title: "기존 서재" }];
  context.sql.prepare("UPDATE profiles SET library_json = ? WHERE user_id = 1").run(JSON.stringify(legacy));
  await mutate(context, [{ mutationId: "legacy-safe", volumeId: "vol_legacy_safe", owned: true }]);
  const response = await worker.fetch(await authenticatedRequest("/v1/profile", { userId: 1 }), env(context));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).library, legacy);
});

test("legacy books route behavior remains unchanged", async () => {
  const context = database();
  const response = await worker.fetch(new Request("https://example.test/v1/books/search?q=test"), env(context));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "aladin_not_configured");
});

test("canonical series search route remains unchanged", async () => {
  const context = database();
  createVolume(context, "vol_search", 1);
  createItem(context, "vol_search", ISBN);
  const response = await worker.fetch(new Request("https://example.test/v1/series/search?q=Canonical%20Test"), env(context));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).items.map((item) => item.seriesId), ["ser_default"]);
});

test("canonical series detail route remains unchanged", async () => {
  const context = database();
  createVolume(context, "vol_detail", 1);
  createItem(context, "vol_detail", ISBN);
  const response = await worker.fetch(new Request("https://example.test/v1/series/ser_default"), env(context));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.seriesId, "ser_default");
  assert.deepEqual(body.volumes.map((volume) => volume.volumeId), ["vol_detail"]);
});

test("canonical ISBN GET and batch resolve routes remain unchanged", async () => {
  const context = database();
  createVolume(context, "vol_isbn", 1);
  createItem(context, "vol_isbn", ISBN);
  const get = await worker.fetch(new Request(`https://example.test/v1/catalog/isbn/${ISBN}`), env(context));
  assert.equal(get.status, 200);
  assert.equal((await get.json()).volume.volumeId, "vol_isbn");
  const batch = await worker.fetch(jsonRequest("/v1/catalog/isbn/resolve", { isbns: [ISBN] }), env(context));
  assert.equal(batch.status, 200);
  assert.deepEqual((await batch.json()).items.map((item) => [item.status, item.volumeId]), [["RESOLVED", "vol_isbn"]]);
});

test("GET with 100 owned Volumes uses five bounded D1 calls", async () => {
  const context = database();
  for (let index = 0; index < 100; index += 1) {
    const volumeId = `vol_budget_get_${index}`;
    createVolume(context, volumeId, index);
    rawOwnership(context, 1, volumeId);
  }
  context.db.resetQueryCounts();
  const response = await ownershipGet(context);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ownedVolumeIds.length, 100);
  assertQueryCounts(context, { first: 1, all: 4, batch: 0, total: 5 });
});

test("GET with 100 redirected ownership rows remains five bounded D1 calls", async () => {
  const context = database();
  for (let index = 0; index < 100; index += 1) {
    const oldId = `vol_budget_old_${index}`;
    const finalId = `vol_budget_final_${index}`;
    createVolume(context, finalId, index);
    redirect(context, oldId, finalId);
    rawOwnership(context, 1, oldId);
  }
  context.db.resetQueryCounts();
  const response = await ownershipGet(context);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ownedVolumeIds.length, 100);
  assert.equal(body.ownedVolumeIds.every((id) => id.startsWith("vol_budget_final_")), true);
  assertQueryCounts(context, { first: 1, all: 4, batch: 0, total: 5 });
});

test("POST with exactly 100 new mutations uses twelve bounded D1 calls", async () => {
  const context = database();
  const mutations = [];
  for (let index = 0; index < 100; index += 1) {
    const volumeId = `vol_budget_post_${index}`;
    createVolume(context, volumeId, index);
    mutations.push({ mutationId: `budget-post-${index}`, volumeId, owned: true });
  }
  context.db.resetQueryCounts();
  const response = await mutationResponse(context, mutations);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ownedVolumeIds.length, 100);
  assertQueryCounts(context, { first: 1, all: 10, batch: 1, total: 12 });
});

test("POST 100 mutations with 100 existing holdings uses sixteen bounded D1 calls", async () => {
  const context = database();
  const mutations = [];
  for (let index = 0; index < 100; index += 1) {
    const existingId = `vol_budget_existing_${index}`;
    const newId = `vol_budget_new_${index}`;
    createVolume(context, existingId, index);
    createVolume(context, newId, 100 + index);
    rawOwnership(context, 1, existingId);
    mutations.push({ mutationId: `budget-large-${index}`, volumeId: newId, owned: true });
  }
  context.db.resetQueryCounts();
  const response = await mutationResponse(context, mutations);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ownedVolumeIds.length, 200);
  assertQueryCounts(context, { first: 1, all: 14, batch: 1, total: 16 });
});

test("bulk redirect resolution reports a cycle explicitly without writes", async () => {
  const context = database();
  context.sql.exec(`INSERT INTO catalog_redirects (old_id, new_id, entity_type, reason, created_at) VALUES
    ('vol_bulk_cycle_a', 'vol_bulk_cycle_b', 'VOLUME', 'bad', '${NOW}'),
    ('vol_bulk_cycle_b', 'vol_bulk_cycle_a', 'VOLUME', 'bad', '${NOW}')`);
  context.db.resetQueryCounts();
  const response = await mutationResponse(context, [{ mutationId: "bulk-cycle", volumeId: "vol_bulk_cycle_a", owned: true }]);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "CANONICAL_REDIRECT_INVALID");
  assert.equal(context.db.queryCounts.batch, 0);
  assert.equal(count(context, "user_ownership_mutations"), 0);
});

test("bulk redirect resolution reports entity mismatch explicitly without writes", async () => {
  const context = database();
  context.sql.exec(`INSERT INTO catalog_redirects (old_id, new_id, entity_type, reason, created_at)
    VALUES ('vol_bulk_mismatch', 'ser_default', 'SERIES', 'bad', '${NOW}')`);
  context.db.resetQueryCounts();
  const response = await mutationResponse(context, [{ mutationId: "bulk-mismatch", volumeId: "vol_bulk_mismatch", owned: true }]);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "CANONICAL_REDIRECT_INVALID");
  assert.equal(context.db.queryCounts.batch, 0);
  assert.equal(count(context, "user_ownership_mutations"), 0);
});

test("bulk multi-hop redirect results match single resolveRedirect semantics", async () => {
  const context = database();
  createVolume(context, "vol_bulk_final", 1);
  redirect(context, "vol_bulk_old", "vol_bulk_middle");
  redirect(context, "vol_bulk_middle", "vol_bulk_final");
  const repository = new CanonicalCatalogRepository(context.db);
  const ids = ["vol_bulk_old", "vol_bulk_middle", "vol_bulk_final"];
  const bulk = await repository.resolveRedirects(ids, { entityType: "VOLUME", maxHops: 20 });
  const singles = await Promise.all(ids.map((id) => repository.resolveRedirect(id, { entityType: "VOLUME", maxHops: 20 })));
  assert.deepEqual(bulk, singles);
});

test("bulk redirect resolution preserves the repository-compatible 20-hop limit", async () => {
  const accepted = database();
  createVolume(accepted, "vol_bulk_limit_19", 1);
  for (let index = 0; index < 19; index += 1) redirect(accepted, `vol_bulk_limit_${index}`, `vol_bulk_limit_${index + 1}`);
  let response = await mutationResponse(accepted, [{ mutationId: "limit-19", volumeId: "vol_bulk_limit_0", owned: true }]);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).ownedVolumeIds, ["vol_bulk_limit_19"]);

  const rejected = database();
  createVolume(rejected, "vol_bulk_limit_20", 1);
  for (let index = 0; index < 20; index += 1) redirect(rejected, `vol_bulk_limit_${index}`, `vol_bulk_limit_${index + 1}`);
  response = await mutationResponse(rejected, [{ mutationId: "limit-20", volumeId: "vol_bulk_limit_0", owned: true }]);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "CANONICAL_REDIRECT_INVALID");
  assert.equal(count(rejected, "user_ownership_mutations"), 0);
});

test("bulk ownership resolution rejects a missing redirected final target explicitly", async () => {
  const mutationContext = database();
  redirect(mutationContext, "vol_bulk_missing_old", "vol_bulk_missing_final");
  let response = await mutationResponse(mutationContext, [{ mutationId: "missing-final", volumeId: "vol_bulk_missing_old", owned: true }]);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "CANONICAL_REDIRECT_INVALID");
  assert.equal(count(mutationContext, "user_ownership_mutations"), 0);

  const getContext = database();
  redirect(getContext, "vol_bulk_missing_old", "vol_bulk_missing_final");
  rawOwnership(getContext, 1, "vol_bulk_missing_old");
  response = await ownershipGet(getContext);
  assert.equal(response.status, 500);
  assert.equal((await response.json()).error, "CANONICAL_REDIRECT_INVALID");
});

test("bulk Volume existence validation rejects one missing target atomically", async () => {
  const context = database();
  createVolume(context, "vol_bulk_valid", 1);
  context.db.resetQueryCounts();
  const response = await mutationResponse(context, [
    { mutationId: "bulk-valid", volumeId: "vol_bulk_valid", owned: true },
    { mutationId: "bulk-missing", volumeId: "vol_bulk_missing", owned: true },
  ]);
  assert.equal(response.status, 404);
  assert.equal((await response.json()).error, "CANONICAL_VOLUME_NOT_FOUND");
  assert.equal(context.db.queryCounts.batch, 0);
  assert.equal(count(context, "user_owned_volumes"), 0);
  assert.equal(count(context, "user_ownership_mutations"), 0);
  assert.equal(count(context, "user_ownership_state"), 0);
});

test("account deletion removes profile, user, canonical ownership, mutation history, and sync state", async () => {
  const context = database();
  createVolume(context, "vol_delete_all", 1);
  await mutate(context, [{ mutationId: "delete-all", volumeId: "vol_delete_all", owned: true }]);
  assert.deepEqual([
    count(context, "users"),
    count(context, "profiles"),
    count(context, "user_owned_volumes"),
    count(context, "user_ownership_mutations"),
    count(context, "user_ownership_state"),
  ], [1, 1, 1, 1, 1]);

  const response = await profileDelete(context, 1);
  assert.equal(response.status, 200);
  assert.deepEqual([
    count(context, "users"),
    count(context, "profiles"),
    count(context, "user_owned_volumes"),
    count(context, "user_ownership_mutations"),
    count(context, "user_ownership_state"),
  ], [0, 0, 0, 0, 0]);
});

test("deleting user A preserves user B canonical ownership and state", async () => {
  const context = database();
  createUser(context, 2);
  createVolume(context, "vol_delete_user_a", 1);
  createVolume(context, "vol_keep_user_b", 2);
  await mutate(context, [{ mutationId: "delete-user-a", volumeId: "vol_delete_user_a", owned: true }], 1);
  await mutate(context, [{ mutationId: "keep-user-b", volumeId: "vol_keep_user_b", owned: true }], 2);

  const response = await profileDelete(context, 1);
  assert.equal(response.status, 200);
  assert.equal(rows(context, "SELECT COUNT(*) AS count FROM users WHERE id = 1")[0].count, 0);
  assert.equal(rows(context, "SELECT COUNT(*) AS count FROM users WHERE id = 2")[0].count, 1);
  assert.equal(rows(context, "SELECT COUNT(*) AS count FROM user_owned_volumes WHERE user_id = 1")[0].count, 0);
  assert.equal(rows(context, "SELECT COUNT(*) AS count FROM user_owned_volumes WHERE user_id = 2")[0].count, 1);
  assert.equal(rows(context, "SELECT COUNT(*) AS count FROM user_ownership_mutations WHERE user_id = 2")[0].count, 1);
  assert.equal(rows(context, "SELECT COUNT(*) AS count FROM user_ownership_state WHERE user_id = 2")[0].count, 1);
  assert.deepEqual((await (await ownershipGet(context, 2)).json()).ownedVolumeIds, ["vol_keep_user_b"]);
});

test("DELETE profile response contract remains exactly ok true", async () => {
  const context = database();
  const response = await profileDelete(context, 1);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true });
});

test("account deletion never cascades into canonical catalog Series or Volumes", async () => {
  const context = database();
  createVolume(context, "vol_catalog_survives_delete", 1);
  await mutate(context, [{ mutationId: "catalog-survives", volumeId: "vol_catalog_survives_delete", owned: true }]);
  const before = { series: count(context, "canonical_series"), volumes: count(context, "canonical_volumes") };
  const ownershipForeignKeys = ["user_owned_volumes", "user_ownership_mutations", "user_ownership_state"]
    .flatMap((table) => rows(context, `PRAGMA foreign_key_list(${table})`));
  assert.equal(ownershipForeignKeys.length, 3);
  assert.equal(ownershipForeignKeys.every((foreignKey) => foreignKey.table === "users" && foreignKey.on_delete === "CASCADE"), true);

  const response = await profileDelete(context, 1);
  assert.equal(response.status, 200);
  assert.deepEqual({ series: count(context, "canonical_series"), volumes: count(context, "canonical_volumes") }, before);
  assert.equal(rows(context, "SELECT COUNT(*) AS count FROM canonical_volumes WHERE id = 'vol_catalog_survives_delete'")[0].count, 1);
});

function database() {
  const sql = new DatabaseSync(":memory:");
  for (const migration of [
    "0001_profiles.sql",
    "0007_canonical_catalog.sql",
    "0008_series_alias_type.sql",
    "0009_canonical_persistence_guards.sql",
    "0010_canonical_cloud_ownership.sql",
  ]) sql.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
  sql.exec("PRAGMA foreign_keys = ON");
  const context = { sql, db: new SqliteD1(sql) };
  createUser(context, 1);
  createSeries(context);
  return context;
}

function createUser(context, id) {
  context.sql.prepare(`INSERT INTO users
    (id, google_sub, email, display_name, avatar_url, created_at, updated_at)
    VALUES (?, ?, ?, ?, '', ?, ?)`)
    .run(id, `google-${id}`, `user${id}@example.test`, `User ${id}`, NOW, NOW);
  context.sql.prepare("INSERT INTO profiles (user_id, library_json, updated_at) VALUES (?, '[]', ?)").run(id, NOW);
}

function createSeries(context) {
  context.sql.prepare(`INSERT INTO canonical_series
    (id, identity_key, creation_guard_key, title, normalized_title, author_display, author_key, category, status, created_at, updated_at)
    VALUES ('ser_default', NULL, NULL, 'Canonical Test Series', 'canonical test series', 'Test Author', 'test author', 'comic', 'ACTIVE', ?, ?)`)
    .run(NOW, NOW);
}

function createVolume(context, volumeId, volumeNumber) {
  context.sql.prepare(`INSERT INTO canonical_volumes
    (id, series_id, volume_kind, volume_number, volume_label, logical_key, sort_order, primary_item_id, verification_status, created_at, updated_at)
    VALUES (?, 'ser_default', 'NUMBERED', ?, ?, ?, ?, NULL, 'VERIFIED', ?, ?)`)
    .run(volumeId, volumeNumber, String(volumeNumber), `numbered:${volumeNumber}`, volumeNumber, NOW, NOW);
}

function createItem(context, volumeId, isbn13) {
  context.sql.prepare(`INSERT INTO canonical_items
    (id, volume_id, isbn13, raw_title, publisher, published_at, cover_url, edition_class, verification_status, verified_at, created_at, updated_at)
    VALUES (?, ?, ?, 'Canonical Test Series 1', 'Publisher', '2026-01-01', '', 'NORMAL', 'VERIFIED', ?, ?, ?)`)
    .run(`item_${volumeId}`, volumeId, isbn13, NOW, NOW, NOW);
  context.sql.prepare("UPDATE canonical_volumes SET primary_item_id = ? WHERE id = ?").run(`item_${volumeId}`, volumeId);
}

function redirect(context, oldId, newId) {
  context.sql.prepare(`INSERT INTO catalog_redirects (old_id, new_id, entity_type, reason, created_at)
    VALUES (?, ?, 'VOLUME', 'merge', ?)`).run(oldId, newId, NOW);
}

function rawOwnership(context, userId, volumeId) {
  context.sql.prepare(`INSERT INTO user_owned_volumes (user_id, volume_id, owned_at, updated_at)
    VALUES (?, ?, ?, ?)`).run(String(userId), volumeId, NOW, NOW);
}

async function ownershipGet(context, userId = 1) {
  return worker.fetch(await authenticatedRequest("/v1/profile/ownership", { userId }), env(context));
}

async function mutationResponse(context, mutations, userId = 1) {
  return worker.fetch(await authenticatedRequest("/v1/profile/ownership/mutations", {
    userId,
    method: "POST",
    body: { mutations },
  }), env(context));
}

async function profileDelete(context, userId = 1) {
  return worker.fetch(await authenticatedRequest("/v1/profile", { userId, method: "DELETE" }), env(context));
}

async function mutate(context, mutations, userId = 1) {
  const response = await mutationResponse(context, mutations, userId);
  assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  return response.json();
}

async function authenticatedRequest(path, options = {}) {
  const headers = new Headers(options.body ? { "content-type": "application/json" } : undefined);
  headers.set("authorization", `Bearer ${await session(options.userId ?? 1)}`);
  return new Request(`https://example.test${path}`, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

function jsonRequest(path, body) {
  return new Request(`https://example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function session(userId) {
  const data = base64Url(JSON.stringify({ uid: userId, exp: Math.floor(Date.now() / 1000) + 3600 }));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return `${data}.${base64Url(signature)}`;
}

function base64Url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  return Buffer.from(bytes).toString("base64url");
}

function env(context) {
  return { DB: context.db, NEMANA_SESSION_SECRET: SECRET };
}

function count(context, table) {
  return context.sql.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
}

function rows(context, sql) {
  return context.sql.prepare(sql).all();
}

function assertQueryCounts(context, expected) {
  const actual = context.db.queryCounts;
  assert.deepEqual({ ...actual, total: actual.first + actual.all + actual.batch }, expected);
}

class SqliteD1 {
  constructor(database) { this.database = database; this.resetQueryCounts(); }
  resetQueryCounts() { this.queryCounts = { first: 0, all: 0, batch: 0 }; }
  prepare(sql) { return new SqliteD1Statement(this, sql); }
  async batch(statements) {
    this.queryCounts.batch += 1;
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
  bind(...args) { this.args = args; return this; }
  async run() {
    const result = this.owner.database.prepare(this.sql).run(...this.args);
    return { success: true, meta: { changes: result.changes } };
  }
  async first() { this.owner.queryCounts.first += 1; return this.owner.database.prepare(this.sql).get(...this.args) ?? null; }
  async all() { this.owner.queryCounts.all += 1; return { results: this.owner.database.prepare(this.sql).all(...this.args) }; }
}
