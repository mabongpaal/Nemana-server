import { canonicalizeIsbn } from "../domain/isbn.js";
import { verifyIsbnCandidate } from "../domain/isbn-verifier.js";
import { normalizeAladinLookupItem } from "./aladin-item-lookup.js";

export const VerificationTransportStatus = Object.freeze({ LOOKUP_FAILED: "LOOKUP_FAILED" });

/** Batch-scoped deduplication with bounded concurrency and isolated transport failures. */
export async function verifyIsbnCandidates(candidates, { lookupIsbn, normalizeLookupItem = normalizeAladinLookupItem, concurrency = 4, cache = new Map() } = {}) {
  if (typeof lookupIsbn !== "function") throw new TypeError("lookupIsbn must be a function");
  const values = Array.isArray(candidates) ? candidates : [];
  const results = new Array(values.length);
  const batchLookups = new Map();
  let cursor = 0;

  async function worker() {
    while (cursor < values.length) {
      const index = cursor++;
      const candidate = values[index];
      const isbn13 = canonicalizeIsbn(candidate?.discoveredIsbn);
      if (!isbn13) {
        results[index] = verifyIsbnCandidate(candidate);
        continue;
      }
      try {
        if (!batchLookups.has(isbn13)) {
          const cached = cache.get(isbn13);
          const lookupPromise = cached
            ? Promise.resolve(cached)
            : Promise.resolve().then(() => lookupIsbn(isbn13)).then((payload) => { cache.set(isbn13, payload); return payload; });
          batchLookups.set(isbn13, lookupPromise);
        }
        const payload = await batchLookups.get(isbn13);
        const selection = selectLookupItem(payload, isbn13);
        if (selection.status === "AMBIGUOUS") {
          results[index] = {
            status: "CONFLICTED", isbn13, evidence: [], reasons: [],
            conflicts: [{ code: "LOOKUP_ISBN_AMBIGUOUS", matchCount: selection.matchCount }],
          };
          continue;
        }
        if (selection.status === "NO_MATCH") {
          results[index] = {
            status: "CONFLICTED", isbn13, evidence: [], reasons: [],
            conflicts: [{ code: "LOOKUP_ISBN_MISMATCH", requestedIsbn: isbn13, observedIsbns: selection.observedIsbns }],
          };
          continue;
        }
        const rawItem = selection.item;
        results[index] = verifyIsbnCandidate({ ...candidate, discoveredIsbn: isbn13, lookupItem: normalizeLookupItem(rawItem) });
      } catch (error) {
        cache.delete(isbn13);
        results[index] = {
          status: VerificationTransportStatus.LOOKUP_FAILED,
          isbn13,
          evidence: [], conflicts: [], reasons: [],
          transportError: error instanceof Error ? error.message : String(error),
        };
      }
    }
  }

  const limit = Math.max(1, Math.min(5, Math.trunc(concurrency) || 4, values.length || 1));
  await Promise.all(Array.from({ length: limit }, () => worker()));
  return results;
}

function selectLookupItem(payload, requestedIsbn13) {
  const items = Array.isArray(payload?.item) ? payload.item : payload?.item ? [payload.item] : payload ? [payload] : [];
  if (items.length === 0) return { status: "MISSING", item: null, observedIsbns: [] };
  const observed = items.map((item) => ({ item, isbn13: canonicalizeIsbn(item?.isbn13) ?? canonicalizeIsbn(item?.isbn10) ?? canonicalizeIsbn(item?.isbn) }));
  const matches = observed.filter((entry) => entry.isbn13 === requestedIsbn13);
  if (matches.length > 1) return { status: "AMBIGUOUS", item: null, matchCount: matches.length, observedIsbns: observed.map((entry) => entry.isbn13).filter(Boolean) };
  if (matches.length === 0) return { status: "NO_MATCH", item: null, observedIsbns: observed.map((entry) => entry.isbn13).filter(Boolean) };
  return { status: "EXACT_MATCH", item: matches[0].item, matchCount: 1, observedIsbns: [requestedIsbn13] };
}
