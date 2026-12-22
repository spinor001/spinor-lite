CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL, updated INTEGER NOT NULL);

-- The original state table remains exclusive to the local administrator.
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT UNIQUE NOT NULL,
  credential_hash TEXT NOT NULL,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  digest TEXT PRIMARY KEY NOT NULL,
  owner TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_by_owner ON sessions(owner, expires DESC);
-- Legacy 4 KiB fallback only. New user notes live in per-account Durable Objects.
CREATE TABLE IF NOT EXISTS private_state (
  owner TEXT PRIMARY KEY NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  value TEXT NOT NULL CHECK(length(CAST(value AS BLOB)) <= 4096),
  updated INTEGER NOT NULL
);
