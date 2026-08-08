ALTER TABLE catalog_items ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'single-source';
ALTER TABLE catalog_items ADD COLUMN verified_sources TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_catalog_items_verification
ON catalog_items(verification_status);
