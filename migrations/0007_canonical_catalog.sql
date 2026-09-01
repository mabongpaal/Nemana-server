CREATE TABLE IF NOT EXISTS canonical_series (
  id TEXT PRIMARY KEY,
  identity_key TEXT,
  title TEXT NOT NULL,
  normalized_title TEXT NOT NULL,
  author_display TEXT NOT NULL DEFAULT '',
  author_key TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canonical_series_identity_key
ON canonical_series(identity_key);

CREATE INDEX IF NOT EXISTS idx_canonical_series_normalized_title
ON canonical_series(normalized_title);

CREATE INDEX IF NOT EXISTS idx_canonical_series_author_key
ON canonical_series(author_key);

CREATE TABLE IF NOT EXISTS canonical_series_aliases (
  series_id TEXT NOT NULL,
  alias TEXT NOT NULL,
  normalized_alias TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  confidence REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (series_id, normalized_alias),
  FOREIGN KEY (series_id) REFERENCES canonical_series(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_canonical_series_aliases_normalized
ON canonical_series_aliases(normalized_alias);

CREATE TABLE IF NOT EXISTS canonical_volumes (
  id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  volume_kind TEXT NOT NULL,
  volume_number INTEGER NULL CHECK (volume_number IS NULL OR volume_number >= 0),
  volume_label TEXT NOT NULL,
  sort_order REAL NOT NULL,
  primary_item_id TEXT NULL,
  verification_status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (series_id) REFERENCES canonical_series(id) ON DELETE RESTRICT,
  FOREIGN KEY (primary_item_id) REFERENCES canonical_items(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_canonical_volumes_series_sort
ON canonical_volumes(series_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_canonical_volumes_primary_item
ON canonical_volumes(primary_item_id);

CREATE TABLE IF NOT EXISTS canonical_items (
  id TEXT PRIMARY KEY,
  volume_id TEXT NOT NULL,
  isbn13 TEXT NOT NULL UNIQUE
    CHECK (
      length(isbn13) = 13
      AND (substr(isbn13, 1, 3) = '978' OR substr(isbn13, 1, 3) = '979')
      AND isbn13 NOT GLOB '*[^0-9]*'
    ),
  raw_title TEXT NOT NULL,
  publisher TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL DEFAULT '',
  cover_url TEXT NOT NULL DEFAULT '',
  edition_class TEXT NOT NULL,
  verification_status TEXT NOT NULL,
  verified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (volume_id) REFERENCES canonical_volumes(id) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_canonical_items_volume
ON canonical_items(volume_id);

CREATE TRIGGER IF NOT EXISTS trg_canonical_volumes_primary_item_insert
BEFORE INSERT ON canonical_volumes
WHEN NEW.primary_item_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM canonical_items
    WHERE id = NEW.primary_item_id AND volume_id = NEW.id
  )
BEGIN
  SELECT RAISE(ABORT, 'primary item must belong to the same canonical volume');
END;

CREATE TRIGGER IF NOT EXISTS trg_canonical_volumes_primary_item_update
BEFORE UPDATE OF primary_item_id ON canonical_volumes
WHEN NEW.primary_item_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM canonical_items
    WHERE id = NEW.primary_item_id AND volume_id = NEW.id
  )
BEGIN
  SELECT RAISE(ABORT, 'primary item must belong to the same canonical volume');
END;

CREATE TRIGGER IF NOT EXISTS trg_canonical_items_preserve_primary_ownership
BEFORE UPDATE OF volume_id ON canonical_items
WHEN EXISTS (
  SELECT 1 FROM canonical_volumes
  WHERE id = OLD.volume_id AND primary_item_id = OLD.id AND id <> NEW.volume_id
)
BEGIN
  SELECT RAISE(ABORT, 'primary item cannot move to another canonical volume');
END;

CREATE TABLE IF NOT EXISTS catalog_redirects (
  old_id TEXT PRIMARY KEY,
  new_id TEXT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('SERIES', 'VOLUME')),
  reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_redirects_new_id
ON catalog_redirects(new_id, entity_type);

CREATE TABLE IF NOT EXISTS catalog_verification_events (
  id TEXT PRIMARY KEY,
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  evidence_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_verification_events_entity
ON catalog_verification_events(entity_type, entity_id, created_at);
