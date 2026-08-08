CREATE TABLE IF NOT EXISTS franchise_works (
  id TEXT PRIMARY KEY,
  franchise_key TEXT NOT NULL,
  franchise_title TEXT NOT NULL,
  work_key TEXT NOT NULL,
  work_title TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]',
  work_type TEXT NOT NULL,
  source_url TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'candidate',
  observed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_franchise_works_franchise
ON franchise_works(franchise_key, status);

CREATE INDEX IF NOT EXISTS idx_franchise_works_title
ON franchise_works(work_title, status);

ALTER TABLE catalog_items ADD COLUMN raw_publisher TEXT NOT NULL DEFAULT '';
ALTER TABLE catalog_items ADD COLUMN work_classification TEXT NOT NULL DEFAULT 'unlisted-review';
ALTER TABLE catalog_items ADD COLUMN franchise_title TEXT NOT NULL DEFAULT '';
ALTER TABLE catalog_items ADD COLUMN franchise_work_type TEXT NOT NULL DEFAULT '';
