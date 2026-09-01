ALTER TABLE canonical_series_aliases
ADD COLUMN alias_type TEXT NOT NULL DEFAULT 'IDENTITY_ALIAS'
CHECK (alias_type IN ('IDENTITY_ALIAS', 'SEARCH_ALIAS'));

CREATE INDEX IF NOT EXISTS idx_canonical_series_aliases_identity_lookup
ON canonical_series_aliases(normalized_alias, series_id)
WHERE alias_type = 'IDENTITY_ALIAS';
