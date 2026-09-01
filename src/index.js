import {
  extractReleaseVolumes,
  extractWorkTitleCandidates,
  hasExcludedPublisherQualifier,
  normalizeAuthorDisplay,
  normalizePublisherDisplay,
} from "./source-policy.js";
import { classifyPublicationProduct } from "./domain/publication-eligibility.js";
import { fetchAladinItemLookup } from "./services/aladin-item-lookup.js";
import { CanonicalCatalogRepository } from "./repositories/canonical-catalog-repository.js";
import { canonicalQueryError, getCanonicalSeriesDetail, searchCanonicalSeries } from "./services/canonical-series-query-service.js";
import { canonicalIsbnQueryError, resolveCanonicalIsbn, resolveCanonicalIsbns } from "./services/canonical-isbn-query-service.js";
import {
  applyCanonicalOwnershipMutations,
  canonicalOwnershipError,
  getCanonicalOwnership,
} from "./services/canonical-ownership-service.js";

const ALADIN_SEARCH_URL = "https://www.aladin.co.kr/ttb/api/ItemSearch.aspx";
const API_VERSION = "20131101";

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") return corsPreflight();

    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "nemana-api", version: "2.0.0", profiles: Boolean(env.DB), catalog: Boolean(env.DB), aladin: Boolean(env.ALADIN_TTB_KEY), releaseHints: Boolean(env.DB && env.NEMANA_ADMIN_SECRET), franchiseGraph: Boolean(env.DB && env.NEMANA_ADMIN_SECRET) });
    }

    try {
      if (request.method === "POST" && url.pathname === "/v1/auth/google") return googleLogin(request, env);
      if (request.method === "GET" && url.pathname === "/v1/profile") return getProfile(request, env);
      if (request.method === "PUT" && url.pathname === "/v1/profile/library") return putLibrary(request, env);
      if (request.method === "GET" && url.pathname === "/v1/profile/ownership") return getProfileOwnership(request, env);
      if (request.method === "POST" && url.pathname === "/v1/profile/ownership/mutations") return postProfileOwnershipMutations(request, env);
      if (request.method === "DELETE" && url.pathname === "/v1/profile") return deleteProfile(request, env);
      if (request.method === "POST" && url.pathname === "/v1/admin/series-source") return registerSeriesSource(request, env);
      if (request.method === "POST" && url.pathname === "/v1/admin/franchise-source") return registerFranchiseSource(request, env);
      if (request.method === "POST" && url.pathname === "/v1/catalog/isbn/resolve") return canonicalIsbnBatchResolve(request, env);
    } catch (error) {
      console.error("Nemana profile error", error instanceof Error ? error.message : error);
      return json({ error: "profile_service_error" }, 500);
    }

    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);

    try {
      if (url.pathname.startsWith("/v1/catalog/isbn/")) return canonicalIsbnDetail(url, env);
      if (url.pathname === "/v1/series/search") return canonicalSeriesSearch(url, env);
      if (url.pathname.startsWith("/v1/series/")) return canonicalSeriesDetail(url, env);
      if (url.pathname === "/v1/books/search") {
        if (!env.ALADIN_TTB_KEY) return json({ error: "aladin_not_configured" }, 503);
        return searchBooks(url, env, ctx);
      }
      if (url.pathname === "/v1/books/series") {
        if (!env.ALADIN_TTB_KEY) return json({ error: "aladin_not_configured" }, 503);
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

async function canonicalSeriesSearch(url, env) {
  if (!env.DB) return json({ error: "CANONICAL_CATALOG_NOT_CONFIGURED" }, 503);
  try {
    const result = await searchCanonicalSeries({
      query: url.searchParams.get("q"),
      page: url.searchParams.get("page"),
      limit: url.searchParams.get("limit"),
    }, { repository: new CanonicalCatalogRepository(env.DB) });
    return json(result);
  } catch (error) {
    return canonicalSeriesErrorResponse(error);
  }
}

async function canonicalIsbnDetail(url, env) {
  if (!env.DB) return json({ error: "CANONICAL_CATALOG_NOT_CONFIGURED" }, 503);
  try {
    const isbn = decodeURIComponent(url.pathname.slice("/v1/catalog/isbn/".length));
    return json(await resolveCanonicalIsbn({ isbn }, { repository: new CanonicalCatalogRepository(env.DB) }));
  } catch (error) {
    return canonicalIsbnErrorResponse(error);
  }
}

async function canonicalIsbnBatchResolve(request, env) {
  if (!env.DB) return json({ error: "CANONICAL_CATALOG_NOT_CONFIGURED" }, 503);
  try {
    const body = await request.json().catch(() => null);
    const result = await resolveCanonicalIsbns(body, { repository: new CanonicalCatalogRepository(env.DB) });
    return json({ items: result.items.map(({ detail, ...item }) => item) });
  } catch (error) {
    return canonicalIsbnErrorResponse(error);
  }
}

function canonicalIsbnErrorResponse(error) {
  const contract = canonicalIsbnQueryError(error);
  if (contract) return json({ error: contract.code }, contract.status);
  console.error("Nemana canonical ISBN query error", error instanceof Error ? error.message : String(error));
  return json({ error: "CANONICAL_QUERY_FAILED" }, 500);
}

async function canonicalSeriesDetail(url, env) {
  if (!env.DB) return json({ error: "CANONICAL_CATALOG_NOT_CONFIGURED" }, 503);
  try {
    const seriesId = decodeURIComponent(url.pathname.slice("/v1/series/".length));
    const result = await getCanonicalSeriesDetail({ seriesId }, { repository: new CanonicalCatalogRepository(env.DB) });
    return json(result);
  } catch (error) {
    return canonicalSeriesErrorResponse(error);
  }
}

function canonicalSeriesErrorResponse(error) {
  const contract = canonicalQueryError(error);
  if (contract) return json({ error: contract.code }, contract.status);
  console.error("Nemana canonical query error", error instanceof Error ? error.message : String(error));
  return json({ error: "CANONICAL_QUERY_FAILED" }, 500);
}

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

async function getProfileOwnership(request, env) {
  const session = await requireSession(request, env);
  if (session instanceof Response) return session;
  try {
    return json(await getCanonicalOwnership(
      { userId: session.uid },
      { db: env.DB, repository: new CanonicalCatalogRepository(env.DB) },
    ));
  } catch (error) {
    return canonicalOwnershipErrorResponse(error);
  }
}

async function postProfileOwnershipMutations(request, env) {
  const session = await requireSession(request, env);
  if (session instanceof Response) return session;
  const body = await request.json().catch(() => null);
  try {
    return json(await applyCanonicalOwnershipMutations(
      { userId: session.uid, body },
      { db: env.DB, repository: new CanonicalCatalogRepository(env.DB) },
    ));
  } catch (error) {
    return canonicalOwnershipErrorResponse(error);
  }
}

function canonicalOwnershipErrorResponse(error) {
  const contract = canonicalOwnershipError(error);
  if (contract) return json({ error: contract.code }, contract.status);
  console.error("Nemana canonical ownership error", error instanceof Error ? error.message : String(error));
  return json({ error: "CANONICAL_OWNERSHIP_FAILED" }, 500);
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
  normalized.items.forEach((item) => Object.assign(item, { verificationStatus: "aladin-verified", verifiedSources: ["aladin"] }));
  await applyFranchiseClassification(normalized.items, query, env.DB);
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
  const expectedVolume = boundedInteger(requestUrl.searchParams.get("volume"), 0, 1, 200);
  const expectedSeries = cleanText(requestUrl.searchParams.get("series"), 160) || query.replace(/\s+(?:제\s*)?\d{1,3}\s*(?:권)?\s*$/, "").trim();
  const releaseHint = env.DB ? await loadReleaseHint(env.DB, expectedSeries) : null;
  const variants = expectedVolume > 0
    ? [...new Set([`${expectedSeries} ${expectedVolume}`, `${expectedSeries} ${expectedVolume}권`, `${expectedSeries} 제${expectedVolume}권`])]
    : [query];
  const requests = variants.flatMap((variant) => [
    fetchAladinSearch(variant, "Title", page, env.ALADIN_TTB_KEY, "Accuracy"),
    fetchAladinSearch(variant, "Keyword", page, env.ALADIN_TTB_KEY, "PublishTime"),
  ]);
  const payloads = await Promise.all(requests.map((promise) => settleProvider("aladin-series-search", promise)));
  const normalizedPayloads = payloads.map((payload, index) => normalizePayload(payload, page, variants[Math.floor(index / 2)], index % 2 === 0 ? "Title" : "Keyword"));
  const discovered = deduplicateBooks(normalizedPayloads.flatMap((payload) => payload.items));
  const verifiedItems = await verifyDiscoveredItems(discovered, env.ALADIN_TTB_KEY);
  const storedItems = env.DB ? await loadStoredSeriesItems(env.DB, expectedSeries, env.ALADIN_TTB_KEY) : [];
  const normalized = {
    totalResults: Math.max(0, ...normalizedPayloads.map((payload) => payload.totalResults)),
    page, pageSize: 50,
    items: deduplicateBooks([...verifiedItems, ...storedItems]),
    latestVolumeHint: releaseHint?.latestVolume ?? 0,
    releaseHintSource: releaseHint?.sourceType ?? "",
    releaseHintObservedAt: releaseHint?.observedAt ?? "",
  };
  normalized.items.forEach((item) => Object.assign(item, { verificationStatus: "aladin-verified", verifiedSources: ["aladin"] }));
  await applyFranchiseClassification(normalized.items, expectedSeries, env.DB);
  await applyStoredMappings(normalized.items, env.DB);
  applyExpectedSeriesContext(normalized.items, requestUrl);
  if (env.DB && ctx) ctx.waitUntil(storeCatalogMappings(normalized.items, env.DB));
  return json(normalized, 200, 300);
}

async function registerSeriesSource(request, env) {
  if (!env.DB || !env.NEMANA_ADMIN_SECRET) return json({ error: "admin_source_not_configured" }, 503);
  if (!(await authorizedAdmin(request, env.NEMANA_ADMIN_SECRET))) return json({ error: "unauthorized" }, 401);
  const body = await request.json().catch(() => null);
  const seriesTitle = cleanText(body?.seriesTitle, 160);
  const sourceUrl = cleanText(body?.url, 500);
  if (!seriesTitle || !sourceUrl) return json({ error: "invalid_source" }, 400);
  const parsedUrl = new URL(sourceUrl);
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "namu.wiki" || !parsedUrl.pathname.startsWith("/w/")) return json({ error: "source_not_allowed" }, 400);

  const response = await fetch(parsedUrl, { redirect: "error", headers: { accept: "text/html", "user-agent": "NemanaCatalog/2.0 (+personal-library; low-frequency-admin-request)" } });
  if (!response.ok || !response.body) return json({ error: "source_fetch_failed", status: response.status }, 502);
  const html = await readTextLimited(response.body, 1_500_000);
  const observedVolumes = extractReleaseVolumes(html);
  const confirmedLatestVolume = boundedInteger(body?.confirmedLatestVolume, 0, 1, 200);
  if (confirmedLatestVolume === 0) return json({ seriesTitle, sourceUrl, observedVolumes, latestCandidate: observedVolumes.at(-1) ?? 0, status: "confirmation_required" });
  if (!observedVolumes.includes(confirmedLatestVolume)) return json({ error: "confirmed_volume_not_observed", observedVolumes }, 400);

  const now = new Date().toISOString();
  const id = `namuwiki:${normalizeSearchText(seriesTitle)}`;
  await env.DB.prepare(`INSERT INTO series_sources (id, series_title, source_type, source_url, latest_volume, observed_volumes, status, observed_at)
    VALUES (?, ?, 'namuwiki', ?, ?, ?, 'confirmed', ?)
    ON CONFLICT(id) DO UPDATE SET series_title=excluded.series_title, source_url=excluded.source_url,
      latest_volume=excluded.latest_volume, observed_volumes=excluded.observed_volumes, status='confirmed', observed_at=excluded.observed_at`)
    .bind(id, seriesTitle, parsedUrl.href, confirmedLatestVolume, JSON.stringify(observedVolumes), now).run();
  return json({ ok: true, seriesTitle, latestVolume: confirmedLatestVolume, observedVolumes, status: "confirmed", observedAt: now });
}

async function registerFranchiseSource(request, env) {
  if (!env.DB || !env.NEMANA_ADMIN_SECRET) return json({ error: "admin_source_not_configured" }, 503);
  if (!(await authorizedAdmin(request, env.NEMANA_ADMIN_SECRET))) return json({ error: "unauthorized" }, 401);
  const body = await request.json().catch(() => null);
  const franchiseTitle = cleanText(body?.franchiseTitle, 160);
  const sourceUrl = cleanText(body?.url, 500);
  if (!franchiseTitle || !sourceUrl) return json({ error: "invalid_source" }, 400);
  const parsedUrl = new URL(sourceUrl);
  if (parsedUrl.protocol !== "https:" || parsedUrl.hostname !== "namu.wiki" || !parsedUrl.pathname.startsWith("/w/")) return json({ error: "source_not_allowed" }, 400);
  const response = await fetch(parsedUrl, { redirect: "error", headers: { accept: "text/html", "user-agent": "NemanaCatalog/2.0 (+personal-library; low-frequency-admin-request)" } });
  if (!response.ok || !response.body) return json({ error: "source_fetch_failed", status: response.status }, 502);
  const html = await readTextLimited(response.body, 1_500_000);
  const observedWorkTitles = extractWorkTitleCandidates(html);
  if (!Array.isArray(body?.confirmedWorks)) return json({ franchiseTitle, sourceUrl: parsedUrl.href, observedWorkTitles, status: "confirmation_required" });

  const allowedTypes = new Set(["original-manga", "spin-off-manga", "spin-off-novel", "anthology", "other-book"]);
  const observedKeys = new Set([franchiseTitle, ...observedWorkTitles].map(normalizeSearchText));
  const confirmedWorks = body.confirmedWorks.map((work) => ({
    title: cleanText(work?.title, 160), type: cleanText(work?.type, 40),
    aliases: Array.isArray(work?.aliases) ? work.aliases.map((alias) => cleanText(alias, 160)).filter(Boolean).slice(0, 20) : [],
  })).filter((work) => work.title && allowedTypes.has(work.type) && observedKeys.has(normalizeSearchText(work.title)));
  if (confirmedWorks.length !== body.confirmedWorks.length || confirmedWorks.length === 0) return json({ error: "invalid_confirmed_works", observedWorkTitles }, 400);

  const now = new Date().toISOString();
  const franchiseKey = normalizeSearchText(franchiseTitle);
  const statements = [env.DB.prepare("DELETE FROM franchise_works WHERE franchise_key=?").bind(franchiseKey)];
  for (const work of confirmedWorks) {
    const workKey = normalizeSearchText(work.title);
    statements.push(env.DB.prepare(`INSERT INTO franchise_works
      (id, franchise_key, franchise_title, work_key, work_title, aliases, work_type, source_url, status, observed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?)`)
      .bind(`${franchiseKey}:${workKey}:${work.type}`, franchiseKey, franchiseTitle, workKey, work.title, JSON.stringify(work.aliases), work.type, parsedUrl.href, now));
  }
  await env.DB.batch(statements);
  return json({ ok: true, franchiseTitle, confirmedWorks, status: "confirmed", observedAt: now });
}

async function applyFranchiseClassification(items, query, db) {
  if (!db || items.length === 0) {
    items.forEach((item) => { item.workClassification = "unlisted-review"; item.franchiseTitle = ""; });
    return;
  }
  try {
    const pattern = `%${escapeLike(query)}%`;
    const result = await db.prepare(`SELECT franchise_title, work_title, work_key, aliases, work_type FROM franchise_works
      WHERE status='confirmed' AND (franchise_title LIKE ? ESCAPE '\\' OR work_title LIKE ? ESCAPE '\\') LIMIT 200`).bind(pattern, pattern).all();
    const works = result.results || [];
    for (const item of items) {
      const itemKey = normalizeSearchText(item.seriesTitle || item.title);
      const match = works.find((work) => {
        const keys = [work.work_key, ...safeJsonArray(work.aliases).map(normalizeSearchText)].filter(Boolean);
        return keys.some((key) => itemKey === key || (Math.min(itemKey.length, key.length) >= 4 && (itemKey.includes(key) || key.includes(itemKey))));
      });
      item.workClassification = match ? (match.work_type === "original-manga" ? "confirmed-work" : "confirmed-spin-off") : "unlisted-review";
      item.franchiseTitle = match?.franchise_title || "";
      item.franchiseWorkType = match?.work_type || "";
    }
  } catch (error) {
    console.warn(JSON.stringify({ event: "franchise_classification_skipped", message: error instanceof Error ? error.message : String(error) }));
    items.forEach((item) => { item.workClassification = "unlisted-review"; item.franchiseTitle = ""; });
  }
}

function safeJsonArray(value) {
  try { const parsed = JSON.parse(value || "[]"); return Array.isArray(parsed) ? parsed : []; }
  catch { return []; }
}

function escapeLike(value) { return String(value).replace(/[\\%_]/g, (character) => `\\${character}`); }

async function authorizedAdmin(request, secret) {
  const provided = request.headers.get("x-nemana-admin-secret") || "";
  const [expectedHash, providedHash] = await Promise.all([sha256Bytes(secret), sha256Bytes(provided)]);
  let difference = expectedHash.length ^ providedHash.length;
  for (let index = 0; index < expectedHash.length; index++) difference |= expectedHash[index] ^ (providedHash[index] ?? 0);
  return difference === 0 && provided.length > 0;
}

async function sha256Bytes(value) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function readTextLimited(stream, maxBytes) {
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) { await reader.cancel(); throw new Error("source_too_large"); }
    chunks.push(value);
  }
  const joined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder().decode(joined);
}

async function loadReleaseHint(db, seriesTitle) {
  try {
    const row = await db.prepare(`SELECT source_type, latest_volume, observed_at FROM series_sources
      WHERE series_title=? AND status='confirmed' ORDER BY observed_at DESC LIMIT 1`).bind(seriesTitle).first();
    return row ? { sourceType: row.source_type, latestVolume: Number(row.latest_volume), observedAt: row.observed_at } : null;
  } catch (error) {
    console.warn(JSON.stringify({ event: "release_hint_read_skipped", message: error instanceof Error ? error.message : String(error) }));
    return null;
  }
}

async function findByIsbn(requestUrl, env, ctx) {
  const isbn = (requestUrl.searchParams.get("isbn") ?? "").replace(/[^0-9Xx]/g, "");
  if (!/^\d{13}$/.test(isbn) && !/^\d{9}[\dXx]$/.test(isbn)) {
    return json({ error: "invalid_isbn" }, 400);
  }

  const aladin = await fetchAladinIsbn(isbn, env.ALADIN_TTB_KEY);
  const normalized = normalizePayload(aladin, 1);
  normalized.items.forEach((item) => Object.assign(item, { verificationStatus: "aladin-verified", verifiedSources: ["aladin"] }));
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

async function fetchAladinSearch(query, queryType, page, key, sort = "Accuracy") {
  const upstream = new URL(ALADIN_SEARCH_URL);
  setCommonParams(upstream, key);
  upstream.searchParams.set("Query", query);
  upstream.searchParams.set("QueryType", queryType);
  upstream.searchParams.set("SearchTarget", "Book");
  upstream.searchParams.set("MaxResults", "50");
  upstream.searchParams.set("Start", String(page));
  upstream.searchParams.set("Sort", sort);
  return fetchAladin(upstream);
}

async function fetchAladinIsbn(isbn, key) {
  return fetchAladinItemLookup(isbn, { ttbKey: key });
}

function deduplicateBooks(items) {
  const unique = new Map();
  for (const item of items) {
    const key = (item.isbn13 || item.isbn10 || `${normalizeSearchText(item.title)}|${normalizeCreator(item.author)}|${normalizeSearchText(item.publisher)}`).toLowerCase();
    if (!unique.has(key)) unique.set(key, item);
  }
  return [...unique.values()];
}

async function verifyDiscoveredItems(items, key) {
  const results = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++;
      const item = items[index];
      const isbn = item.isbn13 || item.isbn10;
      if (!isbn) continue;
      const payload = await settleProvider("aladin-isbn-verification", fetchAladinIsbn(isbn, key));
      const verified = normalizePayload(payload, 1).items.find((candidate) => (candidate.isbn13 || candidate.isbn10) === isbn);
      if (!verified) continue;
      results[index] = {
        ...verified,
        seriesTitle: item.seriesTitle || verified.seriesTitle,
        editionName: item.editionName || verified.editionName, imprint: item.imprint || verified.imprint,
        volumeNumber: item.volumeNumber || verified.volumeNumber, subtitle: item.subtitle || verified.subtitle,
        volumeConfidence: item.volumeConfidence || verified.volumeConfidence,
        volumeEvidence: item.volumeEvidence || verified.volumeEvidence,
        standalone: item.standalone ?? verified.standalone,
      };
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, items.length) }, worker));
  return results.filter(Boolean);
}

async function loadStoredSeriesItems(db, seriesTitle, key) {
  try {
    const result = await db.prepare(`SELECT isbn FROM catalog_items
      WHERE series_title = ? AND verification_status != 'national-library-only'
      ORDER BY volume_number LIMIT 200`).bind(seriesTitle).all();
    const seeds = (result.results || []).map((row) => ({ isbn13: String(row.isbn || ""), isbn10: "" }));
    return verifyDiscoveredItems(seeds, key);
  } catch (error) {
    console.warn(JSON.stringify({ event: "catalog_series_seed_skipped", message: error instanceof Error ? error.message : String(error) }));
    return [];
  }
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
    pageSize: 50,
    items,
  };
}

function normalizeBook(book) {
  const rawPublisher = book.publisher ?? "";
  return {
    title: book.title ?? "",
    author: normalizeAuthorDisplay(book.author ?? ""),
    publisher: normalizePublisherDisplay(rawPublisher), rawPublisher,
    publishedAt: book.pubDate ?? "",
    isbn10: book.isbn ?? "",
    isbn13: book.isbn13 ?? "",
    category: book.categoryName ?? "",
    coverUrl: book.cover ?? "",
    productUrl: book.link ?? "",
    description: book.description ?? "",
    sourceName: "알라딘",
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
  const category = (item.category ?? "").normalize("NFKC");
  if (!item.isbn13 && !item.isbn10) return false;
  if (hasExcludedPublisherQualifier(item.rawPublisher)) return false;
  if (category && !category.startsWith("국내도서>만화/라이트노벨")) return false;
  if (/(아트북|화집|일러스트집|설정집)/i.test(category)) return false;
  return classifyPublicationProduct({ title: item.title, category }).eligible;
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
  const expectedPublisher = normalizeSearchText(normalizePublisherDisplay(cleanText(requestUrl.searchParams.get("publisher"), 120)));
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
    const statements = items.map((item) => db.prepare(`SELECT series_id, series_title, volume_number, subtitle, edition_name, confidence, evidence, standalone, verification_status, verified_sources, work_classification, franchise_title, franchise_work_type
      FROM catalog_items WHERE isbn=? AND verification_status != 'national-library-only'`).bind(item.isbn13 || item.isbn10));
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
        verificationStatus: items[index].verificationStatus || saved.verification_status || "aladin-verified",
        verifiedSources: items[index].verifiedSources?.length ? items[index].verifiedSources : ["aladin"],
        workClassification: items[index].workClassification || saved.work_classification || "unlisted-review",
        franchiseTitle: items[index].franchiseTitle || saved.franchise_title || "",
        franchiseWorkType: items[index].franchiseWorkType || saved.franchise_work_type || "",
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
      statements.push(db.prepare(`INSERT INTO catalog_items (isbn, series_id, series_title, raw_title, volume_number, subtitle, publisher, raw_publisher, imprint, edition_name, category, published_at, confidence, evidence, standalone, verification_status, verified_sources, work_classification, franchise_title, franchise_work_type, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(isbn) DO UPDATE SET series_id=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.series_id ELSE excluded.series_id END,
        series_title=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.series_title ELSE excluded.series_title END,
        raw_title=excluded.raw_title, volume_number=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.volume_number ELSE excluded.volume_number END,
        subtitle=excluded.subtitle, publisher=excluded.publisher, imprint=excluded.imprint, edition_name=excluded.edition_name,
        category=excluded.category, published_at=excluded.published_at, confidence=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.confidence ELSE excluded.confidence END,
        evidence=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.evidence ELSE excluded.evidence END,
        standalone=CASE WHEN catalog_items.confidence='corrected' THEN catalog_items.standalone ELSE excluded.standalone END,
        verification_status=excluded.verification_status, verified_sources=excluded.verified_sources,
        raw_publisher=excluded.raw_publisher, work_classification=excluded.work_classification,
        franchise_title=excluded.franchise_title, franchise_work_type=excluded.franchise_work_type, updated_at=excluded.updated_at`)
        .bind(isbn, seriesId, item.seriesTitle, item.title, item.volumeNumber, item.subtitle || "", item.publisher, item.rawPublisher || item.publisher, item.imprint || "", item.editionName, item.category, item.publishedAt, item.volumeConfidence, item.volumeEvidence, item.standalone ? 1 : 0, item.verificationStatus || "aladin-verified", (item.verifiedSources || []).join(","), item.workClassification || "unlisted-review", item.franchiseTitle || "", item.franchiseWorkType || "", now));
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
      "access-control-allow-headers": "content-type, authorization, x-nemana-admin-secret",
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
