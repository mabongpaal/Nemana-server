const ALADIN_LOOKUP_URL = "https://www.aladin.co.kr/ttb/api/ItemLookUp.aspx";
const API_VERSION = "20131101";

/** Reusable Aladin ItemLookup transport adapter. It returns the raw provider payload. */
export async function fetchAladinItemLookup(isbn, { ttbKey, fetchImpl = fetch } = {}) {
  const upstream = new URL(ALADIN_LOOKUP_URL);
  upstream.searchParams.set("TTBKey", ttbKey ?? "");
  upstream.searchParams.set("Output", "JS");
  upstream.searchParams.set("Version", API_VERSION);
  upstream.searchParams.set("Cover", "Big");
  upstream.searchParams.set("ItemId", String(isbn));
  upstream.searchParams.set("ItemIdType", String(isbn).length === 13 ? "ISBN13" : "ISBN");
  const response = await fetchImpl(upstream, { headers: { accept: "application/json" }, cf: { cacheEverything: true, cacheTtl: 3600 } });
  if (!response.ok) throw new Error(`Aladin responded with ${response.status}`);
  return response.json();
}

export function normalizeAladinLookupItem(item) {
  if (!item) return null;
  return {
    isbn10: item.isbn ?? item.isbn10 ?? "",
    isbn13: item.isbn13 ?? "",
    rawTitle: item.title ?? item.rawTitle ?? "",
    title: item.title ?? item.rawTitle ?? "",
    author: item.author ?? "",
    publisher: item.publisher ?? "",
    category: item.categoryName ?? item.category ?? "",
    publishedAt: item.pubDate ?? item.publishedAt ?? "",
    coverUrl: item.cover ?? item.coverUrl ?? "",
  };
}
