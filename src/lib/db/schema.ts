/**
 * Schema 以 TS 常量而非 .sql 文件保存：采集脚本走 tsx、Web 层走 Next.js 打包，
 * 两条路径对相对文件路径的解析规则不同，内联字符串可以完全绕开这个问题。
 */
export const SCHEMA = `
CREATE TABLE IF NOT EXISTS games (
  code             TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  source           TEXT NOT NULL,
  first_issue_date TEXT
);

CREATE TABLE IF NOT EXISTS draws (
  game_code       TEXT NOT NULL REFERENCES games(code),
  issue           TEXT NOT NULL,
  draw_date       TEXT NOT NULL,
  numbers_main    TEXT NOT NULL,
  numbers_special TEXT NOT NULL DEFAULT '[]',
  sales_amount    INTEGER,
  pool_amount     INTEGER,
  source_ref      TEXT,
  fetched_at      TEXT NOT NULL,
  PRIMARY KEY (game_code, issue)
);

CREATE INDEX IF NOT EXISTS idx_draws_date ON draws(game_code, draw_date);

CREATE TABLE IF NOT EXISTS prize_tiers (
  game_code     TEXT NOT NULL,
  issue         TEXT NOT NULL,
  tier_key      TEXT NOT NULL,
  tier_label    TEXT NOT NULL,
  tier_order    INTEGER NOT NULL,
  winner_count  INTEGER NOT NULL,
  prize_per_bet INTEGER,
  total_prize   INTEGER,
  PRIMARY KEY (game_code, issue, tier_key),
  FOREIGN KEY (game_code, issue) REFERENCES draws(game_code, issue) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS winner_regions (
  game_code TEXT NOT NULL,
  issue     TEXT NOT NULL,
  region    TEXT NOT NULL,
  bet_count INTEGER NOT NULL,
  PRIMARY KEY (game_code, issue, region),
  FOREIGN KEY (game_code, issue) REFERENCES draws(game_code, issue) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS users (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  email           TEXT UNIQUE NOT NULL,
  password_hash   TEXT NOT NULL,
  created_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
`;
