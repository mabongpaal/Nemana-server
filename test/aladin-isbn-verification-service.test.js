import test from "node:test";
import assert from "node:assert/strict";
import { verifyIsbnCandidates, VerificationTransportStatus } from "../src/services/aladin-isbn-verification-service.js";
import { fetchAladinItemLookup, normalizeAladinLookupItem } from "../src/services/aladin-item-lookup.js";
import { SeriesResolutionStatus } from "../src/domain/series-resolver.js";
import { VolumeKind } from "../src/domain/volume-resolver.js";

const ISBN_A = "9780306406157";
const ISBN_B = "9791133440221";
const CATEGORY = "국내도서>만화/라이트노벨>본격장르만화";
const context = (isbn) => ({
  discoveredIsbn: isbn,
  expectedSeries: { status: SeriesResolutionStatus.MATCH, seriesId: "ser_a", canonicalTitle: "가상 모험", contributors: ["작가"], category: CATEGORY, publisher: "출판사" },
  expectedVolume: { volumeKind: VolumeKind.NUMBERED, volumeNumber: 1, volumeLabel: "1" },
});
const item = (isbn) => ({ isbn13: isbn, title: "가상 모험 1권", author: "작가", publisher: "출판사", categoryName: CATEGORY });

test("invalid ISBN is rejected without lookup and duplicate ISBNs share one batch lookup", async () => {
  let calls = 0;
  const lookupIsbn = async (isbn) => { calls += 1; return { item: [item(isbn)] }; };
  const results = await verifyIsbnCandidates([context("invalid"), context(ISBN_A), context(ISBN_A)], { lookupIsbn });
  assert.equal(results[0].status, "REJECTED");
  assert.equal(results[1].status, "VERIFIED");
  assert.equal(results[2].status, "VERIFIED");
  assert.equal(calls, 1);
});

test("different ISBN lookups obey bounded concurrency", async () => {
  let active = 0;
  let peak = 0;
  const lookupIsbn = async (isbn) => {
    active += 1; peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, 5));
    active -= 1;
    return { item: [item(isbn)] };
  };
  const results = await verifyIsbnCandidates([context(ISBN_A), context(ISBN_B)], { lookupIsbn, concurrency: 1 });
  assert.equal(peak, 1);
  assert.equal(results.every((result) => result.status === "VERIFIED"), true);
});

test("one transport failure is isolated and never disguised as bibliographic rejection", async () => {
  const lookupIsbn = async (isbn) => {
    if (isbn === ISBN_A) throw new Error("temporary upstream failure");
    return { item: [item(isbn)] };
  };
  const results = await verifyIsbnCandidates([context(ISBN_A), context(ISBN_B)], { lookupIsbn, concurrency: 2 });
  assert.equal(results[0].status, VerificationTransportStatus.LOOKUP_FAILED);
  assert.equal(results[0].transportError, "temporary upstream failure");
  assert.equal(results[1].status, "VERIFIED");
});

test("verification service requires no DB dependency and performs no writes", async () => {
  const result = await verifyIsbnCandidates([context(ISBN_A)], { lookupIsbn: async (isbn) => ({ item: [item(isbn)] }) });
  assert.equal(result[0].status, "VERIFIED");
  assert.equal("db" in result[0], false);
});

test("Aladin ItemLookup adapter builds one ISBN lookup and normalizes authoritative fields", async () => {
  let requestedUrl = "";
  const payload = await fetchAladinItemLookup(ISBN_A, {
    ttbKey: "secret",
    fetchImpl: async (url) => {
      requestedUrl = String(url);
      return new Response(JSON.stringify({ item: [item(ISBN_A)] }), { status: 200 });
    },
  });
  const url = new URL(requestedUrl);
  assert.equal(url.pathname.endsWith("/ItemLookUp.aspx"), true);
  assert.equal(url.searchParams.get("ItemId"), ISBN_A);
  assert.equal(url.searchParams.get("ItemIdType"), "ISBN13");
  assert.equal(url.searchParams.get("TTBKey"), "secret");
  const normalized = normalizeAladinLookupItem(payload.item[0]);
  assert.equal(normalized.isbn13, ISBN_A);
  assert.equal(normalized.rawTitle, "가상 모험 1권");
  assert.equal(normalized.category, CATEGORY);
});

test("lookup arrays select the requested canonical ISBN instead of item zero", async () => {
  const results = await verifyIsbnCandidates([context(ISBN_A)], {
    lookupIsbn: async () => ({ item: [item(ISBN_B), item(ISBN_A)] }),
  });
  assert.equal(results[0].status, "VERIFIED");
  assert.equal(results[0].isbn13, ISBN_A);
});

test("lookup arrays without the requested ISBN cannot verify", async () => {
  const results = await verifyIsbnCandidates([context(ISBN_A)], {
    lookupIsbn: async () => ({ item: [item(ISBN_B)] }),
  });
  assert.equal(results[0].status, "CONFLICTED");
  assert.equal(results[0].conflicts[0].code, "LOOKUP_ISBN_MISMATCH");
});

test("multiple lookup items with the same canonical ISBN are provider ambiguity", async () => {
  const results = await verifyIsbnCandidates([context(ISBN_A)], {
    lookupIsbn: async () => ({ item: [item(ISBN_A), { ...item(ISBN_A), title: "가상 모험 1권 중복" }] }),
  });
  assert.equal(results[0].status, "CONFLICTED");
  assert.equal(results[0].conflicts[0].code, "LOOKUP_ISBN_AMBIGUOUS");
  assert.equal(results[0].conflicts[0].matchCount, 2);
});

test("failed duplicate ISBN lookup runs exactly once per batch at every concurrency", async () => {
  for (const concurrency of [1, 2, 4]) {
    let calls = 0;
    const candidates = Array.from({ length: 4 }, () => context(ISBN_A));
    const results = await verifyIsbnCandidates(candidates, {
      concurrency,
      lookupIsbn: async () => { calls += 1; throw new Error(`failure-${concurrency}`); },
    });
    assert.equal(calls, 1, `concurrency ${concurrency}`);
    assert.equal(results.every((result) => result.status === VerificationTransportStatus.LOOKUP_FAILED), true);
    assert.equal(results.every((result) => result.transportError === `failure-${concurrency}`), true);
  }
});

test("a separate batch retries an ISBN after a transport failure", async () => {
  let calls = 0;
  const lookupIsbn = async (isbn) => {
    calls += 1;
    if (calls === 1) throw new Error("temporary");
    return { item: [item(isbn)] };
  };
  const first = await verifyIsbnCandidates([context(ISBN_A)], { lookupIsbn });
  const second = await verifyIsbnCandidates([context(ISBN_A)], { lookupIsbn });
  assert.equal(first[0].status, VerificationTransportStatus.LOOKUP_FAILED);
  assert.equal(second[0].status, "VERIFIED");
  assert.equal(calls, 2);
});

test("no-match details never fall back to an unrelated lookup item", async () => {
  const results = await verifyIsbnCandidates([context(ISBN_A)], {
    lookupIsbn: async () => ({ item: [{ title: "ISBN 없음" }, item(ISBN_B), { ...item(ISBN_B), isbn13: "9791142343780" }] }),
  });
  assert.equal(results[0].status, "CONFLICTED");
  assert.equal(results[0].conflicts[0].code, "LOOKUP_ISBN_MISMATCH");
  assert.equal(results[0].conflicts[0].requestedIsbn, ISBN_A);
  assert.deepEqual(results[0].conflicts[0].observedIsbns, [ISBN_B, "9791142343780"]);
});

test("an empty lookup item array remains LOOKUP_ITEM_MISSING", async () => {
  const results = await verifyIsbnCandidates([context(ISBN_A)], { lookupIsbn: async () => ({ item: [] }) });
  assert.equal(results[0].status, "REJECTED");
  assert.equal(results[0].reasons[0].code, "LOOKUP_ITEM_MISSING");
});
