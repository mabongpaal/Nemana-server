CREATE TABLE IF NOT EXISTS series_sources (
  id TEXT PRIMARY KEY,
  series_title TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_url TEXT NOT NULL,
  latest_volume INTEGER NOT NULL DEFAULT 0,
  observed_volumes TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'candidate',
  observed_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_series_sources_title
ON series_sources(series_title, status);
