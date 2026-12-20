-- One row per catalog item you have interacted with.
CREATE TABLE IF NOT EXISTS entries (
  item_id    TEXT PRIMARY KEY,
  done       INTEGER NOT NULL DEFAULT 0,      -- 1 = visited / ridden / eaten / stayed
  rating     INTEGER,                         -- 1..5 stars
  again      TEXT,                            -- 'y' = must do again, 'n' = wouldn't do again
  visited_on TEXT,                            -- YYYY-MM-DD (first or most recent visit)
  notes      TEXT,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Items you added yourself on top of the built-in catalog.
CREATE TABLE IF NOT EXISTS custom_items (
  id         TEXT PRIMARY KEY,
  area_id    TEXT NOT NULL,                   -- catalog area id the item lives in
  t          TEXT NOT NULL,                   -- R D S H C X
  name       TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
);

-- Built-in catalog items you chose to hide.
CREATE TABLE IF NOT EXISTS hidden (
  item_id TEXT PRIMARY KEY
);
