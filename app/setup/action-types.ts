export type SetupResult =
  | { ok: true }
  | {
      ok: false;
      error:
        | 'password_mismatch'
        | 'password_too_short'
        | 'invalid_email'
        | 'email_taken'
        | 'already_initialized'
        | 'too_many_attempts'
        // 向导没解锁（第 ① 页没输过初始化口令）→ 回到第 ① 页。
        | 'setup_locked'
        | 'unknown';
    };

export type NotifySetupResult =
  | { ok: true }
  | { ok: false; error: 'invalid_wecom' | 'invalid_smtp' | 'already_initialized' | 'setup_locked' | 'unknown' };

/** 第 ① 页：数据库连接。 */
export type DbSetupResult =
  | {
      ok: true;
      host: string;
      port: number;
      database: string;
      /**
       * 非致命警告：配置**没能写进配置文件**（目录只读等）。
       *
       * 这种情况**不是失败**：当前进程已经用上了新配置（进程内覆盖），
       * 只是重启后会丢。向导会继续往下走（生成密钥、建表），并在页面上
       * 提醒「重启后配置会丢」。
       */
      warning?: 'env_write_failed';
    }
  | {
      ok: false;
      error:
        | 'invalid_host'
        | 'invalid_port'
        | 'invalid_user'
        | 'invalid_database'
        | 'connect_failed'
        // 连上了但建表失败（第 ① 页）：数据库账号可能没有 CREATE 权限，
        // 或者库是只读的。跟第 ④ 页的 db_unavailable（连不上）分开报。
        | 'schema_failed'
        // 密码里的字符组合**无法无损写进 .env**（见 formatEnvValue）：
        // 同时含 $ / 换行 / 单引号，且含引号或反斜杠。
        | 'invalid_password_chars'
        // 系统已初始化完成 → 拒绝任何进一步的初始化调用（安全护栏）。
        | 'already_initialized'
        // 未输入初始化口令 / 口令不对（见 src/lib/setup/token.ts）。
        // 这两个错误只出现在第 ① 页 —— 它必须能在「一个账号都没有」时工作，
        // 所以只能靠「服务器上的口令」证明调用方是运维本人。
        | 'setup_token_required'
        | 'setup_token_invalid'
        // 标记存在、数据库连不上（死胡同）：要求运维显式设 LOTTERY_ALLOW_REINIT=1
        // 才允许重写 MYSQL_*。不能只看「连不上」——数据库抖动同样会连不上。
        | 'reinit_requires_flag'
        | 'unknown';
    };

/** 第 ③ 页：网站名称。 */
export type SiteSetupResult =
  | { ok: true; name: string; tagline: string }
  | { ok: false; error: 'invalid_name' | 'already_initialized' | 'setup_locked' | 'unknown' };

/** 第 ④ 页：初始化 + seeds 的结果摘要。 */
export type InitSetupResult =
  | {
      ok: true;
      games: number;
      settings: number;
      collectPlans: number;
      trainPlans: number;
      tables: number;
      /**
       * 「初始化完成」标记**有没有写进 .env**。
       *
       * false = 库里还没有管理员账号 → 不能写标记（否则未认证的人能抢先
       * 把向导锁死，见 actions.ts 里的说明）。这种情况界面要明确告诉用户
       * 「还差一个管理员账号」，而不是笼统地说「初始化完成」。
       */
      marked: boolean;
      /**
       * 「初始化完成」标记**有没有成功写进配置文件**。
       *
       * false = 标记写不进去（.env 不可写）—— 这时代理的守卫会把整个站点
       * 挡在 /setup 前面（后台进不去），必须明确告诉操作员去改文件权限。
       */
      markerWritten: boolean;
      /** 找过哪些历史数据包目录（页面显示出来，用户才知道该把文件放哪）。 */
      seedDirs: string[];
      /**
       * 每个目录的探查结果。
       *
       * 用来回答「为什么没找到」：目录不存在？目录里没有匹配的文件？
       * 还是文件名不对（`others` 里列出来）？—— 只说「没找到」用户无从下手。
       */
      seedProbes: Array<{
        dir: string;
        exists: boolean;
        matches: number;
        others: string[];
      }>;
      /** 历史数据包（开奖历史）的导入结果；没放数据包时是空数组。 */
      seedData: Array<{
        file: string;
        ok: boolean;
        importedDraws: number;
        skippedExisting: number;
        importedPrizeTiers: number;
        importedWinnerRegions: number;
        error?: string;
      }>;
    }
  | { ok: false; error: 'db_unavailable' | 'already_initialized' | 'setup_locked' | 'unknown' };
