CREATE TABLE IF NOT EXISTS catalog_series (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author_key TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  edition_name TEXT NOT NULL DEFAULT '일반판',
  status TEXT NOT NULL DEFAULT 'candidate',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_items (
  isbn TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  series_title TEXT NOT NULL,
  raw_title TEXT NOT NULL,
  volume_number INTEGER NOT NULL DEFAULT 0,
  subtitle TEXT NOT NULL DEFAULT '',
  publisher TEXT NOT NULL DEFAULT '',
  imprint TEXT NOT NULL DEFAULT '',
  edition_name TEXT NOT NULL DEFAULT '일반판',
  category TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL DEFAULT '',
  confidence TEXT NOT NULL DEFAULT 'unknown',
  evidence TEXT NOT NULL DEFAULT '',
  standalone INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (series_id) REFERENCES catalog_series(id)
);

CREATE INDEX IF NOT EXISTS idx_catalog_items_series ON catalog_items(series_id);
CREATE INDEX IF NOT EXISTS idx_catalog_series_title ON catalog_series(title);
