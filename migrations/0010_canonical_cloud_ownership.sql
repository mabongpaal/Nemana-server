CREATE TABLE IF NOT EXISTS user_owned_volumes (
  user_id INTEGER NOT NULL,
  volume_id TEXT NOT NULL,
  owned_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, volume_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_ownership_mutations (
  user_id INTEGER NOT NULL,
  mutation_id TEXT NOT NULL,
  volume_id TEXT NOT NULL,
  owned INTEGER NOT NULL CHECK (owned IN (0, 1)),
  applied_at TEXT NOT NULL,
  PRIMARY KEY (user_id, mutation_id),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS user_ownership_state (
  user_id INTEGER PRIMARY KEY,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  initialized_at TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
