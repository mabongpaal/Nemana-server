const ALADIN_SEARCH_URL = "https://www.aladin.co.kr/ttb/api/ItemSearch.aspx";
const ALADIN_LOOKUP_URL = "https://www.aladin.co.kr/ttb/api/ItemLookUp.aspx";
const API_VERSION = "20131101";

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return corsPreflight();
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "nemana-aladin-proxy", version: "1.0.0" });
    }

    if (!env.ALADIN_TTB_KEY) {
      return json({ error: "server_not_configured" }, 503);
    }

    try {
      if (url.pathname === "/v1/books/search") return searchBooks(url, env);
      if (url.pathname === "/v1/books/isbn") return findByIsbn(url, env);
      return json({ error: "not_found" }, 404);
    } catch (error) {
      console.error("Nemana Worker error", error instanceof Error ? error.message : error);
      return json({ error: "upstream_error" }, 502);
    }
  },
};

async function searchBooks(requestUrl, env) {
  const query = cleanText(requestUrl.searchParams.get("q"), 100);
  if (!query) return json({ error: "invalid_query" }, 400);

  const page = boundedInteger(requestUrl.searchParams.get("page"), 1, 1, 50);
  const queryType = allowedValue(
    requestUrl.searchParams.get("type"),
    ["Keyword", "Title", "Author", "Publisher"],
    "Keyword",
  );

  const upstream = new URL(ALADIN_SEARCH_URL);
  setCommonParams(upstream, env.ALADIN_TTB_KEY);
  upstream.searchParams.set("Query", query);
  upstream.searchParams.set("QueryType", queryType);
  upstream.searchParams.set("SearchTarget", "Book");
  upstream.searchParams.set("MaxResults", "20");
  upstream.searchParams.set("Start", String(page));

  const payload = await fetchAladin(upstream);
  return json(normalizePayload(payload, page), 200, 300);
}

async function findByIsbn(requestUrl, env) {
  const isbn = (requestUrl.searchParams.get("isbn") ?? "").replace(/[^0-9Xx]/g, "");
  if (!/^\d{13}$/.test(isbn) && !/^\d{9}[\dXx]$/.test(isbn)) {
    return json({ error: "invalid_isbn" }, 400);
  }

  const upstream = new URL(ALADIN_LOOKUP_URL);
  setCommonParams(upstream, env.ALADIN_TTB_KEY);
  upstream.searchParams.set("ItemId", isbn);
  upstream.searchParams.set("ItemIdType", isbn.length === 13 ? "ISBN13" : "ISBN");

  const payload = await fetchAladin(upstream);
  return json(normalizePayload(payload, 1), 200, 86400);
}

function setCommonParams(url, key) {
  url.searchParams.set("TTBKey", key);
  url.searchParams.set("Output", "JS");
  url.searchParams.set("Version", API_VERSION);
  url.searchParams.set("Cover", "Big");
}

async function fetchAladin(url) {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    cf: { cacheEverything: true, cacheTtl: 3600 },
  });
  if (!response.ok) throw new Error(`Aladin responded with ${response.status}`);
  return response.json();
}

function normalizePayload(payload, page) {
  return {
    totalResults: Number(payload.totalResults ?? 0),
    page,
    items: Array.isArray(payload.item) ? payload.item.map(normalizeBook) : [],
  };
}

function normalizeBook(book) {
  return {
    title: book.title ?? "",
    author: book.author ?? "",
    publisher: book.publisher ?? "",
    publishedAt: book.pubDate ?? "",
    isbn10: book.isbn ?? "",
    isbn13: book.isbn13 ?? "",
    category: book.categoryName ?? "",
    coverUrl: book.cover ?? "",
    productUrl: book.link ?? "",
    description: book.description ?? "",
  };
}

function cleanText(value, maxLength) {
  const cleaned = (value ?? "").trim().replace(/[\u0000-\u001f\u007f]/g, "");
  return cleaned.length > 0 && cleaned.length <= maxLength ? cleaned : "";
}

function boundedInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isInteger(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
}

function allowedValue(value, choices, fallback) {
  return choices.includes(value) ? value : fallback;
}

function corsPreflight() {
  return new Response(null, {
    status: 204,
    headers: {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, OPTIONS",
      "access-control-allow-headers": "content-type",
      "access-control-max-age": "86400",
    },
  });
}

function json(body, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "cache-control": maxAge > 0 ? `public, max-age=${maxAge}` : "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
