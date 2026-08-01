const ALADIN_SEARCH_URL = "https://www.aladin.co.kr/ttb/api/ItemSearch.aspx";
const ALADIN_LOOKUP_URL = "https://www.aladin.co.kr/ttb/api/ItemLookUp.aspx";
const API_VERSION = "20131101";

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return corsPreflight();

    const url = new URL(request.url);
    if (url.pathname === "/" || url.pathname === "/health") {
      return json({ ok: true, service: "nemana-api", version: "1.3.0", profiles: Boolean(env.DB) });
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
