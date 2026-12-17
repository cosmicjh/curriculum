CREATE TABLE solver_settings (
  term_id TEXT PRIMARY KEY,
  content TEXT NOT NULL CHECK(json_valid(content)),
  revision INTEGER NOT NULL,
  saved_at TEXT NOT NULL
);
