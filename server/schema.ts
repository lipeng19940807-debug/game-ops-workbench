export const schema = `
CREATE TABLE IF NOT EXISTS games (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE NOT NULL,
  status TEXT NOT NULL DEFAULT 'operating',
  current_version TEXT,
  description TEXT,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS platforms (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  region TEXT DEFAULT 'CN',
  currency TEXT DEFAULT 'CNY',
  enabled INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS platform_kpi_rules (
  id TEXT PRIMARY KEY,
  platform_id TEXT NOT NULL REFERENCES platforms(id),
  metric_key TEXT NOT NULL,
  metric_label TEXT NOT NULL,
  unit TEXT,
  operator TEXT NOT NULL DEFAULT '>=',
  target_value REAL NOT NULL,
  warning_value REAL,
  description TEXT
);

CREATE TABLE IF NOT EXISTS game_platforms (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL REFERENCES platforms(id),
  platform_app_id TEXT,
  live_version TEXT,
  review_status TEXT DEFAULT 'live',
  store_url TEXT,
  UNIQUE(game_id, platform_id)
);
CREATE INDEX IF NOT EXISTS platform_binding_external ON game_platforms(platform_id, platform_app_id);

CREATE TABLE IF NOT EXISTS bilibili_videos (
  bvid TEXT PRIMARY KEY,
  binding_id TEXT NOT NULL REFERENCES game_platforms(id) ON DELETE CASCADE,
  is_public INTEGER NOT NULL DEFAULT 1,
  first_published_at TEXT,
  visibility_checked_at TEXT
);
CREATE TABLE IF NOT EXISTS bilibili_video_samples (
  bvid TEXT NOT NULL REFERENCES bilibili_videos(bvid) ON DELETE CASCADE,
  hour_start TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  title TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  PRIMARY KEY(bvid,hour_start)
);
CREATE INDEX IF NOT EXISTS idx_bilibili_video_date ON bilibili_video_samples(stat_date,bvid);

CREATE TABLE IF NOT EXISTS daily_metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL REFERENCES platforms(id),
  stat_date DATE NOT NULL,
  is_final INTEGER DEFAULT 0,
  impressions INTEGER,
  dau INTEGER,
  estimated_dau INTEGER,
  d1_retention REAL,
  revenue REAL,
  currency TEXT,
  revenue_cny REAL,
  rating REAL,
  avg_playtime_sec INTEGER,
  extra_metrics_json TEXT,
  source TEXT DEFAULT 'ai_sync',
  synced_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(game_id, platform_id, stat_date)
);

CREATE TABLE IF NOT EXISTS hourly_metrics (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  platform_id TEXT NOT NULL REFERENCES platforms(id),
  hour_start TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  stat_date DATE NOT NULL,
  impressions INTEGER,
  dau INTEGER,
  estimated_dau INTEGER,
  d1_retention REAL,
  rating REAL,
  avg_playtime_sec INTEGER,
  extra_metrics_json TEXT,
  PRIMARY KEY(game_id, hour_start, platform_id)
);

-- Keep verified TapDB account counts independent of the legacy device and store metrics.
CREATE TABLE IF NOT EXISTS tapdb_account_daily (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  is_final INTEGER NOT NULL CHECK(is_final IN (0, 1)),
  dau INTEGER NOT NULL CHECK(typeof(dau) = 'integer' AND dau >= 0),
  estimated_dau INTEGER CHECK(estimated_dau IS NULL OR (typeof(estimated_dau) = 'integer' AND estimated_dau >= dau)),
  PRIMARY KEY(game_id, app_id, stat_date)
);

CREATE TABLE IF NOT EXISTS tapdb_account_hourly (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  hour_start TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  dau INTEGER NOT NULL CHECK(typeof(dau) = 'integer' AND dau >= 0),
  estimated_dau INTEGER CHECK(estimated_dau IS NULL OR (typeof(estimated_dau) = 'integer' AND estimated_dau >= dau)),
  PRIMARY KEY(game_id, app_id, hour_start)
);
CREATE INDEX IF NOT EXISTS tapdb_account_dates ON tapdb_account_daily(stat_date, game_id);

-- Each position snapshot stores the two sides in one immutable observation.
CREATE TABLE IF NOT EXISTS tap_position_samples (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  hour_start TEXT,
  is_final INTEGER NOT NULL CHECK(is_final IN (0, 1)),
  daily INTEGER NOT NULL CHECK(daily IN (0, 1)),
  android_json TEXT NOT NULL CHECK(json_valid(android_json)),
  ios_json TEXT NOT NULL CHECK(json_valid(ios_json)),
  PRIMARY KEY(game_id, app_id, stat_date, sampled_at)
);
CREATE INDEX IF NOT EXISTS tap_position_samples_by_date ON tap_position_samples(stat_date, game_id, sampled_at);

-- Official mini_conversion responses currently expose an app-level rate only.
CREATE TABLE IF NOT EXISTS tap_mini_conversion_samples (
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  app_id TEXT NOT NULL,
  stat_date TEXT NOT NULL,
  sampled_at TEXT NOT NULL,
  hour_start TEXT,
  is_final INTEGER NOT NULL CHECK(is_final IN (0, 1)),
  raw_rate REAL NOT NULL CHECK(raw_rate >= 0 AND raw_rate <= 100),
  PRIMARY KEY(game_id, app_id, stat_date, sampled_at)
);
CREATE INDEX IF NOT EXISTS tap_mini_conversion_samples_by_date ON tap_mini_conversion_samples(stat_date, game_id, sampled_at);

CREATE TABLE IF NOT EXISTS game_versions (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  version_code TEXT NOT NULL,
  title TEXT,
  status TEXT NOT NULL DEFAULT 'planned',
  changelog TEXT,
  planned_date DATE,
  released_date DATE,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(game_id, version_code)
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  game_id TEXT REFERENCES games(id) ON DELETE CASCADE,
  version_id TEXT REFERENCES game_versions(id) ON DELETE SET NULL,
  platform_id TEXT REFERENCES platforms(id),
  title TEXT NOT NULL,
  notes TEXT,
  priority TEXT DEFAULT 'medium',
  status TEXT DEFAULT 'todo',
  due_date DATE,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME
);

CREATE TABLE IF NOT EXISTS sync_logs (
  id TEXT PRIMARY KEY,
  trigger_type TEXT NOT NULL,
  game_id TEXT,
  mode TEXT,
  platform_results_json TEXT,
  platform_id TEXT,
  status TEXT NOT NULL,
  message TEXT,
  started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  finished_at DATETIME
);
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY NOT NULL,
  title TEXT NOT NULL,
  platform TEXT NOT NULL,
  week_start TEXT NOT NULL,
  target_count INTEGER NOT NULL CHECK (typeof(target_count) = 'integer' AND target_count BETWEEN 1 AND 9007199254740991),
  current_count INTEGER CHECK (current_count IS NULL OR (typeof(current_count) = 'integer' AND current_count BETWEEN 0 AND 9007199254740991)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS goals_week ON goals(week_start DESC);
CREATE INDEX IF NOT EXISTS tasks_game ON tasks(game_id);
CREATE INDEX IF NOT EXISTS tasks_version ON tasks(version_id);
CREATE INDEX IF NOT EXISTS metrics_date ON daily_metrics(stat_date);
`
