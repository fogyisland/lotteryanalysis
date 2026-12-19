'use client';

import { useActionState, useEffect, useMemo, useRef, useState } from 'react';
import { useFormStatus } from 'react-dom';
import Link from 'next/link';
import {
  setupDatabaseAction, setupAdminAction, setupSiteAction, setupInitAction,
  setupNotifyAction, finishSetupAction,
  type DbSetupResult, type SetupResult, type SiteSetupResult, type InitSetupResult,
  type NotifySetupResult,
} from './actions';

const SETUP_ERRORS: Record<string, string> = {
  password_mismatch: '两次输入的密码不一致',
  password_too_short: '密码至少需要 8 位',
  invalid_email: '请输入有效的邮箱地址',
  email_taken: '该邮箱已注册',
  too_many_attempts: '尝试次数过多，请稍后再试',
  invalid_host: '请填写数据库地址',
  invalid_port: '端口需为 1–65535 的整数',
  invalid_user: '请填写数据库用户名',
  invalid_database: '请填写数据库名',
  connect_failed: '连接失败：请检查地址、端口、账号与密码',
  env_write_failed: '连接成功，但 .env 写入失败（文件不可写）：当前进程已生效，重启后会丢失',
  already_initialized: '系统已完成初始化 —— 请直接登录',
  schema_failed: '连接成功，但建表失败：数据库账号需要 CREATE / ALTER 权限（或该库是只读的）',
  invalid_name: '网站名称不能为空（不超过 64 字）',
  db_unavailable: '数据库还连不上，请回到第一步确认连接配置',
  // 初始化口令（见 src/lib/setup/token.ts）。口令只能从服务器上拿到：
  // .env 里的 SETUP_TOKEN，或 data/setup-token 文件（服务端日志里也打印过）。
  setup_token_required: '请填写服务器上的初始化口令（.env 的 SETUP_TOKEN 或 data/setup-token）',
  setup_token_invalid: '初始化口令不正确 —— 请核对 .env 的 SETUP_TOKEN 或 data/setup-token',
  reinit_requires_flag:
    '系统已初始化完成，只是当前数据库连不上。确要重新配置：'
    + '在 .env 里加 LOTTERY_ALLOW_REINIT=1 后重启服务，并重新输入初始化口令',
  setup_locked: '向导已锁定 —— 请回到第 ① 步输入初始化口令',
  invalid_password_chars:
    '这个数据库配置无法写进配置文件（某个值同时含 $、换行或单引号，且含引号/反斜杠）'
    + '—— 请换一个值，或把密码放到宝塔的「环境变量」里（MYSQL_PASSWORD）',
  unknown: '操作失败，请重试',
};

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <button type="submit" className="setup-submit" disabled={pending}>
      {pending ? (<><span className="spinner" aria-hidden="true" />处理中…</>) : label}
    </button>
  );
}

/** 服务端进度接口返回的形状（见 app/api/setup/progress/route.ts）。 */
interface ProgressView {
  step: number;
  percent: number;
  stage: string;
  detail: string;
  state: 'running' | 'done' | 'error' | 'unknown';
}

/** 生成一个进度 id（服务端用它写进度文件，客户端用它轮询）。 */
function newProgressId(): string {
  const g = globalThis.crypto;
  // ⚠ crypto.randomUUID 只在**安全上下文**里有（https 或 localhost）。
  // 用 IP + http 访问部署服务器时它是 undefined —— 所以要有兜底。
  if (g && typeof g.randomUUID === 'function') return g.randomUUID();
  return `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * 长步骤的进度面板：进度条 + 当前在做什么 + 已用时。
 *
 * 为什么需要：第 ① 页要建 16 张表（约 17 秒），第 ④ 页要导入 3.8 万期
 * 历史数据（约 16 秒）—— 都是同步的 server action，浏览器拿不到中间状态。
 * 没有这个面板，用户只看到一个转圈的按钮，很容易以为卡住了而重复点击。
 *
 * 拿不到进度时的降级：只显示「已用时 N 秒」，不影响操作本身。
 */
function SetupProgressPanel({ progressId, fallback }: { progressId: string; fallback: string }) {
  const { pending } = useFormStatus();
  const [progress, setProgress] = useState<ProgressView | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const startedAt = useRef(0);

  useEffect(() => {
    if (!pending) {
      setProgress(null);
      setElapsed(0);
      startedAt.current = 0;
      return;
    }
    startedAt.current = Date.now();
    setElapsed(0);
    let cancelled = false;
    const tick = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAt.current) / 1000));
    }, 1000);
    const poll = async () => {
      try {
        const res = await fetch(`/api/progress?id=${encodeURIComponent(progressId)}`, {
          cache: 'no-store',
        });
        if (!res.ok) return;
        const data = (await res.json()) as ProgressView;
        if (!cancelled && typeof data?.percent === 'number') setProgress(data);
      } catch {
        // 网络抖动或服务端还没写 → 下次轮询再说（降级成只显示耗时）
      }
    };
    void poll();
    const pollTimer = setInterval(() => { void poll(); }, 900);
    return () => {
      cancelled = true;
      clearInterval(tick);
      clearInterval(pollTimer);
    };
  }, [pending, progressId]);

  if (!pending) return null;
  const percent = Math.max(2, Math.min(100, progress?.percent ?? 0));
  return (
    <div className="setup-progress" role="status" aria-live="polite">
      <div
        className="setup-progress-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-label="初始化进度"
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <p className="setup-progress-stage">
        {progress?.stage || fallback}
        {progress?.detail ? <span className="setup-progress-detail"> · {progress.detail}</span> : null}
      </p>
      <p className="setup-progress-meta">
        已用时 {elapsed} 秒{progress ? ` · 进度 ${progress.percent}%` : ''}
        {' · 不要刷新页面'}
      </p>
    </div>
  );
}

const STEPS = [
  { n: 1, label: '数据库连接' },
  { n: 2, label: '管理员账号' },
  { n: 3, label: '网站名称' },
  { n: 4, label: '初始化' },
];

type Step = 1 | 2 | 3 | 4;

/** 配置来源的中文说明（与 src/lib/db/config.ts 的 DbConfigSource 对应）。 */
const SOURCE_LABEL: Record<string, string> = {
  override: '进程内覆盖（向导刚写入的配置）',
  env: '进程环境变量（宝塔环境变量或 shell export）',
  file: '.env 文件',
  missing: '尚未配置',
};

/** 第 ① 页表单的预填值（不含密码 —— 密码永远不回显）。 */
export interface DbDefaults {
  host: string;
  port: number;
  user: string;
  database: string;
  poolSize: number;
}

export function SetupWizard({
  defaultSiteName,
  defaultTagline,
  dbSource,
  dbDefaults,
  envPath,
  tokenPath,
  tokenFromEnv,
}: {
  defaultSiteName: string;
  defaultTagline: string;
  dbSource: string;
  dbDefaults: DbDefaults;
  envPath: string;
  /** 初始化口令文件的位置（`.env` 同目录下的 data/setup-token）。 */
  tokenPath: string;
  /** `.env` 里是否已经显式写了 SETUP_TOKEN（写了就以它为准）。 */
  tokenFromEnv: boolean;
}) {
  const [step, setStep] = useState<Step>(1);
  const [dbState, dbAction] = useActionState<DbSetupResult | null, FormData>(setupDatabaseAction, null);
  const [adminState, adminAction] = useActionState<SetupResult | null, FormData>(setupAdminAction, null);
  const [siteState, siteAction] = useActionState<SiteSetupResult | null, FormData>(setupSiteAction, null);
  const [initState, initAction] = useActionState<InitSetupResult | null, FormData>(setupInitAction, null);
  const [notifyState, notifyAction] = useActionState<NotifySetupResult | null, FormData>(setupNotifyAction, null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  // 每一步一个进度 id：服务端用它写进度文件，客户端用它轮询。
  // 换步就换新 id —— 免得第 ① 页的进度被第 ④ 页读到。
  const progressId = useMemo(() => newProgressId(), [step]);

  useEffect(() => {
    if (dbState?.ok) setStep(2);
  }, [dbState]);
  useEffect(() => {
    if (adminState?.ok) setStep(3);
  }, [adminState]);
  useEffect(() => {
    if (siteState?.ok) setStep(4);
  }, [siteState]);

  // 换步之后把焦点送到新一步的标题上：否则「提交按钮」随表单卸载，焦点掉回
  // body，键盘 / 读屏用户既不知道已经换步，也容易以为按钮没生效而重复提交。
  // 首次渲染（step 恒为 1）不动焦点。
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    headingRef.current?.focus();
  }, [step]);

  return (
    <div className="setup-wizard">
      <ol className="setup-steps" aria-label="初始化步骤">
        {STEPS.map((s) => (
          <li
            key={s.n}
            className={s.n === step ? 'active' : s.n < step ? 'done' : ''}
            aria-current={s.n === step ? 'step' : undefined}
          >
            <span>{s.n < step ? '✓' : s.n}</span>
            {s.label}
          </li>
        ))}
      </ol>
      {/* 换步播报：视觉上靠左栏高亮，读屏只能靠这条 live region。 */}
      <p className="sr-only" role="status">
        第 {step} 步，共 {STEPS.length} 步：{STEPS[step - 1]?.label}
      </p>
      {/* 第 ① 页连接成功后会自动进入第 ② 步，所以这条警告必须放在步骤分支外面
          （放在 step 1 分支里会随着换步立刻被卸载，用户根本看不到）。 */}
      {dbState?.ok && dbState.warning === 'env_write_failed' && (
        <p className="setup-warning" role="status">
          连接成功，但配置<strong>没能写进配置文件</strong>（文件不可写）。
          当前进程已经用上新配置，可以继续往下走 —— 但<strong>重启后会丢</strong>，
          请把配置文件改成可写，或手工把 MYSQL_* 补进去。
        </p>
      )}

      {step === 1 ? (
        <form action={dbAction} className="setup-form">
          <input type="hidden" name="progressId" value={progressId} />
          <h2 ref={headingRef} tabIndex={-1}>连接数据库</h2>
          <p className="muted">
            填写 MySQL 连接信息。保存后会写入 <code>{envPath}</code>
            （只改 MYSQL_* 这几行，SECRET 等原样保留），并立即重连生效
            —— 不需要重启服务。若部署时已在同一份文件里配过 MYSQL_*，
            这里填的内容会覆盖同名键。
          </p>
          <p className="muted">
            当前生效的配置来源：<strong>{SOURCE_LABEL[dbSource] ?? dbSource}</strong>
            {dbSource === 'env' && '（环境变量优先于文件 —— 改了文件也要改环境变量才生效）'}
            {dbSource === 'missing' && '（下面填完点「测试连接并继续」即可）'}
          </p>
          <p className="muted">
            提示：<strong>空库第一次点下去会先建 16 张表，实测约 15–20 秒</strong>
            （MySQL 建表的 DDL 比较慢），属正常现象，别重复点。
            表建好后第 ② 步才能创建管理员账号。
          </p>

          {/* 初始化口令：向导的 action 在「一个账号都没有」的状态下也必须能用，
              所以只能靠一个**只在服务器上**的凭证来证明「调用的是运维本人」。
              没有它，先到的人就能把 MYSQL_* 指向自己的库并抢注首个管理员。 */}
          <div className="setup-gate">
            <label>
              初始化口令
              <input type="text" name="setupToken" autoComplete="off" spellCheck={false} placeholder="48 位十六进制" />
            </label>
            <p className="muted">
              {tokenFromEnv ? (
                <>口令已在 <code>.env</code> 里由 <code>SETUP_TOKEN</code> 指定 —— 问部署的人要。</>
              ) : (
                <>
                  口令自动生成在服务器上的 <code>{tokenPath}</code>（权限 600），
                  启动日志里也打印过一行 <code>[setup] 初始化向导第 ① 页需要它：…</code>。
                </>
              )}
              {' '}只在第一次初始化（或明确打开了 <code>LOTTERY_ALLOW_REINIT</code> 的重配）时需要。
            </p>
          </div>

          <div className="setup-field-grid">
            <label>主机地址<input type="text" name="host" defaultValue={dbDefaults.host} required /></label>
            <label>端口<input type="number" name="port" defaultValue={dbDefaults.port} min={1} max={65535} required /></label>
            <label>用户名<input type="text" name="user" defaultValue={dbDefaults.user} required autoComplete="off" /></label>
            <label>密码<input type="password" name="password" autoComplete="new-password" /></label>
            <label>数据库名<input type="text" name="database" defaultValue={dbDefaults.database} required /></label>
            <label>连接池大小<input type="number" name="poolSize" defaultValue={dbDefaults.poolSize} min={1} max={100} /></label>
          </div>

          {dbState && !dbState.ok && (
            <p className="error" role="alert">{SETUP_ERRORS[dbState.error] ?? SETUP_ERRORS.unknown}</p>
          )}
          <SetupProgressPanel progressId={progressId} fallback="正在连接数据库并建表（可能要十几秒）…" />
          <Submit label="测试连接并继续" />
        </form>
      ) : step === 2 ? (
        <form action={adminAction} className="setup-form">
          <h2 ref={headingRef} tabIndex={-1}>创建管理员账号</h2>
          <p className="muted">这是系统第一个账号，将拥有后台管理权限。之后的注册用户均为普通成员。</p>
          <label>邮箱地址<input type="email" name="email" required autoComplete="email" placeholder="admin@example.com" /></label>
          <label>密码<input type="password" name="password" required minLength={8} autoComplete="new-password" placeholder="至少 8 位" /></label>
          <label>确认密码<input type="password" name="confirm" required minLength={8} autoComplete="new-password" /></label>
          {adminState && !adminState.ok && (
            <p className="error" role="alert">{SETUP_ERRORS[adminState.error] ?? SETUP_ERRORS.unknown}</p>
          )}
          <Submit label="创建管理员并继续" />
        </form>
      ) : step === 3 ? (
        <form action={siteAction} className="setup-form">
          <h2 ref={headingRef} tabIndex={-1}>设置网站名称</h2>
          <p className="muted">
            会用于页面标题、后台侧栏与登录页。改完随时能在后台「通知与调度」里再调。
          </p>
          <label>网站名称<input type="text" name="siteName" defaultValue={defaultSiteName} maxLength={64} required /></label>
          <label>一句话介绍（可选）<input type="text" name="siteTagline" defaultValue={defaultTagline} maxLength={120} /></label>
          {siteState && !siteState.ok && (
            <p className="error" role="alert">{SETUP_ERRORS[siteState.error] ?? SETUP_ERRORS.unknown}</p>
          )}
          <Submit label="保存并继续" />
        </form>
      ) : (
        <div className="setup-form">
          <h2 ref={headingRef} tabIndex={-1}>初始化数据库</h2>
          <p className="muted">
            建表（缺表补表、缺列补列、缺索引补索引）并写入种子数据：8 个彩种的玩法
            元数据、默认设置、采集与训练计划。全部幂等 —— 重复点不会破坏已有数据。
          </p>
          <p className="muted">
            <strong>开奖历史</strong>：种子本身不含开奖历史。若把导出的备份 ZIP 放进
            <code>/var/lib/lottery/seed/</code>、<code>seed-data/</code> 或
            <code>data/backups/</code> 目录，这里会一并导入；
            没有就跳过，之后也能在后台「备份与迁移」手动上传。
          </p>

          {initState?.ok && (
            <div className="setup-summary">
              <p><strong>{initState.marked ? '初始化完成' : '初始化完成（还差一步）'}</strong></p>
              {!initState.marked && (
                <p className="setup-warning" role="alert">
                  <strong>数据库里还没有管理员账号</strong>，所以没有写入「初始化完成」标记 ——
                  管理员账号建好之前，向导不会被锁死，但仍可以重跑这一步（幂等）。
                  请回到第 ② 页「创建管理员账号」。
                </p>
              )}
              {initState.marked && !initState.markerWritten && (
                <p className="setup-warning" role="alert">
                  <strong>「初始化完成」标记没能写进配置文件</strong> ——
                  站点会一直停在这个向导上（后台进不去）。
                  请把配置文件 <code>{envPath}</code> 改成运行用户可写，然后重跑这一步。
                </p>
              )}
              {initState.seedData.length === 0 && (
                <p className="setup-warning" role="status">
                  <strong>没有找到历史数据包</strong>，所以这次没有导入开奖历史
                  （种子数据已经写好了，站点可以用，只是没有历史数据）。
                  <br />
                  文件名必须以 <code>lottery-backup</code> 开头、后缀 <code>.zip</code> 或
                  <code>.json</code>；放进下面任一目录后重跑这一步即可导入：
                  <ul>
                    {initState.seedProbes.map((probe) => (
                      <li key={probe.dir}>
                        <code>{probe.dir}</code>
                        {!probe.exists && ' —— 目录不存在'}
                        {probe.exists && probe.matches > 0 && ` —— 有 ${probe.matches} 个匹配的数据包`}
                        {probe.exists && probe.matches === 0 && ' —— 目录存在，但没有匹配的数据包'}
                        {probe.others.length > 0 && (
                          <span className="setup-progress-detail">
                            {' '}（名字不匹配：{probe.others.join('、')}）
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                </p>
              )}
              <ul>
                <li>数据表：{initState.tables} 张</li>
                <li>新增彩种：{initState.games} 个（共 8 个）</li>
                <li>新增设置项：{initState.settings} 个</li>
                <li>新增采集计划：{initState.collectPlans} 条</li>
                <li>新增训练计划：{initState.trainPlans} 条</li>
                {initState.seedData.map((seed) => (
                  <li key={seed.file}>
                    历史数据包 {seed.file}：
                    {seed.ok
                      ? `导入 ${seed.importedDraws.toLocaleString('zh-CN')} 期`
                        + `（跳过已存在 ${seed.skippedExisting.toLocaleString('zh-CN')} 期）`
                        + `，奖级 ${seed.importedPrizeTiers.toLocaleString('zh-CN')} 条`
                        + `，中奖地区 ${seed.importedWinnerRegions.toLocaleString('zh-CN')} 条`
                      : `导入失败（${seed.error ?? '未知原因'}）`}
                  </li>
                ))}
              </ul>
              <p className="muted">
                下一步：到「模型训练」训练一个模型即可开始使用；
                之后每天 22:00 的采集计划会自动增量补齐新开奖。
              </p>
              <p className="muted">
                <strong>「完整重训」计划默认是停用的</strong> ——
                它一次要跑 4–13 小时（8 个彩种串行），建议先自己跑一次单彩种
                看看实际耗时，再去「后台 → 训练计划」里启用。
              </p>
              {initState.marked && (
                <p>
                  <Link href="/admin/login" className="setup-go-login">用管理员账号登录 →</Link>
                </p>
              )}
            </div>
          )}
          {initState && !initState.ok && (
            <p className="error" role="alert">{SETUP_ERRORS[initState.error] ?? SETUP_ERRORS.unknown}</p>
          )}

          <form action={initAction}>
            <input type="hidden" name="progressId" value={progressId} />
            <SetupProgressPanel progressId={progressId} fallback="正在建表、写入种子并导入历史数据（可能要二十几秒）…" />
            <Submit label={initState?.ok ? '重新初始化（幂等）' : '开始初始化'} />
          </form>

          <form action={notifyAction}>
            <fieldset>
              <legend>可选：配置通知（可稍后在后台「通知与调度」里配）</legend>
              <div className="setup-field-grid">
                <label>企业微信 Webhook<input type="url" name="wecomUrl" placeholder="https://qyapi.weixin.qq.com/..." /></label>
                <label>SMTP 服务器<input type="text" name="smtpHost" placeholder="smtp.example.com" /></label>
                <label>SMTP 端口<input type="number" name="smtpPort" defaultValue={587} /></label>
                <label>SMTP 用户名<input type="text" name="smtpUser" autoComplete="off" /></label>
                <label>SMTP 密码 / 授权码<input type="password" name="smtpPass" autoComplete="new-password" /></label>
                <label>发件人<input type="email" name="smtpFrom" placeholder="noreply@example.com" /></label>
                <label>收件人<input type="text" name="smtpTo" placeholder="admin@example.com, team@example.com" /></label>
              </div>
              {notifyState && !notifyState.ok && (
                <p className="error" role="alert">
                  {notifyState.error === 'invalid_wecom' ? '企业微信 Webhook 地址无效' : '邮件配置无效'}
                </p>
              )}
              <div className="setup-actions">
                <button type="submit" className="setup-skip">
                  保存通知配置
                </button>
                <button type="submit" formAction={finishSetupAction} className="setup-submit">
                  进入个人空间
                </button>
              </div>
            </fieldset>
          </form>
        </div>
      )}
    </div>
  );
}
