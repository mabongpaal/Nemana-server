import { canonicalizeIsbn } from "../domain/isbn.js";
import { createItemId, createSeriesId, createVerificationEventId, createVolumeId } from "../domain/catalog-ids.js";
import { volumeKey } from "../domain/volume-resolver.js";

export class CanonicalCatalogRepository {
  constructor(db) {
    if (!db || typeof db.prepare !== "function") throw new TypeError("A D1 database binding is required");
    this.db = db;
  }

  async createSeries(input) {
    const now = input.now || new Date().toISOString();
    const series = {
      id: input.id || createSeriesId(), identityKey: nullableText(input.identityKey),
      creationGuardKey: nullableText(input.creationGuardKey),
      title: requiredText(input.title, "title"), normalizedTitle: requiredText(input.normalizedTitle, "normalizedTitle"),
      authorDisplay: text(input.authorDisplay), authorKey: text(input.authorKey), category: text(input.category),
      status: text(input.status) || "ACTIVE", createdAt: now, updatedAt: now,
    };
    await this.db.prepare(`INSERT INTO canonical_series
      (id, identity_key, creation_guard_key, title, normalized_title, author_display, author_key, category, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(series.id, series.identityKey, series.creationGuardKey, series.title, series.normalizedTitle, series.authorDisplay, series.authorKey, series.category, series.status, series.createdAt, series.updatedAt).run();
    return series;
  }

  async getSeriesById(id) {
    return mapSeries(await this.db.prepare("SELECT * FROM canonical_series WHERE id = ?").bind(id).first());
  }

  async getSeriesByIds(seriesIds) {
    const ids = uniqueTextIds(seriesIds);
    if (ids.length === 0) return [];
    const values = [];
    for (const idChunk of chunks(ids, D1_MAX_BOUND_PARAMETERS)) {
      const placeholders = idChunk.map(() => "?").join(", ");
      const result = await this.db.prepare(`SELECT * FROM canonical_series WHERE id IN (${placeholders})`).bind(...idChunk).all();
      values.push(...(result.results || []).map(mapSeries));
    }
    return values;
  }

  async findSeriesCandidatesByIdentityKey(identityKey) {
    const result = await this.db.prepare("SELECT * FROM canonical_series WHERE identity_key = ? ORDER BY created_at, id").bind(identityKey).all();
    return (result.results || []).map(mapSeries);
  }

  async findSeriesCandidatesByNormalizedTitle(normalizedTitle) {
    const result = await this.db.prepare("SELECT * FROM canonical_series WHERE normalized_title = ? ORDER BY created_at, id").bind(normalizedTitle).all();
    return (result.results || []).map(mapSeries);
  }

  async findSeriesCandidatesByNormalizedAlias(normalizedAlias) {
    const result = await this.db.prepare(`SELECT s.* FROM canonical_series s
      INNER JOIN canonical_series_aliases a ON a.series_id = s.id
      WHERE a.normalized_alias = ? AND a.alias_type = 'IDENTITY_ALIAS'
      ORDER BY s.created_at, s.id`).bind(normalizedAlias).all();
    return (result.results || []).map(mapSeries);
  }

  async findSeriesCandidatesByIdentityAlias(normalizedAlias) {
    return this.findSeriesCandidatesByNormalizedAlias(normalizedAlias);
  }

  async findSeriesForSearch(normalizedQuery, options = {}) {
    const query = requiredText(normalizedQuery, "normalizedQuery");
    const limit = Math.min(Math.max(Number(options.limit) || 100, 1), 500);
    const offset = Math.max(Number.isInteger(Number(options.offset)) ? Number(options.offset) : 0, 0);
    const result = await this.db.prepare(`SELECT * FROM (
        SELECT s.*, 'TITLE' AS match_source, NULL AS alias_type,
          s.normalized_title AS matched_normalized,
          CASE WHEN s.normalized_title = ? THEN 1
            WHEN instr(s.normalized_title, ?) = 1 THEN 4 ELSE 6 END AS match_rank
        FROM canonical_series s
        WHERE instr(s.normalized_title, ?) > 0
        UNION ALL
        SELECT s.*, 'ALIAS' AS match_source, a.alias_type AS alias_type,
          a.normalized_alias AS matched_normalized,
          CASE WHEN a.normalized_alias = ? AND a.alias_type = 'IDENTITY_ALIAS' THEN 2
            WHEN a.normalized_alias = ? THEN 3
            WHEN instr(a.normalized_alias, ?) = 1 THEN 5 ELSE 7 END AS match_rank
        FROM canonical_series_aliases a
        INNER JOIN canonical_series s ON s.id = a.series_id
        WHERE instr(a.normalized_alias, ?) > 0
      ) discovery
      ORDER BY match_rank, normalized_title, created_at, id, match_source, matched_normalized
      LIMIT ? OFFSET ?`).bind(
        query, query, query,
        query, query, query, query,
        limit, offset,
      ).all();
    return (result.results || []).map((row) => ({
      series: mapSeries(row),
      matchSource: row.match_source,
      aliasType: row.alias_type,
      matchedNormalized: row.matched_normalized,
      matchRank: Number(row.match_rank),
    }));
  }

  async listSeriesRedirects() {
    const result = await this.db.prepare("SELECT * FROM catalog_redirects WHERE entity_type = 'SERIES' ORDER BY old_id").all();
    return (result.results || []).map(mapRedirect);
  }

  async getSeriesSearchSummariesByIds(seriesIds) {
    const ids = uniqueTextIds(seriesIds);
    if (ids.length === 0) return [];
    const summariesById = new Map();
    for (const idChunk of chunks(ids, D1_MAX_BOUND_PARAMETERS)) {
      const placeholders = idChunk.map(() => "?").join(", ");
      const result = await this.db.prepare(`SELECT s.*,
          (SELECT COUNT(*) FROM canonical_volumes v
            WHERE v.series_id = s.id AND v.verification_status = 'VERIFIED'
              AND EXISTS (SELECT 1 FROM canonical_items i WHERE i.volume_id = v.id AND i.verification_status = 'VERIFIED' AND i.edition_class = 'NORMAL')) AS volume_count,
          (SELECT pi.cover_url FROM canonical_volumes v
            INNER JOIN canonical_items pi ON pi.id = v.primary_item_id
            WHERE v.series_id = s.id AND v.verification_status = 'VERIFIED'
              AND pi.verification_status = 'VERIFIED' AND pi.edition_class = 'NORMAL' AND trim(pi.cover_url) <> ''
            ORDER BY v.sort_order, v.id LIMIT 1) AS representative_cover_url
        FROM canonical_series s
        WHERE s.id IN (${placeholders})
          AND EXISTS (SELECT 1 FROM canonical_volumes v
            INNER JOIN canonical_items i ON i.volume_id = v.id
            WHERE v.series_id = s.id AND v.verification_status = 'VERIFIED'
              AND i.verification_status = 'VERIFIED' AND i.edition_class = 'NORMAL')`).bind(...idChunk).all();
      for (const row of result.results || []) {
        summariesById.set(row.id, {
          series: mapSeries(row),
          volumeCount: Number(row.volume_count) || 0,
          representativeCoverUrl: row.representative_cover_url || null,
        });
      }
    }
    return ids.map((id) => summariesById.get(id)).filter(Boolean);
  }

  async listSeriesAliases(seriesId) {
    const result = await this.db.prepare(`SELECT series_id, alias, normalized_alias, source, confidence, alias_type
      FROM canonical_series_aliases WHERE series_id = ? ORDER BY normalized_alias`).bind(seriesId).all();
    return (result.results || []).map((row) => ({
      seriesId: row.series_id, alias: row.alias, normalizedAlias: row.normalized_alias, source: row.source, confidence: row.confidence,
      type: aliasType(row.alias_type),
    }));
  }

  async updateSeriesMetadata(id, patch) {
    const values = pickUpdates(patch, SERIES_UPDATES);
    values.updatedAt = patch.updatedAt || new Date().toISOString();
    await runUpdate(this.db, "canonical_series", id, values, SERIES_UPDATES);
    return this.getSeriesById(id);
  }

  async addSeriesAlias(input) {
    const type = aliasType(input.type);
    await this.db.prepare(`INSERT INTO canonical_series_aliases
      (series_id, alias, normalized_alias, source, confidence, alias_type) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(series_id, normalized_alias) DO UPDATE SET
        alias=excluded.alias, source=excluded.source, confidence=excluded.confidence, alias_type=excluded.alias_type`)
      .bind(input.seriesId, requiredText(input.alias, "alias"), requiredText(input.normalizedAlias, "normalizedAlias"), text(input.source), Number(input.confidence ?? 0), type).run();
  }

  async createVolume(input) {
    const now = input.now || new Date().toISOString();
    const volume = {
      id: input.id || createVolumeId(), seriesId: requiredText(input.seriesId, "seriesId"),
      volumeKind: requiredText(input.volumeKind, "volumeKind"), volumeNumber: nullableNumber(input.volumeNumber),
      volumeLabel: requiredText(input.volumeLabel, "volumeLabel"), sortOrder: requiredNumber(input.sortOrder, "sortOrder"),
      primaryItemId: nullableText(input.primaryItemId), verificationStatus: requiredText(input.verificationStatus, "verificationStatus"),
      createdAt: now, updatedAt: now,
    };
    assertCanonicalVolumeShape(volume);
    volume.logicalKey = assertDerivedVolumeLogicalKey(input.logicalKey, volume, "logicalKey");
    await this.db.prepare(`INSERT INTO canonical_volumes
      (id, series_id, volume_kind, volume_number, volume_label, logical_key, sort_order, primary_item_id, verification_status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(volume.id, volume.seriesId, volume.volumeKind, volume.volumeNumber, volume.volumeLabel, volume.logicalKey, volume.sortOrder, volume.primaryItemId, volume.verificationStatus, volume.createdAt, volume.updatedAt).run();
    return volume;
  }

  async getVolumeById(id) {
    return mapVolume(await this.db.prepare("SELECT * FROM canonical_volumes WHERE id = ?").bind(id).first());
  }

  async getVolumesByIds(volumeIds) {
    const ids = uniqueTextIds(volumeIds);
    if (ids.length === 0) return [];
    const values = [];
    for (const idChunk of chunks(ids, D1_MAX_BOUND_PARAMETERS)) {
      const placeholders = idChunk.map(() => "?").join(", ");
      const result = await this.db.prepare(`SELECT * FROM canonical_volumes WHERE id IN (${placeholders})`).bind(...idChunk).all();
      values.push(...(result.results || []).map(mapVolume));
    }
    return values;
  }

  async listVolumesBySeriesId(seriesId) {
    const result = await this.db.prepare("SELECT * FROM canonical_volumes WHERE series_id = ? ORDER BY sort_order, id").bind(seriesId).all();
    return (result.results || []).map(mapVolume);
  }

  async listVerifiedVolumesBySeriesId(seriesId) {
    const result = await this.db.prepare(`SELECT * FROM canonical_volumes
      WHERE series_id = ? AND verification_status = 'VERIFIED'
      ORDER BY sort_order, id`).bind(seriesId).all();
    return (result.results || []).map(mapVolume);
  }

  async listVerifiedNormalItemsByVolumeIds(volumeIds) {
    const ids = uniqueTextIds(volumeIds);
    if (ids.length === 0) return [];
    const items = [];
    for (const idChunk of chunks(ids, D1_MAX_BOUND_PARAMETERS)) {
      const placeholders = idChunk.map(() => "?").join(", ");
      const result = await this.db.prepare(`SELECT * FROM canonical_items
        WHERE volume_id IN (${placeholders})
          AND verification_status = 'VERIFIED' AND edition_class = 'NORMAL'
        ORDER BY volume_id, published_at, isbn13, id`).bind(...idChunk).all();
      items.push(...(result.results || []).map(mapItem));
    }
    return items.sort(compareCanonicalItems);
  }

  async updateVolumeMetadata(id, patch) {
    if (Object.hasOwn(patch, "seriesId")) throw volumeIntegrityError("VOLUME_SERIES_IMMUTABLE");
    if (Object.hasOwn(patch, "logicalKey")) throw volumeIntegrityError("VOLUME_LOGICAL_KEY_DIRECT_UPDATE_FORBIDDEN");
    const current = await this.getVolumeById(id);
    if (!current) throw new Error(`Canonical volume not found: ${id}`);
    const currentLogicalKey = assertDerivedVolumeLogicalKey(current.logicalKey, current, "stored logicalKey");
    const prospective = normalizeProspectiveVolume(current, patch);
    assertCanonicalVolumeShape(prospective);
    const prospectiveLogicalKey = requiredDerivedVolumeLogicalKey(prospective);
    if (prospectiveLogicalKey !== currentLogicalKey) throw volumeIntegrityError("VOLUME_LOGICAL_IDENTITY_IMMUTABLE");
    const values = pickUpdates(patch, VOLUME_UPDATES);
    for (const key of Object.keys(VOLUME_IDENTITY_UPDATES)) {
      if (Object.hasOwn(values, key)) values[key] = prospective[key];
    }
    values.updatedAt = patch.updatedAt || new Date().toISOString();
    await runUpdate(this.db, "canonical_volumes", id, values, VOLUME_UPDATES);
    return this.getVolumeById(id);
  }

  async createItem(input) {
    const isbn13 = canonicalizeIsbn(input.isbn13);
    if (!isbn13) throw new TypeError("A checksum-verified Bookland ISBN is required");
    const now = input.now || new Date().toISOString();
    const item = {
      id: input.id || createItemId(), volumeId: requiredText(input.volumeId, "volumeId"), isbn13,
      rawTitle: requiredText(input.rawTitle, "rawTitle"), publisher: text(input.publisher), publishedAt: text(input.publishedAt),
      coverUrl: text(input.coverUrl), editionClass: requiredText(input.editionClass, "editionClass"),
      verificationStatus: requiredText(input.verificationStatus, "verificationStatus"), verifiedAt: nullableText(input.verifiedAt),
      createdAt: now, updatedAt: now,
    };
    await this.db.prepare(`INSERT INTO canonical_items
      (id, volume_id, isbn13, raw_title, publisher, published_at, cover_url, edition_class, verification_status, verified_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(item.id, item.volumeId, item.isbn13, item.rawTitle, item.publisher, item.publishedAt, item.coverUrl, item.editionClass, item.verificationStatus, item.verifiedAt, item.createdAt, item.updatedAt).run();
    return item;
  }

  async getItemByIsbn(isbn) {
    const isbn13 = canonicalizeIsbn(isbn);
    if (!isbn13) return null;
    return mapItem(await this.db.prepare("SELECT * FROM canonical_items WHERE isbn13 = ?").bind(isbn13).first());
  }

  async listVerifiedNormalItemsByIsbns(isbns) {
    const ids = uniqueTextIds(isbns.map(canonicalizeIsbn).filter(Boolean));
    if (ids.length === 0) return [];
    const values = [];
    for (const idChunk of chunks(ids, D1_MAX_BOUND_PARAMETERS)) {
      const placeholders = idChunk.map(() => "?").join(", ");
      const result = await this.db.prepare(`SELECT * FROM canonical_items
        WHERE isbn13 IN (${placeholders})
          AND verification_status = 'VERIFIED' AND edition_class = 'NORMAL'`).bind(...idChunk).all();
      values.push(...(result.results || []).map(mapItem));
    }
    return values;
  }

  async getItemById(id) {
    return mapItem(await this.db.prepare("SELECT * FROM canonical_items WHERE id = ?").bind(id).first());
  }

  async setVolumePrimaryItem(volumeId, itemId, updatedAt = new Date().toISOString()) {
    const volume = await this.getVolumeById(volumeId);
    if (!volume) throw new Error(`Canonical volume not found: ${volumeId}`);
    if (itemId !== null) {
      const item = await this.getItemById(itemId);
      if (!item) throw new Error(`Canonical item not found: ${itemId}`);
      if (item.volumeId !== volumeId) throw new Error("Primary item must belong to the same canonical volume");
    }
    await this.db.prepare("UPDATE canonical_volumes SET primary_item_id = ?, updated_at = ? WHERE id = ?")
      .bind(itemId, updatedAt, volumeId).run();
  }

  async saveRedirect(input) {
    const entityType = redirectType(input.entityType);
    const oldId = redirectId(input.oldId, entityType, "oldId");
    const newId = redirectId(input.newId, entityType, "newId");
    if (oldId === newId) throw new Error("Catalog redirect cannot point to itself");
    await this.assertRedirectDoesNotCreateCycle(oldId, newId, entityType);
    await this.db.prepare(`INSERT INTO catalog_redirects (old_id, new_id, entity_type, reason, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(old_id) DO UPDATE SET new_id=excluded.new_id, entity_type=excluded.entity_type, reason=excluded.reason`)
      .bind(oldId, newId, entityType, text(input.reason), input.createdAt || new Date().toISOString()).run();
  }

  async assertRedirectDoesNotCreateCycle(oldId, newId, entityType) {
    const visited = new Set();
    let currentId = newId;
    for (let hops = 0; hops < 100; hops += 1) {
      if (currentId === oldId || visited.has(currentId)) throw new Error("Catalog redirect cycle detected");
      visited.add(currentId);
      const redirect = await this.getRedirect(currentId);
      if (!redirect) return;
      if (redirect.entityType !== entityType) throw new Error("Catalog redirect entity type mismatch");
      currentId = redirect.newId;
    }
    throw new Error("Catalog redirect hop limit exceeded");
  }

  async getRedirect(oldId) {
    return mapRedirect(await this.db.prepare("SELECT * FROM catalog_redirects WHERE old_id = ?").bind(oldId).first());
  }

  async getRedirectsByOldIds(oldIds) {
    const ids = uniqueTextIds(oldIds);
    if (ids.length === 0) return [];
    const values = [];
    for (const idChunk of chunks(ids, D1_MAX_BOUND_PARAMETERS)) {
      const placeholders = idChunk.map(() => "?").join(", ");
      const result = await this.db.prepare(`SELECT * FROM catalog_redirects
        WHERE old_id IN (${placeholders}) ORDER BY old_id`).bind(...idChunk).all();
      values.push(...(result.results || []).map(mapRedirect));
    }
    return values;
  }

  async listRedirectsByEntityType(entityType) {
    const type = redirectType(entityType);
    const result = await this.db.prepare("SELECT * FROM catalog_redirects WHERE entity_type = ? ORDER BY old_id").bind(type).all();
    return (result.results || []).map(mapRedirect);
  }

  async resolveRedirect(id, options = {}) {
    const maxHops = options.maxHops ?? 20;
    const visited = new Set();
    let currentId = id;
    for (let hops = 0; hops < maxHops; hops += 1) {
      if (visited.has(currentId)) throw new Error("Catalog redirect cycle detected");
      visited.add(currentId);
      const redirect = await this.getRedirect(currentId);
      if (!redirect || (options.entityType && redirect.entityType !== options.entityType)) {
        return { id: currentId, redirected: currentId !== id, hops };
      }
      currentId = redirect.newId;
    }
    throw new Error("Catalog redirect hop limit exceeded");
  }

  async resolveRedirects(ids, options = {}) {
    const requestedIds = uniqueTextIds(ids);
    if (requestedIds.length === 0) return [];
    const maxHops = options.maxHops ?? 20;
    const entityType = options.entityType ?? null;
    const query = await this.db.prepare(`WITH RECURSIVE
      requested(input_order, start_id) AS (
        SELECT CAST(key AS INTEGER), CAST(value AS TEXT)
        FROM json_each(?)
      ),
      redirect_walk(input_order, start_id, current_id, depth) AS (
        SELECT input_order, start_id, start_id, 0 FROM requested
        UNION ALL
        SELECT walk.input_order, walk.start_id, redirect.new_id, walk.depth + 1
        FROM redirect_walk walk
        INNER JOIN catalog_redirects redirect ON redirect.old_id = walk.current_id
        WHERE walk.depth + 1 < ?
          AND (? IS NULL OR redirect.entity_type = ?)
      )
      SELECT walk.input_order, walk.start_id, walk.current_id, walk.depth,
        redirect.old_id AS redirect_old_id,
        redirect.new_id AS redirect_new_id,
        redirect.entity_type AS redirect_entity_type
      FROM redirect_walk walk
      LEFT JOIN catalog_redirects redirect ON redirect.old_id = walk.current_id
      ORDER BY walk.input_order, walk.depth`)
      .bind(JSON.stringify(requestedIds), maxHops, entityType, entityType).all();
    const rowsByStartId = new Map();
    for (const row of query.results || []) {
      const rows = rowsByStartId.get(row.start_id) || [];
      rows.push(row);
      rowsByStartId.set(row.start_id, rows);
    }
    return requestedIds.map((id) => resolveRedirectRows(id, rowsByStartId.get(id) || [], { maxHops, entityType }));
  }

  async recordVerificationEvent(input) {
    const event = {
      id: input.id || createVerificationEventId(), entityType: requiredText(input.entityType, "entityType"),
      entityId: requiredText(input.entityId, "entityId"), status: requiredText(input.status, "status"),
      reason: text(input.reason), evidenceJson: JSON.stringify(input.evidence ?? []), createdAt: input.createdAt || new Date().toISOString(),
    };
    await this.db.prepare(`INSERT INTO catalog_verification_events
      (id, entity_type, entity_id, status, reason, evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(event.id, event.entityType, event.entityId, event.status, event.reason, event.evidenceJson, event.createdAt).run();
    return event;
  }

  /** Commits an already-validated S6 write plan as one D1 atomic batch. */
  async commitVerifiedCatalogWritePlan(plan) {
    if (!this.db || typeof this.db.batch !== "function") throw new TypeError("D1 batch() is required for atomic canonical persistence");
    const statements = [];
    if (plan.series) {
      const value = plan.series;
      statements.push(this.db.prepare(`INSERT INTO canonical_series
        (id, identity_key, creation_guard_key, title, normalized_title, author_display, author_key, category, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(requiredText(value.id, "series.id"), nullableText(value.identityKey), nullableText(value.creationGuardKey), requiredText(value.title, "series.title"), requiredText(value.normalizedTitle, "series.normalizedTitle"), text(value.authorDisplay), text(value.authorKey), text(value.category), text(value.status) || "ACTIVE", requiredText(value.createdAt, "series.createdAt"), requiredText(value.updatedAt, "series.updatedAt")));
    }
    if (plan.volume) {
      const value = normalizePlannedVolume(plan.volume);
      assertCanonicalVolumeShape(value);
      const logicalKey = assertDerivedVolumeLogicalKey(value.logicalKey, value, "volume.logicalKey");
      statements.push(this.db.prepare(`INSERT INTO canonical_volumes
        (id, series_id, volume_kind, volume_number, volume_label, logical_key, sort_order, primary_item_id, verification_status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`)
        .bind(requiredText(value.id, "volume.id"), requiredText(value.seriesId, "volume.seriesId"), requiredText(value.volumeKind, "volume.volumeKind"), nullableNumber(value.volumeNumber), requiredText(value.volumeLabel, "volume.volumeLabel"), logicalKey, requiredNumber(value.sortOrder, "volume.sortOrder"), requiredText(value.verificationStatus, "volume.verificationStatus"), requiredText(value.createdAt, "volume.createdAt"), requiredText(value.updatedAt, "volume.updatedAt")));
    }
    if (plan.item) {
      const value = plan.item;
      const isbn13 = canonicalizeIsbn(value.isbn13);
      if (!isbn13) throw new TypeError("A checksum-verified Bookland ISBN is required");
      statements.push(this.db.prepare(`INSERT INTO canonical_items
        (id, volume_id, isbn13, raw_title, publisher, published_at, cover_url, edition_class, verification_status, verified_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(requiredText(value.id, "item.id"), requiredText(value.volumeId, "item.volumeId"), isbn13, requiredText(value.rawTitle, "item.rawTitle"), text(value.publisher), text(value.publishedAt), text(value.coverUrl), requiredText(value.editionClass, "item.editionClass"), requiredText(value.verificationStatus, "item.verificationStatus"), nullableText(value.verifiedAt), requiredText(value.createdAt, "item.createdAt"), requiredText(value.updatedAt, "item.updatedAt")));
    }
    if (plan.primaryItem) {
      statements.push(this.db.prepare("UPDATE canonical_volumes SET primary_item_id = ?, updated_at = ? WHERE id = ? AND primary_item_id IS NULL")
        .bind(requiredText(plan.primaryItem.itemId, "primaryItem.itemId"), requiredText(plan.primaryItem.updatedAt, "primaryItem.updatedAt"), requiredText(plan.primaryItem.volumeId, "primaryItem.volumeId")));
    }
    if (plan.verificationEvent) {
      const value = plan.verificationEvent;
      statements.push(this.db.prepare(`INSERT INTO catalog_verification_events
        (id, entity_type, entity_id, status, reason, evidence_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(requiredText(value.id, "verificationEvent.id"), requiredText(value.entityType, "verificationEvent.entityType"), requiredText(value.entityId, "verificationEvent.entityId"), requiredText(value.status, "verificationEvent.status"), text(value.reason), JSON.stringify(value.evidence ?? []), requiredText(value.createdAt, "verificationEvent.createdAt")));
    }
    if (statements.length === 0) throw new TypeError("Canonical write plan is empty");
    return this.db.batch(statements);
  }
}

export function createCanonicalCatalogRepository(db) {
  return new CanonicalCatalogRepository(db);
}

export function assertCanonicalVolumeShape(volume) {
  const supportedKinds = new Set(["NUMBERED", "FRACTIONAL", "LABELED", "ALPHANUMERIC"]);
  if (!supportedKinds.has(volume?.volumeKind)) throw volumeIntegrityError("UNSUPPORTED_VOLUME_KIND");
  if (typeof volume.volumeLabel !== "string" || !volume.volumeLabel.trim()) throw volumeIntegrityError("VOLUME_LABEL_REQUIRED");
  if (volume.volumeKind === "NUMBERED") {
    if (!Number.isInteger(volume.volumeNumber) || volume.volumeNumber < 0) {
      throw volumeIntegrityError("NUMBERED_VOLUME_REQUIRES_NONNEGATIVE_INTEGER");
    }
  } else if (volume.volumeNumber !== null) {
    throw volumeIntegrityError("NON_NUMBERED_VOLUME_NUMBER_MUST_BE_NULL");
  }
  if (!volumeKey(volume)) throw volumeIntegrityError("VOLUME_LOGICAL_KEY_REQUIRED");
  return volume;
}

const SERIES_UPDATES = Object.freeze({
  identityKey: "identity_key", creationGuardKey: "creation_guard_key", title: "title", normalizedTitle: "normalized_title", authorDisplay: "author_display",
  authorKey: "author_key", category: "category", status: "status", updatedAt: "updated_at",
});
const D1_MAX_BOUND_PARAMETERS = 100;
const VOLUME_UPDATES = Object.freeze({
  volumeKind: "volume_kind", volumeNumber: "volume_number", volumeLabel: "volume_label",
  sortOrder: "sort_order", primaryItemId: "primary_item_id", verificationStatus: "verification_status", updatedAt: "updated_at",
});
const VOLUME_IDENTITY_UPDATES = Object.freeze({
  volumeKind: "volume_kind", volumeNumber: "volume_number", volumeLabel: "volume_label",
});

function normalizeProspectiveVolume(current, patch) {
  const identityPatch = pickUpdates(patch, VOLUME_IDENTITY_UPDATES);
  if (Object.hasOwn(identityPatch, "volumeKind")) identityPatch.volumeKind = requiredText(identityPatch.volumeKind, "volumeKind");
  if (Object.hasOwn(identityPatch, "volumeNumber")) identityPatch.volumeNumber = nullableNumber(identityPatch.volumeNumber);
  if (Object.hasOwn(identityPatch, "volumeLabel")) identityPatch.volumeLabel = requiredText(identityPatch.volumeLabel, "volumeLabel");
  return { ...current, ...identityPatch };
}

function normalizePlannedVolume(value) {
  return {
    ...value,
    volumeKind: requiredText(value.volumeKind, "volume.volumeKind"),
    volumeNumber: nullableNumber(value.volumeNumber),
    volumeLabel: requiredText(value.volumeLabel, "volume.volumeLabel"),
  };
}

function pickUpdates(input, allowed) {
  return Object.fromEntries(Object.keys(allowed).filter((key) => Object.hasOwn(input, key)).map((key) => [key, input[key]]));
}

async function runUpdate(db, table, id, values, allowed) {
  const entries = Object.entries(values);
  const assignments = entries.map(([key]) => `${allowed[key]} = ?`).join(", ");
  await db.prepare(`UPDATE ${table} SET ${assignments} WHERE id = ?`).bind(...entries.map(([, value]) => value), id).run();
}

function mapSeries(row) { return row ? { id: row.id, identityKey: row.identity_key, creationGuardKey: row.creation_guard_key ?? null, title: row.title, normalizedTitle: row.normalized_title, authorDisplay: row.author_display, authorKey: row.author_key, category: row.category, status: row.status, createdAt: row.created_at, updatedAt: row.updated_at } : null; }
function mapVolume(row) { return row ? { id: row.id, seriesId: row.series_id, volumeKind: row.volume_kind, volumeNumber: row.volume_number, volumeLabel: row.volume_label, logicalKey: row.logical_key ?? volumeKey({ volumeKind: row.volume_kind, volumeNumber: row.volume_number, volumeLabel: row.volume_label }), sortOrder: row.sort_order, primaryItemId: row.primary_item_id, verificationStatus: row.verification_status, createdAt: row.created_at, updatedAt: row.updated_at } : null; }
function mapItem(row) { return row ? { id: row.id, volumeId: row.volume_id, isbn13: row.isbn13, rawTitle: row.raw_title, publisher: row.publisher, publishedAt: row.published_at, coverUrl: row.cover_url, editionClass: row.edition_class, verificationStatus: row.verification_status, verifiedAt: row.verified_at, createdAt: row.created_at, updatedAt: row.updated_at } : null; }
function mapRedirect(row) { return row ? { oldId: row.old_id, newId: row.new_id, entityType: row.entity_type, reason: row.reason, createdAt: row.created_at } : null; }
function text(value) { return typeof value === "string" ? value : ""; }
function nullableText(value) { return value == null || value === "" ? null : String(value); }
function requiredText(value, name) { const result = text(value).trim(); if (!result) throw new TypeError(`${name} is required`); return result; }
function nullableNumber(value) { if (value == null) return null; const number = Number(value); if (!Number.isFinite(number)) throw new TypeError("volumeNumber must be numeric or null"); return number; }
function requiredNumber(value, name) { const number = Number(value); if (!Number.isFinite(number)) throw new TypeError(`${name} must be numeric`); return number; }
function requiredDerivedVolumeLogicalKey(value) {
  const derived = volumeKey(value);
  if (!derived) throw volumeIntegrityError("VOLUME_LOGICAL_KEY_REQUIRED");
  return derived;
}
function assertDerivedVolumeLogicalKey(supplied, value, name) {
  const derived = requiredDerivedVolumeLogicalKey(value);
  if (supplied != null && requiredText(supplied, name) !== derived) throw volumeIntegrityError("VOLUME_LOGICAL_KEY_MISMATCH");
  return derived;
}
function volumeIntegrityError(code) { const error = new Error(code); error.code = code; return error; }
function redirectType(value) { if (value !== "SERIES" && value !== "VOLUME") throw new TypeError("entityType must be SERIES or VOLUME"); return value; }
function aliasType(value) {
  const type = value ?? "IDENTITY_ALIAS";
  if (type !== "IDENTITY_ALIAS" && type !== "SEARCH_ALIAS") throw new TypeError("alias type must be IDENTITY_ALIAS or SEARCH_ALIAS");
  return type;
}
function redirectId(value, entityType, name) {
  const id = requiredText(value, name);
  const prefix = entityType === "SERIES" ? "ser_" : "vol_";
  if (!id.startsWith(prefix)) throw new TypeError(`${name} must use the ${prefix} prefix`);
  return id;
}
function uniqueTextIds(values) { return [...new Set((values || []).map((value) => String(value)).filter(Boolean))]; }
function chunks(values, size) { const result = []; for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size)); return result; }
function compareCanonicalItems(left, right) {
  return compareText(left.volumeId, right.volumeId)
    || compareText(left.publishedAt, right.publishedAt)
    || compareText(left.isbn13, right.isbn13)
    || compareText(left.id, right.id);
}
function compareText(left, right) { return String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0; }
function resolveRedirectRows(id, rows, options) {
  const visited = new Set();
  for (let hops = 0; hops < options.maxHops; hops += 1) {
    const row = rows[hops];
    if (!row || Number(row.depth) !== hops) throw new Error("Catalog redirect graph traversal incomplete");
    const currentId = row.current_id;
    if (visited.has(currentId)) throw new Error("Catalog redirect cycle detected");
    visited.add(currentId);
    if (!row.redirect_old_id || (options.entityType && row.redirect_entity_type !== options.entityType)) {
      return { id: currentId, redirected: currentId !== id, hops };
    }
  }
  throw new Error("Catalog redirect hop limit exceeded");
}
