const ALADIN_SEARCH_URL = "https://www.aladin.co.kr/ttb/api/ItemSearch.aspx";
const ALADIN_LOOKUP_URL = "https://www.aladin.co.kr/ttb/api/ItemLookUp.aspx";
const NLK_SEARCH_URL = "https://www.nl.go.kr/seoji/SearchApi.do";
const API_VERSION = "20131101";

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return corsPreflight();

    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "nemana-api", version: "1.12.0", profiles: Boolean(env.DB), catalog: Boolean(env.DB), nationalLibrary: Boolean(env.NLK_API_KEY), aladin: Boolean(env.ALADIN_TTB_KEY) });
    }

    try {
      if (request.method === "POST" && url.pathname === "/v1/auth/google") return googleLogin(request, env);
      if (request.method === "GET" && url.pathname === "/v1/profile") return getProfile(request, env);
      if (request.method === "PUT" && url.pathname === "/v1/profile/library") return putLibrary(request, env);
      if (request.method === "DELETE" && url.pathname === "/v1/profile") return deleteProfile(request, env);
    } catch (error) {
      console.error("Nemana profile error", error instanceof Error ? error.message : error);
      return json({ error: "profile_service_error" }, 500);
    }

    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

    try {
      if (url.pathname === "/v1/books/search") {
        if (!env.ALADIN_TTB_KEY) return json({ error: "aladin_not_configured" }, 503);
        return searchBooks(url, env, ctx);
      }
      if (url.pathname === "/v1/books/series") {
        if (!env.ALADIN_TTB_KEY || !env.NLK_API_KEY) return json({ error: "series_verification_not_configured" }, 503);
        return searchSeriesBooks(url, env, ctx);
      }
      if (url.pathname === "/v1/books/isbn") {
        if (!env.ALADIN_TTB_KEY) return json({ error: "aladin_not_configured" }, 503);
        return findByIsbn(url, env, ctx);
      }
      return json({ error: "not_found" }, 404);
    } catch (error) {
      console.error("Nemana Worker error", error instanceof Error ? error.message : error);
      return json({ error: "upstream_error" }, 502);
    }
  },
};

async function googleLogin(request, env) {
  if (!env.DB || !env.GOOGLE_WEB_CLIENT_ID || !env.NEMANA_SESSION_SECRET) return json({ error: "auth_not_configured" }, 503);
  const body = await request.json().catch(() => null);
  if (!body?.idToken || typeof body.idToken !== "string") return json({ error: "invalid_token" }, 400);
  const tokenInfoUrl = new URL("https://oauth2.googleapis.com/tokeninfo");
  tokenInfoUrl.searchParams.set("id_token", body.idToken);
  const verified = await fetch(tokenInfoUrl, { headers: { accept: "application/json" } });
  if (!verified.ok) return json({ error: "invalid_google_token" }, 401);
  const claims = await verified.json();
  if (claims.aud !== env.GOOGLE_WEB_CLIENT_ID || !["accounts.google.com", "https://accounts.google.com"].includes(claims.iss) || claims.email_verified !== "true") {
    return json({ error: "invalid_google_claims" }, 401);
  }
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT INTO users (google_sub, email, display_name, avatar_url, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(google_sub) DO UPDATE SET email=excluded.email, display_name=excluded.display_name, avatar_url=excluded.avatar_url, updated_at=excluded.updated_at`)
    .bind(claims.sub, claims.email ?? "", claims.name ?? "내마나 사용자", claims.picture ?? "", now, now).run();
  const user = await env.DB.prepare("SELECT id, email, display_name, avatar_url FROM users WHERE google_sub=?").bind(claims.sub).first();
  await env.DB.prepare("INSERT OR IGNORE INTO profiles (user_id, library_json, updated_at) VALUES (?, '[]', ?)").bind(user.id, now).run();
  const session = await createSession({ uid: user.id, exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30 }, env.NEMANA_SESSION_SECRET);
  return json({ session, user });
}

async function getProfile(request, env) {
  const session = await requireSession(request, env);
  if (session instanceof Response) return session;
  const row = await env.DB.prepare(`SELECT u.id, u.email, u.display_name, u.avatar_url, p.library_json, p.updated_at
    FROM users u JOIN profiles p ON p.user_id=u.id WHERE u.id=?`).bind(session.uid).first();
  if (!row) return json({ error: "profile_not_found" }, 404);
  return json({ user: { id: row.id, email: row.email, displayName: row.display_name, avatarUrl: row.avatar_url }, library: JSON.parse(row.library_json || "[]"), updatedAt: row.updated_at });
}

async function putLibrary(request, env) {
  const session = await requireSession(request, env);
  if (session instanceof Response) return session;
  const body = await request.json().catch(() => null);
  if (!Array.isArray(body?.library) || JSON.stringify(body.library).length > 2_000_000) return json({ error: "invalid_library" }, 400);
  const now = new Date().toISOString();
  await env.DB.prepare("UPDATE profiles SET library_json=?, updated_at=? WHERE user_id=?").bind(JSON.stringify(body.library), now, session.uid).run();
  return json({ ok: true, updatedAt: now });
}

async function deleteProfile(request, env) {
  const session = await requireSession(request, env);
  if (session instanceof Response) return session;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM profiles WHERE user_id=?").bind(session.uid),
    env.DB.prepare("DELETE FROM users WHERE id=?").bind(session.uid),
  ]);
  return json({ ok: true });
}

async function requireSession(request, env) {
  if (!env.DB || !env.NEMANA_SESSION_SECRET) return json({ error: "auth_not_configured" }, 503);
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  const payload = token ? await verifySession(token, env.NEMANA_SESSION_SECRET) : null;
  return payload ?? json({ error: "unauthorized" }, 401);
}

async function createSession(payload, secret) {
  const data = base64Url(JSON.stringify(payload));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return `${data}.${base64Url(signature)}`;
}

async function verifySession(token, secret) {
  const [data, signature] = token.split(".");
  if (!data || !signature) return null;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("HMAC", key, fromBase64Url(signature), new TextEncoder().encode(data));
  if (!valid) return null;
  const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(data)));
  return payload.exp > Math.floor(Date.now() / 1000) ? payload : null;
}

function base64Url(value) {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
  let binary = ""; bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value) {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

async function searchBooks(requestUrl, env, ctx) {
  const query = cleanText(requestUrl.searchParams.get("q"), 100);
  if (!query) return json({ error: "invalid_query" }, 400);

  const page = boundedInteger(requestUrl.searchParams.get("page"), 1, 1, 50);
  const queryType = allowedValue(
    requestUrl.searchParams.get("type"),
    ["Keyword", "Title", "Author", "Publisher"],
    "Keyword",
  );

  const aladin = await fetchAladinSearch(query, queryType, page, env.ALADIN_TTB_KEY);
  const normalized = normalizePayload(aladin, page, query, queryType);
  normalized.items.forEach((item) => Object.assign(item, { verificationStatus: "aladin-only", verifiedSources: ["aladin"] }));
  await applyStoredMappings(normalized.items, env.DB);
  applyExpectedSeriesContext(normalized.items, requestUrl);
  if (env.DB && ctx) ctx.waitUntil(storeCatalogMappings(normalized.items, env.DB));
  return json(normalized, 200, 300);
}

async function searchSeriesBooks(requestUrl, env, ctx) {
  const query = cleanText(requestUrl.searchParams.get("q"), 100);
  if (!query) return json({ error: "invalid_query" }, 400);
  const page = boundedInteger(requestUrl.searchParams.get("page"), 1, 1, 50);
  const queryType = allowedValue(requestUrl.searchParams.get("type"), ["Keyword", "Title", "Author", "Publisher"], "Title");
  const [nationalLibrary, aladin] = await Promise.all([
    settleProvider("national-library", fetchNationalLibrary(query, queryType, page, env.NLK_API_KEY)),
    settleProvider("aladin", fetchAladinSearch(query, queryType, page, env.ALADIN_TTB_KEY)),
  ]);
  const normalized = await crossVerifySeries(nationalLibrary, aladin, page, query, queryType, env.ALADIN_TTB_KEY);
  await applyStoredMappings(normalized.items, env.DB);
  applyExpectedSeriesContext(normalized.items, requestUrl);
  if (env.DB && ctx) ctx.waitUntil(storeCatalogMappings(normalized.items, env.DB));
  return json(normalized, 200, 300);
}

async function findByIsbn(requestUrl, env, ctx) {
  const isbn = (requestUrl.searchParams.get("isbn") ?? "").replace(/[^0-9Xx]/g, "");
  if (!/^\d{13}$/.test(isbn) && !/^\d{9}[\dXx]$/.test(isbn)) {
    return json({ error: "invalid_isbn" }, 400);
  }

  const aladin = await fetchAladinIsbn(isbn, env.ALADIN_TTB_KEY);
  const normalized = normalizePayload(aladin, 1);
  normalized.items.forEach((item) => Object.assign(item, { verificationStatus: "aladin-only", verifiedSources: ["aladin"] }));
  await applyStoredMappings(normalized.items, env.DB);
  if (env.DB && ctx) ctx.waitUntil(storeCatalogMappings(normalized.items, env.DB));
  return json(normalized, 200, 86400);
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

function emptyPayload() { return { totalResults: 0, item: [] }; }
async function settleProvider(name, promise) {
  try { return await promise; }
  catch (error) {
    console.warn(JSON.stringify({ event: "bibliographic_provider_skipped", provider: name, message: error instanceof Error ? error.message : String(error) }));
    return emptyPayload();
  }
}

async function fetchAladinSearch(query, queryType, page, key) {
  const upstream = new URL(ALADIN_SEARCH_URL);
  setCommonParams(upstream, key);
  upstream.searchParams.set("Query", query);
  upstream.searchParams.set("QueryType", queryType);
  upstream.searchParams.set("SearchTarget", "Book");
  upstream.searchParams.set("MaxResults", "100");
  upstream.searchParams.set("Start", String(page));
  return fetchAladin(upstream);
}

async function fetchAladinIsbn(isbn, key) {
  const upstream = new URL(ALADIN_LOOKUP_URL);
  setCommonParams(upstream, key);
  upstream.searchParams.set("ItemId", isbn);
  upstream.searchParams.set("ItemIdType", isbn.length === 13 ? "ISBN13" : "ISBN");
  return fetchAladin(upstream);
}

async function fetchNationalLibrary(query, queryType, page, key) {
  const upstream = new URL(NLK_SEARCH_URL);
  upstream.searchParams.set("cert_key", key);
  upstream.searchParams.set("result_style", "json");
  upstream.searchParams.set("page_no", String(page));
  upstream.searchParams.set("page_size", "100");
  const parameter = queryType === "ISBN" ? "isbn" : queryType === "Author" ? "author" : queryType === "Publisher" ? "publisher" : "title";
  upstream.searchParams.set(parameter, query);
  const response = await fetch(upstream, { headers: { accept: "application/json" }, cf: { cacheEverything: true, cacheTtl: 3600 } });
  if (!response.ok) throw new Error(`National Library responded with ${response.status}`);
  const payload = await response.json();
  const records = [];
  collectNationalLibraryRecords(payload, records);
  const total = findNationalLibraryTotal(payload) || records.length;
  return { totalResults: total, item: records.map(normalizeNationalLibraryBook) };
}

function collectNationalLibraryRecords(value, records) {
  if (Array.isArray(value)) return value.forEach((entry) => collectNationalLibraryRecords(entry, records));
  if (!value || typeof value !== "object") return;
  if (value.EA_ISBN || value.CONTROL_NO) records.push(value);
  Object.values(value).forEach((entry) => collectNationalLibraryRecords(entry, records));
}

function findNationalLibraryTotal(value) {
  if (Array.isArray(value)) return value.map(findNationalLibraryTotal).find(Boolean) || 0;
  if (!value || typeof value !== "object") return 0;
  for (const key of ["TOTAL_COUNT", "totalCount", "TOTAL", "total"]) {
    const count = Number(value[key]);
    if (Number.isFinite(count) && count >= 0) return count;
  }
  return Object.values(value).map(findNationalLibraryTotal).find(Boolean) || 0;
}

function normalizeNationalLibraryBook(book) {
  const baseTitle = String(book.TITLE ?? "").trim();
  const volume = String(book.VOL ?? "").trim();
  const title = volume && !baseTitle.endsWith(volume) ? `${baseTitle} ${volume}` : baseTitle;
  return {
    title, author: book.AUTHOR ?? "", publisher: book.PUBLISHER ?? "",
    pubDate: book.PUBLISH_PREDATE ?? book.PUBLISH_DATE ?? book.PUB_DATE ?? "",
    isbn13: String(book.EA_ISBN ?? "").replace(/[^0-9Xx]/g, ""), isbn: "",
    categoryName: "국내도서>만화/라이트노벨>국립중앙도서관 등록도서", cover: book.TITLE_URL ?? "",
    link: book.DETAIL_URL ?? "", description: book.BOOK_TB_CNT_URL ?? "",
    sourceName: "국립중앙도서관", bibliographicSource: "nlk",
  };
}

function mergeBibliographicPayloads(nationalLibrary, aladin, page, query = "", queryType = "Keyword") {
  const combined = new Map();
  for (const raw of [...(nationalLibrary.item || []), ...(aladin.item || [])]) {
    const item = normalizeBook(raw);
    const key = (item.isbn13 || item.isbn10 || `${normalizeSearchText(item.title)}|${normalizeCreator(item.author)}|${normalizeSearchText(item.publisher)}`).toLowerCase();
    const previous = combined.get(key);
    if (!previous) combined.set(key, item);
    else combined.set(key, {
      ...previous,
      title: previous.title || item.title, author: previous.author || item.author,
      publisher: previous.publisher || item.publisher, publishedAt: previous.publishedAt || item.publishedAt,
      isbn10: previous.isbn10 || item.isbn10, isbn13: previous.isbn13 || item.isbn13,
      category: item.bibliographicSource === "aladin" ? item.category : previous.category,
      coverUrl: item.coverUrl || previous.coverUrl, productUrl: previous.productUrl || item.productUrl,
      sourceName: previous.sourceName === "국립중앙도서관" ? "국립중앙도서관·알라딘 보완" : previous.sourceName,
    });
  }
  const payload = { totalResults: Math.max(Number(nationalLibrary.totalResults || 0), Number(aladin.totalResults || 0)), item: [...combined.values()] };
  return normalizePayload(payload, page, query, queryType, true);
}

async function crossVerifySeries(nationalLibrary, aladin, page, query, queryType, aladinKey) {
  const nlk = normalizePayload(nationalLibrary, page, query, queryType);
  const shop = normalizePayload(aladin, page, query, queryType);
  const shopByKey = new Map(shop.items.map((item) => [verificationKey(item), item]));
  const consumed = new Set();
  const combined = [];
  const unresolved = [];

  for (const item of nlk.items) {
    const matching = shopByKey.get(verificationKey(item));
    if (matching) {
      consumed.add(matching.isbn13 || matching.isbn10 || verificationKey(matching));
      combined.push(verifiedMerge(item, matching));
    } else unresolved.push(item);
  }

  const enriched = await mapWithConcurrency(unresolved, 6, async (item) => {
    const isbn = item.isbn13 || item.isbn10;
    if (!isbn) return { ...item, coverUrl: "", verificationStatus: "national-library-only", verifiedSources: ["national-library"] };
    const lookup = await settleProvider("aladin-cover-lookup", fetchAladinIsbn(isbn, aladinKey));
    const match = normalizePayload(lookup, 1).items.find((candidate) => verificationKey(candidate) === verificationKey(item));
    return match ? verifiedMerge(item, match) : { ...item, coverUrl: "", verificationStatus: "national-library-only", verifiedSources: ["national-library"] };
  });
  combined.push(...enriched);

  for (const item of shop.items) {
    const identity = item.isbn13 || item.isbn10 || verificationKey(item);
    if (!consumed.has(identity)) combined.push({ ...item, verificationStatus: "aladin-only", verifiedSources: ["aladin"] });
  }
  return { totalResults: Math.max(nlk.totalResults, shop.totalResults), page, pageSize: 100, items: deduplicateBooks(combined) };
}

function verificationKey(item) {
  let series = item.seriesTitle;
  let volume = item.volumeNumber > 0 ? `v${item.volumeNumber}` : normalizeSearchText(item.title);
  if (item.volumeNumber <= 0) {
    const inferred = extractEdition(extractImprint(item.title, item.publisher).title).title.match(/^(.*?)\s+(?:제\s*)?(\d{1,3})\s*(?:권)?(?:\s*[-–—:].*)?$/i);
    if (inferred) { series = cleanSeriesTitle(inferred[1]); volume = `v${Number(inferred[2])}`; }
  }
  return [series, item.author, item.publisher, volume].map(normalizeSearchText).join("|");
}

function verifiedMerge(nationalLibrary, aladin) {
  return {
    ...nationalLibrary,
    seriesTitle: aladin.volumeNumber > 0 ? aladin.seriesTitle : nationalLibrary.seriesTitle,
    volumeNumber: aladin.volumeNumber > 0 ? aladin.volumeNumber : nationalLibrary.volumeNumber,
    subtitle: aladin.volumeNumber > 0 ? aladin.subtitle : nationalLibrary.subtitle,
    volumeConfidence: aladin.volumeNumber > 0 ? aladin.volumeConfidence : nationalLibrary.volumeConfidence,
    volumeEvidence: aladin.volumeNumber > 0 ? aladin.volumeEvidence : nationalLibrary.volumeEvidence,
    standalone: aladin.volumeNumber > 0 ? aladin.standalone : nationalLibrary.standalone,
    category: aladin.category || nationalLibrary.category,
    coverUrl: aladin.coverUrl || "",
    productUrl: aladin.productUrl || nationalLibrary.productUrl,
    description: nationalLibrary.description || aladin.description,
    sourceName: "국립중앙도서관·알라딘 교차검증",
    verificationStatus: "cross-verified",
    verifiedSources: ["national-library", "aladin"],
  };
}

function deduplicateBooks(items) {
  const unique = new Map();
  for (const item of items) {
    const key = (item.isbn13 || item.isbn10 || verificationKey(item)).toLowerCase();
    const previous = unique.get(key);
    if (!previous || previous.verificationStatus !== "cross-verified") unique.set(key, item);
  }
  return [...unique.values()];
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      results[index] = await mapper(items[index], index);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function normalizePayload(payload, page, query = "", queryType = "Keyword", alreadyNormalized = false) {
  let items = Array.isArray(payload.item) ? (alreadyNormalized ? payload.item : payload.item.map(normalizeBook)) : [];
  const needle = normalizeSearchText(query);
  if (needle && queryType === "Title") items = items.filter((item) => normalizeSearchText(item.title).includes(needle));
  if (needle && queryType === "Author") items = items.filter((item) => normalizeSearchText(item.author).includes(needle));
  items = items.filter(isEligiblePublication);
  items = analyzeVolumes(items);
  return {
    totalResults: Number(payload.totalResults ?? 0),
    page,
    pageSize: 100,
    items,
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
    sourceName: book.sourceName ?? "알라딘 서지 보완",
    bibliographicSource: book.bibliographicSource ?? "aladin",
  };
}

function analyzeVolumes(items) {
  const explicit = /^(.*?)(?:\s+(?:제\s*)?(\d{1,3})\s*권|\s+vol(?:ume)?\.?\s*(\d{1,3}))(?:\s*[-–—:]?\s*(.*))?$/i;
  const named = /^(.*?)[\s._:-]+(상권|중권|하권|전편|중편|후편|Ⅰ|Ⅱ|Ⅲ|Ⅳ|Ⅴ|상|중|하)(?:\s*$|\s*[-–—:]\s*(.*))$/i;
  const bare = /^(.*?)[\s._:-]+(\d{1,3})(?:\s*[-–—:]\s*(.*)|\s+(.+))?$/;
  const candidates = [];
  items.forEach((item, index) => {
    const imprint = extractImprint(item.title, item.publisher);
    item.imprint = imprint.name;
    if (!item.publisher && imprint.publisher) item.publisher = imprint.publisher;
    const edition = extractEdition(imprint.title);
    item.editionName = edition.name;
    const match = edition.title.match(explicit);
    if (match) {
      assignVolume(item, match[1], Number(match[2] || match[3]), "high", "explicit-volume-marker", match[4]);
      return;
    }
    const namedMatch = named.exec(edition.title);
    if (namedMatch) {
      const label = namedMatch[2].toUpperCase();
      const number = ({ "상": 1, "상권": 1, "전편": 1, "Ⅰ": 1, "중": 2, "중권": 2, "중편": 2, "Ⅱ": 2, "하": 3, "하권": 3, "후편": 3, "Ⅲ": 3, "Ⅳ": 4, "Ⅴ": 5 })[label];
      Object.assign(item, { seriesTitle: cleanSeriesTitle(namedMatch[1]), volumeNumber: number, volumeLabel: namedMatch[2], volumeConfidence: "high", volumeEvidence: "named-volume-marker", standalone: false });
      return;
    }
    const candidate = edition.title.match(bare);
    if (!candidate) return;
    candidates.push({ index, stem: cleanSeriesTitle(candidate[1]), number: Number(candidate[2]), subtitle: (candidate[3] || candidate[4] || "").trim(), imprint: Boolean(imprint.name) });
  });
  const namedGroups = new Map();
  items.forEach((item) => {
    if (item.volumeEvidence !== "named-volume-marker") return;
    const key = `${normalizeSearchText(item.seriesTitle)}|${normalizeCreator(item.author)}|${normalizeSearchText(item.publisher)}|${item.editionName}`;
    if (!namedGroups.has(key)) namedGroups.set(key, []);
    namedGroups.get(key).push(item);
  });
  namedGroups.forEach((group) => {
    const labels = new Set(group.map((item) => item.volumeLabel));
    if (!labels.has("중") && !labels.has("중권") && !labels.has("중편")) {
      group.forEach((item) => { if (["하", "하권", "후편"].includes(item.volumeLabel)) item.volumeNumber = 2; });
    }
  });
  const candidateGroups = new Map();
  candidates.forEach((entry) => {
    const item = items[entry.index];
    const key = `${normalizeSearchText(entry.stem)}|${normalizeCreator(item.author)}|${normalizeSearchText(item.publisher)}|${item.editionName}`;
    if (!candidateGroups.has(key)) candidateGroups.set(key, []);
    candidateGroups.get(key).push(entry);
  });
  candidateGroups.forEach((group) => {
    const numbers = [...new Set(group.map((entry) => entry.number))].sort((a, b) => a - b);
    const gaps = numbers.slice(1).map((number, index) => number - numbers[index]);
    const recurringStem = group.length >= 2;
    const plausibleRange = numbers.every((number) => number >= 1 && number <= 200);
    const sequential = recurringStem && plausibleRange && (gaps.some((gap) => gap === 1) || gaps.every((gap) => gap <= 3) || numbers.length >= 3);
    group.forEach((entry) => {
      const item = items[entry.index];
      if (sequential || (entry.imprint && recurringStem)) assignVolume(item, entry.stem, entry.number, "medium", "frequent-title-boundary", entry.subtitle);
    });
  });
  return items.map((item) => {
    const imprint = extractImprint(item.title, item.publisher);
    const edition = extractEdition(imprint.title);
    return { seriesTitle: edition.title, editionName: edition.name, imprint: imprint.name, volumeNumber: 0, volumeConfidence: "unknown", volumeEvidence: "volume-not-determined", standalone: true, ...item };
  });
}

function assignVolume(item, stem, number, confidence, evidence, subtitle = "") {
  Object.assign(item, {
    seriesTitle: cleanSeriesTitle(stem), volumeNumber: number,
    subtitle: subtitle.trim(), volumeConfidence: confidence,
    volumeEvidence: evidence, standalone: false,
  });
}

function isEligiblePublication(item) {
  const title = (item.title ?? "").normalize("NFKC");
  const category = (item.category ?? "").normalize("NFKC");
  if (!item.isbn13 && !item.isbn10) return false;
  if (item.bibliographicSource !== "nlk" && category && !category.startsWith("국내도서>만화/라이트노벨")) return false;
  if (/(전자책|e-?book|dvd|blu-?ray|블루레이|음반|문구|굿즈|토이|퍼즐|컬러링|캘린더|다이어리|아크릴|피규어)/i.test(category)) return false;
  if (/(아트북|화집|일러스트집|설정집)/i.test(category)) return false;
  const boxedSet = /(?:전권|완결|\d+\s*[~-]\s*\d+\s*권?).{0,18}(?:세트|박스|박스셋)|(?:세트|박스|박스셋).{0,18}(?:전권|완결|\d+\s*[~-]\s*\d+\s*권?)/i.test(title);
  const bundledGoods = /(?:굿즈|아크릴\s*(?:스탠드|키링)|피규어|인형|캘린더|다이어리|포스터|엽서|카드|스티커).{0,15}(?:동봉|포함|증정|패키지|세트)|(?:동봉|포함|증정|패키지).{0,15}(?:굿즈|아크릴|피규어|인형|캘린더|다이어리|포스터|엽서|카드|스티커)/i.test(title);
  const standaloneMerch = /\s[-–—:]\s*(?:직소\s*퍼즐|아크릴\s*(?:스탠드|키링)|피규어|포스터|캘린더|다이어리)\s*$/i.test(title);
  return !boxedSet && !bundledGoods && !standaloneMerch;
}

function cleanSeriesTitle(value) { return value.trim().replace(/[\s._:-]+$/, ""); }
function normalizeCreator(value) { return normalizeSearchText((value ?? "").split(/[,(\/]/)[0]); }
function extractEdition(value) {
  const types = ["완전판", "합본판", "애장판", "신장판", "개정판", "특장판", "특별판", "한정판", "소장판", "문고판"];
  const found = types.find((type) => value.includes(type));
  const title = found ? value.replace(new RegExp(`(?:\\(|\\[)?${found}(?:\\)|\\])?`, "g"), " ") : value;
  const balanced = title.replace(/\(\s*$/, "").replace(/^\s*\)/, "");
  return { name: found ?? "일반판", title: cleanSeriesTitle(balanced.replace(/\s+/g, " ")) };
}
const IMPRINT_PUBLISHERS = new Map([
  ["S코믹스", "소미미디어"], ["S노벨", "소미미디어"], ["SL코믹", "소미미디어"],
  ["시프트코믹스", "YNK미디어"], ["시프트노벨", "YNK미디어"],
  ["미우", "대원씨아이"], ["NT노벨", "대원씨아이"], ["영코믹스", "영컴"],
  ["익스트림 노벨", "학산문화사"], ["학산코믹스", "학산문화사"],
  ["L노벨", "디앤씨미디어"], ["L코믹스", "디앤씨미디어"],
  ["J노벨", "서울문화사"], ["J코믹스", "서울문화사"],
]);
function extractImprint(value, publisher = "") {
  const registered = [...IMPRINT_PUBLISHERS.keys()].find((name) => new RegExp(`${name}\\s*$`, "i").test(value));
  const inferred = value.match(/\s[-–—:]\s*([A-Za-z가-힣0-9& ]{1,30}(?:코믹스|노벨|comics))\s*$/i)?.[1]?.trim();
  const found = registered || inferred;
  if (!found) return { name: "", publisher, title: value };
  return { name: found, publisher: publisher || IMPRINT_PUBLISHERS.get(found) || "", title: cleanSeriesTitle(value.replace(new RegExp(`\\s*[-–—:]?\\s*${found}\\s*$`, "i"), "")) };
}
function normalizeSearchText(value) { return (value ?? "").normalize("NFKC").toLowerCase().replace(/[\s·・:：.!?,'’"()\[\]_-]/g, ""); }

function applyExpectedSeriesContext(items, requestUrl) {
  const expectedSeries = cleanText(requestUrl.searchParams.get("series"), 160);
  const expectedVolume = boundedInteger(requestUrl.searchParams.get("volume"), 0, 1, 200);
  if (!expectedSeries || expectedVolume === 0) return;
  const expectedAuthor = normalizeCreator(cleanText(requestUrl.searchParams.get("author"), 160));
  const expectedPublisher = normalizeSearchText(cleanText(requestUrl.searchParams.get("publisher"), 120));
  const expectedEdition = cleanText(requestUrl.searchParams.get("edition"), 60);
  const suffix = new RegExp(`^(.*?)\\s+(?:제\\s*)?${expectedVolume}\\s*(?:권)?(?:\\s*[-–—:].*)?$`, "i");
  for (const item of items) {
    if (item.volumeNumber > 0 && item.volumeNumber !== expectedVolume) continue;
    const edition = extractEdition(extractImprint(item.title, item.publisher).title);
    const match = edition.title.match(suffix);
    if (!match || normalizeSearchText(cleanSeriesTitle(match[1])) !== normalizeSearchText(expectedSeries)) continue;
    if (expectedAuthor && normalizeCreator(item.author) !== expectedAuthor) continue;
    if (expectedPublisher && normalizeSearchText(item.publisher) !== expectedPublisher) continue;
    if (expectedEdition && item.editionName !== expectedEdition) continue;
    assignVolume(item, expectedSeries, expectedVolume, "high", "series-context-title-number");
  }
}

async function applyStoredMappings(items, db) {
  if (!db || items.length === 0) return;
  try {
    const statements = items.map((item) => db.prepare(`SELECT series_id, series_title, volume_number, subtitle, edition_name, confidence, evidence, standalone, verification_status, verified_sources
      FROM catalog_items WHERE isbn=?`).bind(item.isbn13 || item.isbn10));
    const rows = await db.batch(statements);
    rows.forEach((result, index) => {
      const saved = result.results?.[0];
      if (!saved) return;
      Object.assign(items[index], {
        catalogSeriesId: saved.series_id, seriesTitle: saved.series_title,
        volumeNumber: Number(saved.volume_number), subtitle: saved.subtitle || "",
        editionName: saved.edition_name || items[index].editionName,
        volumeConfidence: saved.confidence, volumeEvidence: `catalog:${saved.evidence}`,
        standalone: Boolean(saved.standalone),
        verificationStatus: saved.verification_status || items[index].verificationStatus || "single-source",
        verifiedSources: saved.verified_sources ? String(saved.verified_sources).split(",").filter(Boolean) : (items[index].verifiedSources || []),
      });
    });
  } catch (error) {
    console.warn(JSON.stringify({ event: "catalog_read_skipped", message: error instanceof Error ? error.message : String(error) }));
  }
}

async function storeCatalogMappings(items, db) {
  try {
    const now = new Date().toISOString();
    const statements = [];
    for (const item of items) {
      const isbn = item.isbn13 || item.isbn10;
      if (!isbn || !item.seriesTitle) continue;
      const seriesId = item.standalone
        ? `single:${isbn}`
        : [item.seriesTitle, normalizeCreator(item.author), item.publisher, item.editionName].map(normalizeSearchText).filter(Boolean).join(":").slice(0, 240);
      const status = item.volumeConfidence === "high" || item.volumeConfidence === "medium" ? "confirmed" : "candidate";
      statements.push(db.prepare(`INSERT INTO catalog_series (id, title, author_key, publisher, edition_name, status, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, publisher=excluded.publisher,
        edition_name=excluded.edition_name, status=CASE WHEN catalog_series.status='corrected' THEN catalog_series.status ELSE excluded.status END, updated_at=excluded.updated_at`)
        .bind(seriesId, item.seriesTitle, normalizeCreator(item.author), item.publisher, item.editionName, status, now));
      statements.push(db.prepare(`INSERT INTO catalog_items (isbn, series_id, series_title, raw_title, volume_number, subtitle, publisher, imprint, edition_name, category, published_at, confidence, evidence, standalone, verification_status, verified_sources, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(isbn) DO UPDATE SET series_id=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.series_id ELSE excluded.series_id END,
        series_title=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.series_title ELSE excluded.series_title END,
        raw_title=excluded.raw_title, volume_number=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.volume_number ELSE excluded.volume_number END,
        subtitle=excluded.subtitle, publisher=excluded.publisher, imprint=excluded.imprint, edition_name=excluded.edition_name,
        category=excluded.category, published_at=excluded.published_at, confidence=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.confidence ELSE excluded.confidence END,
        evidence=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.evidence ELSE excluded.evidence END,
        standalone=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.standalone ELSE excluded.standalone END,
        verification_status=excluded.verification_status, verified_sources=excluded.verified_sources, updated_at=excluded.updated_at`)
        .bind(isbn, seriesId, item.seriesTitle, item.title, item.volumeNumber, item.subtitle || "", item.publisher, item.imprint || "", item.editionName, item.category, item.publishedAt, item.volumeConfidence, item.volumeEvidence, item.standalone ? 1 : 0, item.verificationStatus || "single-source", (item.verifiedSources || []).join(","), now));
    }
    if (statements.length) await db.batch(statements);
  } catch (error) {
    console.warn(JSON.stringify({ event: "catalog_write_skipped", message: error instanceof Error ? error.message : String(error) }));
  }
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
      "access-control-allow-methods": "GET, POST, PUT, DELETE, OPTIONS",
      "access-control-allow-headers": "content-type, authorization",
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
