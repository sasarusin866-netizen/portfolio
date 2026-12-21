CREATE TABLE bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  service_id TEXT NOT NULL,
  date TEXT NOT NULL,
  time TEXT NOT NULL,
  start_min INTEGER NOT NULL,
  duration_min INTEGER NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'confirmed', 'cancelled')),
  created_at TEXT NOT NULL
);

CREATE INDEX bookings_day_active ON bookings (date, status, start_min);
CREATE INDEX bookings_user ON bookings (user_id, status, date, time);

CREATE TABLE dialogs (
  user_id INTEGER PRIMARY KEY,
  step TEXT NOT NULL DEFAULT 'idle',
  service_id TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL DEFAULT '',
  time TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- Один мастер. UNIQUE(slot) не даёт двум одновременным /owner создать двух админов.
CREATE TABLE admins (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  user_id INTEGER NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE runtime_events (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_update_id INTEGER,
  last_update_at TEXT,
  last_ok INTEGER NOT NULL DEFAULT 0
);
