/**
 * MySQL 5.7 schema for the lottery application.
 *
 * Mirrors the previous SQLite schema (schema.ts, deleted in this commit) one-for-one
 * in semantics: same 7 tables, same column names, same nullability, same defaults,
 * same foreign keys with ON DELETE CASCADE. Only the DDL dialect differs.
 *
 * Notes on choices:
 *
 * 1. Datetime fields stay VARCHAR(32) instead of native DATETIME. Application code
 *    treats them as ISO 8601 strings (e.g. ORDER BY draw_date DESC, MAX(draw_date))
 *    and the comparison semantics are identical to chronological for ISO 8601. This
 *    avoids touching every read site in Tasks 5/7/9 just to switch the column type.
 *    When a future task revisits datetime handling it can ALTER these in place.
 *
 *    Exception — the three DEFAULT-bearing timestamp columns (users.created_at,
 *    jobs.started_at, settings.updated_at) become DATETIME because MySQL 5.7 only
 *    permits `DEFAULT CURRENT_TIMESTAMP` on DATETIME/TIMESTAMP, not on VARCHAR.
 *    Switching them to DATETIME keeps the DEFAULT load-bearing (app code does
 *    INSERT INTO users (email, password_hash) VALUES (...) without supplying
 *    created_at) without requiring application edits. Read paths still parse
 *    with `new Date(row.created_at)`; only the on-wire string format differs
 *    (DATETIME: "YYYY-MM-DD HH:MM:SS", VARCHAR: ISO 8601). A later task can
 *    normalize the format if display code needs to match exactly.
 *
 * 2. AUTOINCREMENT columns become BIGINT (not INT) for future-proofing — see
 *    `admin_auth_deploy_done` memory note about MySQL 5.7 row-count growth. SQLite
 *    INTEGER PRIMARY KEY AUTOINCREMENT is 64-bit under the hood anyway.
 *
 * 3. batch_id lives in the initial CREATE TABLE (for fresh MySQL deployments) AND
 *    applyMigrations() handles adding it to an existing MySQL draws table that
 *    predates this column. Both paths must work — Task 12 migrates an SQLite DB
 *    into MySQL, and any pre-existing MySQL instance might miss the column.
 *
 * 4. CHECK constraints are NOT added: MySQL 5.7 parses them but does not enforce.
 *    Application code is the source of truth for these invariants.
 *
 * 5. Every CREATE TABLE ends with ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
 *    COLLATE=utf8mb4_unicode_ci. InnoDB is required for the FK + ON DELETE CASCADE
 *    on prize_tiers / winner_regions; utf8mb4 covers full Chinese text including
 *    extensions (Emoji / some CJK extensions) without mojibake.
 *
 * 6. Two defaults from the SQLite schema are intentionally dropped:
 *    - draws.numbers_special DEFAULT '[]'   (MySQL 5.7 disallows DEFAULT on TEXT)
 *    - jobs.options         DEFAULT '{}'   (same reason)
 *    Application code already supplies these values on every INSERT (see
 *    src/lib/db/upsert.ts and the jobs.insert helpers), so the NOT NULL
 *    constraint is sufficient. A reviewer familiar with the SQLite original
 *    might ask "where did the DEFAULT go?" — this is the answer.
 *
 * 7. CREATE INDEX statements are NOT inlined in SCHEMA because MySQL 5.7 does
 *    not support `CREATE INDEX IF NOT EXISTS` (that syntax arrived in 8.0).
 *    Instead, all five indexes are declared in INDEXES and created idempotently
 *    by applyIndexes(), which queries INFORMATION_SCHEMA.STATISTICS first.
 *    applyMigrations() also relies on INFORMATION_SCHEMA because MySQL 5.7 has
 *    no `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` either.
 *
 * 8. Two column names are MySQL 5.7 reserved words and require backtick
 *    quoting in the DDL: `key` (settings) and `tier_order` (prize_tiers).
 *    Both are escaped as \`key\` / \`tier_order\` in the SCHEMA template
 *    literal below. Application SQL that touches these columns will need the
 *    same backticks once Tasks 4-9 migrate the query layer — the identifiers
 *    are unchanged on the JS side, only the SQL surface needs the wrapping.
 */

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS games (
  code             VARCHAR(16)  NOT NULL PRIMARY KEY,
  name             VARCHAR(64)  NOT NULL,
  source           VARCHAR(64)  NOT NULL,
  first_issue_date VARCHAR(32),
  -- 以下 10 列是「彩种玩法元数据」的数据库镜像，来源是 src/lib/lottery/catalog.ts。
  -- 老库由 applyMigrations() 幂等补列，值由 seed 写入。
  category         VARCHAR(16)  NOT NULL DEFAULT '',
  main_count       INT          NOT NULL DEFAULT 0,
  main_min         INT          NOT NULL DEFAULT 1,
  main_max         INT          NOT NULL DEFAULT 0,
  has_special      TINYINT(1)   NOT NULL DEFAULT 0,
  special_min      INT          NULL,
  special_max      INT          NULL,
  special_count    INT          NULL,
  special_label    VARCHAR(32)  NULL,
  rule_ranges      TEXT         NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS draws (
  game_code       VARCHAR(16)  NOT NULL,
  issue           VARCHAR(32)  NOT NULL,
  draw_date       VARCHAR(32)  NOT NULL,
  numbers_main    TEXT         NOT NULL,
  numbers_special TEXT         NOT NULL,
  sales_amount    BIGINT,
  pool_amount     BIGINT,
  source_ref      TEXT,
  fetched_at      VARCHAR(32)  NOT NULL,
  batch_id        VARCHAR(64),
  PRIMARY KEY (game_code, issue),
  CONSTRAINT fk_draws_game
    FOREIGN KEY (game_code) REFERENCES games(code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS prize_tiers (
  game_code     VARCHAR(16)  NOT NULL,
  issue         VARCHAR(32)  NOT NULL,
  tier_key      VARCHAR(32)  NOT NULL,
  tier_label    VARCHAR(128) NOT NULL,
  \`tier_order\` INT         NOT NULL,
  winner_count  INT          NOT NULL,
  prize_per_bet BIGINT,
  total_prize   BIGINT,
  PRIMARY KEY (game_code, issue, tier_key),
  CONSTRAINT fk_prize_tiers_draw
    FOREIGN KEY (game_code, issue) REFERENCES draws(game_code, issue)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS winner_regions (
  game_code VARCHAR(16) NOT NULL,
  issue     VARCHAR(32) NOT NULL,
  region    VARCHAR(64) NOT NULL,
  bet_count INT         NOT NULL,
  PRIMARY KEY (game_code, issue, region),
  CONSTRAINT fk_winner_regions_draw
    FOREIGN KEY (game_code, issue) REFERENCES draws(game_code, issue)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id              BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email           VARCHAR(255) NOT NULL UNIQUE,
  password_hash   VARCHAR(255) NOT NULL,
  role            VARCHAR(16)  NOT NULL DEFAULT 'member',
  session_epoch   INT          NOT NULL DEFAULT 0,
  created_at      DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_login_at   DATETIME     NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS jobs (
  id                BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  job_uuid          VARCHAR(64)  NOT NULL UNIQUE,
  game_code         VARCHAR(32)  NOT NULL,
  scope             VARCHAR(32)  NOT NULL,
  batch_id          VARCHAR(64)  NOT NULL,
  status            VARCHAR(32)  NOT NULL,
  trigger_user_id   BIGINT,
  started_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at       DATETIME     NULL,
  pid               INT,
  log_path          TEXT         NOT NULL,
  exit_code         INT,
  error             TEXT,
  options           TEXT         NOT NULL,
  CONSTRAINT fk_jobs_user
    FOREIGN KEY (trigger_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS model_train_jobs (
  id                BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  job_uuid          VARCHAR(64)  NOT NULL UNIQUE,
  game_code         VARCHAR(32)  NOT NULL,
  scope             VARCHAR(32)  NOT NULL,
  status            VARCHAR(32)  NOT NULL,
  trigger_user_id   BIGINT,
  started_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at       DATETIME     NULL,
  pid               INT,
  log_path          TEXT         NOT NULL,
  exit_code         INT,
  error             TEXT,
  options           TEXT         NOT NULL,
  final_loss        DOUBLE       NULL,
  artifact_version  VARCHAR(64)  NULL,
  data_snapshot     VARCHAR(64)  NULL,
  train_draws       INT          NULL,
  plan_code         VARCHAR(32)  NULL,
  CONSTRAINT fk_train_jobs_user
    FOREIGN KEY (trigger_user_id) REFERENCES users(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS model_forward_evaluations (
  game_code         VARCHAR(32)  NOT NULL,
  artifact_version  VARCHAR(96)  NOT NULL,
  training_snapshot VARCHAR(64)  NOT NULL,
  evaluation        MEDIUMTEXT   NOT NULL,
  created_at        DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (game_code, artifact_version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS settings (
  \`key\`       VARCHAR(64) NOT NULL PRIMARY KEY,
  value        TEXT        NOT NULL,
  updated_at   DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS login_attempts (
  id         BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email      VARCHAR(255) NOT NULL,
  ip         VARCHAR(64)  NOT NULL,
  ok         TINYINT(1)   NOT NULL,
  reason     VARCHAR(64)  NULL,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  actor_id    BIGINT       NULL,
  actor_email VARCHAR(255) NOT NULL,
  action      VARCHAR(64)  NOT NULL,
  target_type VARCHAR(32)  NOT NULL,
  target_id   VARCHAR(128) NULL,
  detail      TEXT         NULL,
  ip          VARCHAR(64)  NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS collect_plans (
  id            BIGINT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code          VARCHAR(32) NOT NULL,
  name          VARCHAR(64) NOT NULL,
  enabled       TINYINT(1)  NOT NULL DEFAULT 1,
  fire_at       VARCHAR(5)  NOT NULL,
  mode          VARCHAR(16) NOT NULL DEFAULT 'recent',
  recent_draws  INT         NOT NULL DEFAULT 3,
  games         TEXT        NOT NULL,
  last_run_date VARCHAR(10) NULL,
  created_at    DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_collect_plans_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS train_plans (
  id            BIGINT      NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code          VARCHAR(32) NOT NULL,
  name          VARCHAR(64) NOT NULL,
  enabled       TINYINT(1)  NOT NULL DEFAULT 1,
  epochs        INT         NOT NULL DEFAULT 30,
  batch_size    INT         NOT NULL DEFAULT 32,
  scope         VARCHAR(16) NOT NULL DEFAULT 'single',
  games         TEXT        NOT NULL,
  fire_at       VARCHAR(5)  NOT NULL DEFAULT '',
  fire_days     TEXT        NULL,
  last_run_date VARCHAR(10) NULL,
  created_at    DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_train_plans_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 顺序训练队列：后台「按顺序训练全部模型」按钮把任务一次性入队，
-- 调度器每分钟推进一次（上一个训完自动起下一个）。
--
--   · 落库而不是放在页面里：一次全量重训是 12 个任务（8 主号区 + 4 特别号区），
--     每个几十分钟到几小时 —— 关掉页面、重启服务都不能中断。
--   · 时间列用 VARCHAR(32)（应用写本地墙上时间，与 draws / jobs 的约定一致），
--     不用 DATETIME：省掉 mysql2 把 DATETIME 返回成 Date 对象的坑。
--   · 不加 trigger_user_id 外键：队列是瞬态的，不该挡住管理员删账号。
--   · 状态机：queued → running → done / failed / cancelled。
CREATE TABLE IF NOT EXISTS train_queue (
  id              BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  run_id          VARCHAR(64)  NOT NULL,
  game_code       VARCHAR(32)  NOT NULL,
  zone            VARCHAR(16)  NOT NULL DEFAULT 'main',
  epochs          INT          NULL,
  batch_size      INT          NULL,
  plan_code       VARCHAR(32)  NULL,
  trigger_user_id BIGINT       NULL,
  status          VARCHAR(16)  NOT NULL DEFAULT 'queued',
  job_uuid        VARCHAR(64)  NULL,
  error           TEXT         NULL,
  created_at      VARCHAR(32)  NOT NULL,
  updated_at      VARCHAR(32)  NOT NULL,
  KEY idx_train_queue_run (run_id, id),
  KEY idx_train_queue_status (status, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS model_predictions (
  id             BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  game_code      VARCHAR(32)  NOT NULL,
  version        VARCHAR(64)  NOT NULL,
  is_current     TINYINT(1)   NOT NULL DEFAULT 0,
  predicted_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  issue          VARCHAR(32)  NULL,
  draw_date      VARCHAR(32)  NULL,
  top_combos     TEXT         NOT NULL,
  special_picks  TEXT         NULL,
  hits           INT          NULL,
  special_hit    TINYINT(1)   NULL,
  scored_at      DATETIME     NULL,
  -- 该版本预测时给出的逐号概率分布（JSON 数组，位置 i 对应号码 main_min + i）。
  -- 用来算 Brier 校准分：命中个数是 0/1 离散统计，样本少时噪声极大；
  -- 概率分布是连续量，几十期就能看出模型差异。
  probabilities  MEDIUMTEXT   NULL,
  -- Brier 分数（越小越准）：Σ(p_i - y_i)² / N，开奖后回填。
  brier          DOUBLE       NULL,
  KEY idx_model_pred_game (game_code, predicted_at DESC),
  KEY idx_model_pred_pending (game_code, scored_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS predict_runs (
  id          BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id     BIGINT       NOT NULL,
  game_code   VARCHAR(16)  NOT NULL,
  weight_mode VARCHAR(16)  NOT NULL,
  config      TEXT         NOT NULL,
  summary     TEXT         NOT NULL,
  result      MEDIUMTEXT   NOT NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_predict_runs_user
    FOREIGN KEY (user_id) REFERENCES users(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- MCP 访问令牌：按人发放，不是机器级环境变量。
--
--   · scope='query'  —— 普通用户自助生成：只能查数据（查开奖、频次、预测）
--   · scope='manage' —— 只有 admin 角色能生成：额外含触发采集、查任务、发企微
--
-- 明文只在创建时返回一次，库里只存 sha256 摘要（token_hash）与便于辨认的
-- 前缀（token_prefix）。到期时间默认 90 天，可随时吊销（status='revoked'）。
-- user_id 外键级联：账号被删，它的令牌一起消失。
CREATE TABLE IF NOT EXISTS mcp_tokens (
  id           BIGINT       NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id      BIGINT       NOT NULL,
  label        VARCHAR(64)  NOT NULL,
  scope        VARCHAR(16)  NOT NULL DEFAULT 'query',
  token_hash   CHAR(64)     NOT NULL,
  token_prefix VARCHAR(16)  NOT NULL,
  status       VARCHAR(16)  NOT NULL DEFAULT 'active',
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at   DATETIME     NOT NULL,
  last_used_at DATETIME     NULL,
  revoked_at   DATETIME     NULL,
  UNIQUE KEY uk_mcp_tokens_hash (token_hash),
  CONSTRAINT fk_mcp_tokens_user
    FOREIGN KEY (user_id) REFERENCES users(id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 结构版本账本：记录「这个库已经应用到哪个结构版本」。
--
-- 为什么要有：ensureSchema 的自动更新是「缺什么补什么」的自愈机制，
-- 它保证功能正确，却回答不了运营的问题「我这套数据库是哪个版本？比程序旧还是新？」
-- 后台「系统状态」页读这张表来显示版本对比。
--
-- 版本号在 src/lib/db/schema-version.ts 的 APP_SCHEMA_VERSION（改了结构就抬号）。
-- 记完一次就不再变（INSERT IGNORE），applied_at 保留首次应用时间。
CREATE TABLE IF NOT EXISTS schema_migrations (
  version     VARCHAR(32)  NOT NULL PRIMARY KEY,
  applied_at  DATETIME     NOT NULL,
  note        VARCHAR(255) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
`;

/**
 * Indexes the application relies on. Each entry is created idempotently by
 * applyIndexes() — see note 7 in the header. Order matches the SQLite original:
 *   idx_draws_date    : core analytical query path
 *   idx_draws_batch   : batch rollback (depends on draws.batch_id; safe to run
 *                       after applyMigrations because that runs first)
 *   idx_users_email   : login lookup
 *   idx_jobs_status   : scheduler poll
 *   idx_jobs_started  : recent-jobs listing (DESC matches the SQLite original)
 */
export interface IndexSpec {
  name: string;
  table: string;
  /** SQL fragment after the column list — empty string for plain index, '(N)' for length, ' DESC' for sort, etc. */
  columnSql: string;
}

export const INDEXES: IndexSpec[] = [
  { name: 'idx_draws_date',   table: 'draws', columnSql: '(game_code, draw_date)' },
  { name: 'idx_draws_batch',  table: 'draws', columnSql: '(game_code, batch_id)' },
  { name: 'idx_users_email',  table: 'users', columnSql: '(email)' },
  { name: 'idx_jobs_status',  table: 'jobs',  columnSql: '(status)' },
  { name: 'idx_jobs_started', table: 'jobs',  columnSql: '(started_at DESC)' },
  { name: 'idx_jobs_game',    table: 'jobs',  columnSql: '(game_code, started_at DESC)' },
  { name: 'idx_train_status', table: 'model_train_jobs', columnSql: '(status)' },
  { name: 'idx_train_game',   table: 'model_train_jobs', columnSql: '(game_code, started_at DESC)' },
  { name: 'idx_login_created', table: 'login_attempts', columnSql: '(created_at DESC)' },
  { name: 'idx_login_email',  table: 'login_attempts', columnSql: '(email, created_at DESC)' },
  { name: 'idx_audit_created', table: 'audit_log', columnSql: '(created_at DESC)' },
  { name: 'idx_audit_actor',  table: 'audit_log', columnSql: '(actor_id, created_at DESC)' },
  { name: 'idx_audit_action', table: 'audit_log', columnSql: '(action, created_at DESC)' },
  { name: 'idx_predict_user', table: 'predict_runs', columnSql: '(user_id, created_at DESC)' },
  { name: 'idx_predict_game', table: 'predict_runs', columnSql: '(user_id, game_code, created_at DESC)' },
  { name: 'idx_plan_enabled', table: 'collect_plans', columnSql: '(enabled, fire_at)' },
  { name: 'idx_train_plan_enabled', table: 'train_plans', columnSql: '(enabled, epochs)' },
  { name: 'idx_mcp_token_user', table: 'mcp_tokens', columnSql: '(user_id, created_at DESC)' },
];

/**
 * Minimal surface needed by `applyMigrations` / `applyIndexes`: mysql2's Pool,
 * Connection, and PoolConnection all satisfy
 * `query(sql, params?) => Promise<[rows, fields]>` (mysql2/promise convention).
 * Using a structural type avoids pulling the heavy mysql2 types here and keeps
 * this file testable in isolation.
 */
export interface MySQLQueryable {
  query(sql: string, params?: unknown[] | unknown): Promise<unknown>;
}

/**
 * MySQL 5.7 has no `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`. Mirror the
 * SQLite-era pattern (client.ts applyMigrations): query
 * INFORMATION_SCHEMA.COLUMNS and add the column if absent. Currently handles
 * one migration — draws.batch_id — for legacy MySQL deployments predating
 * the column. Fresh deployments already have it via the CREATE TABLE above.
 *
 * MySQL 5.7 also does NOT enforce CHECK constraints (parsed but ignored), so
 * runtime introspection is the only reliable idempotency mechanism. Safe to
 * call repeatedly.
 */
export async function applyMigrations(db: MySQLQueryable): Promise<void> {
  const [rows] = (await db.query(
    `SELECT COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'draws'
        AND COLUMN_NAME  = 'batch_id'`,
  )) as [Array<{ COLUMN_NAME: string }>, unknown];

  if (rows.length === 0) {
    await db.query(`ALTER TABLE draws ADD COLUMN batch_id VARCHAR(64) DEFAULT NULL`);
  }

  // users.role：三阶段权限（首个注册用户为 admin，后续为 member）。
  // 旧库没有该列时补上，默认 member；首个用户由 registerUser 显式提升为 admin。
  const [roleRows] = (await db.query(
    `SELECT COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'users'
        AND COLUMN_NAME  = 'role'`,
  )) as [Array<{ COLUMN_NAME: string }>, unknown];
  if (roleRows.length === 0) {
    await db.query(`ALTER TABLE users ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT 'member'`);
  }

  // users.session_epoch：强制下线。管理员 +1 后，旧 cookie 携带的 epoch 不匹配即失效。
  const [epochRows] = (await db.query(
    `SELECT COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME   = 'users'
        AND COLUMN_NAME  = 'session_epoch'`,
  )) as [Array<{ COLUMN_NAME: string }>, unknown];
  if (epochRows.length === 0) {
    await db.query(`ALTER TABLE users ADD COLUMN session_epoch INT NOT NULL DEFAULT 0`);
  }

  // games 的玩法元数据列：彩种目录（src/lib/lottery/catalog.ts）的数据库镜像。
  // 旧库没有这些列时补上（默认值无业务含义），随后由 seed 写入真实值。
  await ensureColumns(db, 'games', [
    { name: 'category', ddl: "VARCHAR(16) NOT NULL DEFAULT ''" },
    { name: 'main_count', ddl: 'INT NOT NULL DEFAULT 0' },
    { name: 'main_min', ddl: 'INT NOT NULL DEFAULT 1' },
    { name: 'main_max', ddl: 'INT NOT NULL DEFAULT 0' },
    { name: 'has_special', ddl: 'TINYINT(1) NOT NULL DEFAULT 0' },
    { name: 'special_min', ddl: 'INT NULL' },
    { name: 'special_max', ddl: 'INT NULL' },
    { name: 'special_count', ddl: 'INT NULL' },
    { name: 'special_label', ddl: 'VARCHAR(32) NULL' },
    { name: 'rule_ranges', ddl: 'TEXT NULL' },
  ]);

  // train_plans 的周计划列（训练按周排，不按天）。
  await ensureColumns(db, 'train_plans', [
    { name: 'fire_at', ddl: "VARCHAR(5) NOT NULL DEFAULT ''" },
    { name: 'fire_days', ddl: 'TEXT NULL' },
  ]);

  // model_train_jobs 的训练指标与版本指针（历史模型要能对比）。
  await ensureColumns(db, 'model_train_jobs', [
    { name: 'final_loss', ddl: 'DOUBLE NULL' },
    { name: 'artifact_version', ddl: 'VARCHAR(64) NULL' },
    { name: 'data_snapshot', ddl: 'VARCHAR(64) NULL' },
    // 载入训练的期数：知道「用了几期数据」才能判断模型的分量
    // （dlt 剔掉旧历史分片后是 1945 期，与全量 2959 期不是一回事）。
    { name: 'train_draws', ddl: 'INT NULL' },
    // 触发它的训练计划代码：串行训练靠它判断「这个计划的哪些彩种今天已经训过」。
    // 单独一列而不是从 options JSON 里刨 —— 查询要能走索引，也不怕老行 JSON 脏。
    { name: 'plan_code', ddl: 'VARCHAR(32) NULL' },
  ]);

  // model_predictions 的概率分布与校准分（模型版本按校准度择优）。
  // 老库里的历史记录没有 probabilities —— 它们的 Brier 为 NULL，排行榜会排在有校准分的版本后面。
  // target_issue：预测时就记下「这一期是哪期」，待开奖的预测也能按期归组。
  await ensureColumns(db, 'model_predictions', [
    { name: 'probabilities', ddl: 'MEDIUMTEXT NULL' },
    { name: 'brier', ddl: 'DOUBLE NULL' },
    { name: 'target_issue', ddl: 'VARCHAR(32) NULL' },
  ]);

  // predict_runs 的目标期号：这条预测针对的是哪一期、预计哪天开奖。
  // 老记录没有这两列 → 列表里显示「—」，不影响别的功能。
  await ensureColumns(db, 'predict_runs', [
    { name: 'target_issue', ddl: 'VARCHAR(32) NULL' },
    { name: 'target_draw_date', ddl: 'VARCHAR(32) NULL' },
  ]);
}

/**
 * 幂等地补齐缺失的列。
 *
 * MySQL 5.7 不支持 `ADD COLUMN IF NOT EXISTS`，所以先查 INFORMATION_SCHEMA，
 * 缺哪列补哪列。列的定义必须是「加列后仍能塞进已有行」的默认值形式。
 */
export async function ensureColumns(
  db: MySQLQueryable,
  table: string,
  columns: Array<{ name: string; ddl: string }>,
): Promise<void> {
  for (const column of columns) {
    const [rows] = (await db.query(
      `SELECT COLUMN_NAME
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME   = ?
          AND COLUMN_NAME  = ?`,
      [table, column.name],
    )) as [Array<{ COLUMN_NAME: string }>, unknown];
    if (rows.length === 0) {
      await db.query(`ALTER TABLE \`${table}\` ADD COLUMN \`${column.name}\` ${column.ddl}`);
    }
  }
}

/**
 * Create every index in INDEXES that does not already exist. MySQL 5.7 has no
 * `CREATE INDEX IF NOT EXISTS` (8.0+ feature), so we look it up in
 * INFORMATION_SCHEMA.STATISTICS first. Names are scoped by
 * (TABLE_SCHEMA, TABLE_NAME, INDEX_NAME) — three columns suffice for the
 * duplicate check because the application defines one index per name.
 */
export async function applyIndexes(db: MySQLQueryable): Promise<void> {
  for (const idx of INDEXES) {
    const [rows] = (await db.query(
      `SELECT INDEX_NAME
         FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME   = ?
          AND INDEX_NAME   = ?
        LIMIT 1`,
      [idx.table, idx.name],
    )) as [Array<{ INDEX_NAME: string }>, unknown];

    if (rows.length === 0) {
      await db.query(`CREATE INDEX ${idx.name} ON ${idx.table}${idx.columnSql}`);
    }
  }
}
