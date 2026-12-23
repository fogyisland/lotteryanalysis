'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type {
  BackupScheduleConfig, CollectConfig, CpuConfig, RetentionConfig,
} from '../../../../src/lib/settings';
import {
  PROXY_SCOPES, PROXY_SCOPE_LABELS,
  type ProxyScope,
} from '../../../../src/lib/proxy';
import {
  backupNowAction, cleanupNowAction, saveBackupScheduleAction,
  saveCollectRangeAction, saveCpuQuotaAction, saveRetentionAction,
  saveFetchProxyAction, testFetchProxyAction,
} from './actions';
import { SHARED_ERROR_LABELS } from '../../error-labels';

const ERROR_LABELS: Record<string, string> = {
  ...SHARED_ERROR_LABELS,
  invalid_range: '采集期数需为 1–100 的整数',
  invalid_retention: '保留天数需为 0–3650 的整数（0 表示不清理）',
  invalid_schedule: '备份时间或保留份数不合法',
  invalid_cpu_ratio: 'CPU 占用上限需为 10–100 之间的百分比',
  invalid_proxy: '代理地址不合法（要像 http://127.0.0.1:7890，只支持 http/https）',
  proxy_auth: '代理认证失败（HTTP 407）',
  unreachable: '代理测试失败：连不上数据源（详见提示）',
  backup_failed: '备份生成失败，请查看服务端日志',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function Feedback({ error, notice }: { error: string | null; notice: string | null }) {
  if (error) return <p className="collect-error" role="alert">{error}</p>;
  if (notice) return <p className="save-success" role="status">{notice}</p>;
  return null;
}

/**
 * 抓取代理面板的**脱敏**默认值。
 *
 * 为什么不是 ProxyConfig：存库里的是完整 URL，里面可能带 `user:pass@`。
 * 把整个对象当 props 传给客户端组件 = 密码被序列化进 RSC/HTML 载荷，
 * 即使界面上用 `maskProxyUrl` 遮住了，浏览器里仍然拿得到明文。
 * 所以页面这一侧就拆好：只给主机（base）、用户名、和一个「有没有密码」的布尔。
 */
export interface FetchProxyDefaults {
  base: string;
  username: string;
  hasPassword: boolean;
  scopes: ProxyScope[];
}

export function AutomationPanels({
  collect,
  proxy,
  retention,
  backup,
  cpu,
}: {
  collect: CollectConfig;
  proxy: FetchProxyDefaults;
  retention: RetentionConfig;
  backup: BackupScheduleConfig;
  cpu: CpuConfig;
}) {
  return (
    <div className="settings-sections">
      <CollectRangePanel defaults={collect} />
      <FetchProxyPanel defaults={proxy} />
      <RetentionPanel defaults={retention} />
      <BackupSchedulePanel defaults={backup} />
      <CpuQuotaPanel defaults={cpu} />
    </div>
  );
}

function CollectRangePanel({ defaults }: { defaults: CollectConfig }) {
  const router = useRouter();
  const [recentDraws, setRecentDraws] = useState(String(defaults.recentDraws));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const onSubmit = () => {
    setError(null);
    setNotice(null);
    const value = Number(recentDraws);
    if (!Number.isInteger(value) || value < 1 || value > 100) {
      setError(ERROR_LABELS.invalid_range ?? '采集期数需为 1–100 的整数');
      return;
    }
    startTransition(async () => {
      try {
        const result = await saveCollectRangeAction({ recentDraws: value });
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setNotice(`采集范围已更新：每次抓取最近 ${value} 期`);
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <section className="settings-card" aria-labelledby="collect-range-heading">
      <div className="settings-card-head">
        <div>
          <h3 id="collect-range-heading">采集范围</h3>
          <p className="muted">
            手动采集、定时调度与失败重跑都会按此期数抓取每个彩种的最近开奖。
            需要一次性补齐历史时，在采集控制页点「拉取全部历史」或「全量」。
          </p>
        </div>
      </div>
      <div className="settings-inline-form">
        <label className="admin-filter-field">
          <span>每次抓取最近</span>
          <span className="settings-input-with-unit">
            <input
              type="number"
              min={1}
              max={100}
              value={recentDraws}
              onChange={(event) => setRecentDraws(event.target.value)}
            />
            <em>期</em>
          </span>
        </label>
        <button type="button" className="btn" onClick={onSubmit} disabled={isPending}>
          {isPending ? '保存中…' : '保存采集范围'}
        </button>
      </div>
      <Feedback error={error} notice={notice} />
    </section>
  );
}

/**
 * 抓取代理：服务器的出口网络访问不到开奖数据源时，走 HTTP 代理出网。
 *
 * 为什么要「勾选范围」：代理往往只对某些目标有用（服务器在香港时，
 * 开奖数据源要经大陆代理，而企业微信通知直连更快）。一个总开关会把
 * 所有出站流量都拖进代理。
 *
 * 为什么要「测试」按钮：代理地址填对不代表能用（端口没监听、认证失败、
 * 代理自己也访问不了目标站）—— 不给试一下的按钮，用户只能去跑一次
 * 完整采集才发现，那要好几分钟。
 */
function FetchProxyPanel({ defaults }: { defaults: FetchProxyDefaults }) {
  const router = useRouter();
  // 存的是一个完整 URL，但界面按代理服务商给的方式拆成四项：
  // 主机、端口、用户名、密码 —— 让人自己拼 URL 太容易出错。
  //
  // ⚠ base/username/hasPassword 是**服务端拆好的脱敏值**：完整 URL（含密码）
  // 根本不会进入客户端载荷；密码框永远是空的，留空即「不修改」。
  const [proxy, setProxy] = useState(defaults.base);
  const [username, setUsername] = useState(defaults.username);
  const [password, setPassword] = useState('');
  const [scopes, setScopes] = useState<ProxyScope[]>(defaults.scopes);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isTesting, startTest] = useTransition();

  const toggleScope = (scope: ProxyScope) => {
    setScopes((prev) => (prev.includes(scope)
      ? prev.filter((s) => s !== scope)
      : [...prev, scope]));
  };

  const payload = { proxy, username, password, scopes };

  const onSave = () => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await saveFetchProxyAction(payload);
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        // 密码不回显：保存成功后清空输入框（避免密码留在浏览器里）
        setPassword('');
        // 服务端返回的已经是脱敏地址（不带密码）
        setNotice(result.proxy
          ? `代理已保存：${result.proxy}（下次采集生效）`
          // ⚠ 说清楚：环境变量里的 LOTTERY_FETCH_PROXY 仍然生效（地址清空只是
          // 「不再用数据库里这个」，不是「彻底关掉代理」）。
          : '代理地址已清空（若 .env 里设了 LOTTERY_FETCH_PROXY，仍会走那个代理）');
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  const onTest = () => {
    setError(null);
    setNotice(null);
    startTest(async () => {
      try {
        const result = await testFetchProxyAction(payload);
        if (!result.ok) {
          setError(`${ERROR_LABELS[result.error] ?? '测试失败'}${result.detail ? `：${result.detail}` : ''}`);
          return;
        }
        setNotice(`代理可用 ✓ ${result.ms} 毫秒 · ${result.sample}`);
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <section className="settings-card" aria-labelledby="fetch-proxy-heading">
      <div className="settings-card-head">
        <div>
          <h3 id="fetch-proxy-heading">抓取代理</h3>
          <p className="muted">
            服务器直连不到开奖数据源时（<code>www.cwl.gov.cn</code> /
            <code>jc.zhcw.com</code> / <code>webapi.sporttery.cn</code>），
            在这里填一个 <strong>HTTP 代理</strong>，出站请求就走它。留空 = 直连。
            <br />
            可以是<strong>远程代理</strong>（有公网 IP 的），也可以是服务器本机上的。
            只支持 <code>http://</code> 与 <code>https://</code> 的 HTTP 代理
            （Clash / V2Ray / sing-box 的 <strong>mixed 或 http 端口</strong>就是这种；
            纯 SOCKS5 端口不行）。
          </p>
        </div>
      </div>
      <div className="settings-proxy-grid">
        <label className="admin-filter-field">
          <span>主机</span>
          <input
            type="text"
            value={proxy}
            placeholder="1.2.3.4 或 proxy.example.com（可带 http:// 与端口）"
            onChange={(event) => setProxy(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="admin-filter-field">
          <span>用户名</span>
          <input
            type="text"
            value={username}
            placeholder="（可选）"
            onChange={(event) => setUsername(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
        </label>
        <label className="admin-filter-field">
          <span>密码</span>
          <input
            type="password"
            value={password}
            placeholder={defaults.hasPassword ? '已保存（留空 = 不修改）' : '（可选）'}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
          />
          {/* 与 SMTP 同一个道理：密码永不下发，所以「留空 = 不修改」要看得到。 */}
          {defaults.hasPassword && (
            <span className="field-hint">已保存过密码，留空则不修改</span>
          )}
        </label>
        <div className="settings-proxy-buttons">
          <button type="button" className="btn" onClick={onSave} disabled={isPending}>
            {isPending ? '保存中…' : '保存代理'}
          </button>
          <button type="button" className="btn" onClick={onTest} disabled={isTesting}>
            {isTesting ? '测试中…' : '测试代理'}
          </button>
        </div>
      </div>
      <fieldset className="settings-proxy-scopes">
        <legend>哪些请求走代理</legend>
        <p className="muted">
          代理往往只对某些目标有用 —— 别的走直连更快（也不会把通知拖慢）。
          邮件（SMTP）不走这里：它不是 HTTP，机制不一样。
        </p>
        {PROXY_SCOPES.map((scope) => (
          <label key={scope} className="settings-proxy-scope">
            <input
              type="checkbox"
              checked={scopes.includes(scope)}
              onChange={() => toggleScope(scope)}
            />
            <span>{PROXY_SCOPE_LABELS[scope]}</span>
          </label>
        ))}
      </fieldset>
      <Feedback error={error} notice={notice} />
    </section>
  );
}

function RetentionPanel({ defaults }: { defaults: RetentionConfig }) {
  const router = useRouter();
  const [loginAttemptDays, setLoginAttemptDays] = useState(String(defaults.loginAttemptDays));
  const [logDays, setLogDays] = useState(String(defaults.logDays));
  const [jobDays, setJobDays] = useState(String(defaults.jobDays));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isCleaning, startCleanup] = useTransition();

  const parse = (raw: string): number | null => {
    const value = Number(raw);
    if (!Number.isInteger(value) || value < 0 || value > 3650) return null;
    return value;
  };

  const onSave = () => {
    setError(null);
    setNotice(null);
    const values = [parse(loginAttemptDays), parse(logDays), parse(jobDays)];
    if (values.some((value) => value === null)) {
      setError(ERROR_LABELS.invalid_retention ?? '保留天数需为 0–3650 的整数（0 表示不清理）');
      return;
    }
    startTransition(async () => {
      try {
        const result = await saveRetentionAction({
          loginAttemptDays: values[0]!,
          logDays: values[1]!,
          jobDays: values[2]!,
        });
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setNotice('保留策略已保存');
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  const onCleanup = () => {
    if (!confirm('按上面保存的保留天数立即清理登录记录、日志文件与已结束任务？该操作不可撤销。')) {
      return;
    }
    setError(null);
    setNotice(null);
    startCleanup(async () => {
      try {
        const result = await cleanupNowAction();
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setNotice(
          `清理完成：登录记录 ${result.loginAttempts} 条，日志 ${result.logFiles} 个（释放 ${formatBytes(result.freedBytes)}），任务 ${result.jobs} 条`,
        );
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <section className="settings-card" aria-labelledby="retention-heading">
      <div className="settings-card-head">
        <div>
          <h3 id="retention-heading">数据保留与清理</h3>
          <p className="muted">
            设置登录记录、采集日志与历史任务行的保留天数，0 表示永不自动清理。
            开奖数据不受此策略影响。
          </p>
        </div>
      </div>
      <div className="settings-grid-3">
        <label className="admin-filter-field">
          <span>登录记录（天）</span>
          <input
            type="number"
            min={0}
            max={3650}
            value={loginAttemptDays}
            onChange={(event) => setLoginAttemptDays(event.target.value)}
          />
        </label>
        <label className="admin-filter-field">
          <span>日志文件（天）</span>
          <input
            type="number"
            min={0}
            max={3650}
            value={logDays}
            onChange={(event) => setLogDays(event.target.value)}
          />
        </label>
        <label className="admin-filter-field">
          <span>任务记录（天）</span>
          <input
            type="number"
            min={0}
            max={3650}
            value={jobDays}
            onChange={(event) => setJobDays(event.target.value)}
          />
        </label>
      </div>
      <div className="settings-actions">
        <button type="button" className="btn" onClick={onSave} disabled={isPending}>
          {isPending ? '保存中…' : '保存保留策略'}
        </button>
        <button type="button" className="btn" onClick={onCleanup} disabled={isCleaning}>
          {isCleaning ? '清理中…' : '立即按策略清理'}
        </button>
      </div>
      <Feedback error={error} notice={notice} />
    </section>
  );
}

function BackupSchedulePanel({ defaults }: { defaults: BackupScheduleConfig }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(defaults.enabled);
  const [fireAt, setFireAt] = useState(defaults.fireAt);
  const [keep, setKeep] = useState(String(defaults.keep));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const [isBackingUp, startBackup] = useTransition();

  const onSave = () => {
    setError(null);
    setNotice(null);
    const keepValue = Number(keep);
    if (!/^\d{2}:\d{2}$/.test(fireAt) || !Number.isInteger(keepValue) || keepValue < 1 || keepValue > 60) {
      setError(ERROR_LABELS.invalid_schedule ?? '备份时间或保留份数不合法');
      return;
    }
    startTransition(async () => {
      try {
        const result = await saveBackupScheduleAction({ enabled, fireAt, keep: keepValue });
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setNotice(enabled ? `已启用：每日 ${fireAt} 自动备份，保留 ${keepValue} 份` : '已关闭定时备份');
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  const onBackupNow = () => {
    if (!confirm('立即生成一份服务端备份归档？可在「备份与迁移」页下载。')) return;
    setError(null);
    setNotice(null);
    startBackup(async () => {
      try {
        const result = await backupNowAction();
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? '操作失败，请稍后重试');
          return;
        }
        setNotice(`备份已生成：${result.name}（${formatBytes(result.bytes)}）`);
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <section className="settings-card" aria-labelledby="backup-schedule-heading">
      <div className="settings-card-head">
        <div>
          <h3 id="backup-schedule-heading">定时备份</h3>
          <p className="muted">
            每天到点后生成一份 ZIP 归档，保存在服务器 <code>data/backups</code>，
            超出份数的旧归档会自动删除。备份失败会触发告警。
          </p>
        </div>
      </div>
      <div className="settings-grid-3">
        <label className="settings-checkbox-field">
          <span>启用定时备份</span>
          <span className="settings-checkbox">
            <input
              type="checkbox"
              checked={enabled}
              onChange={(event) => setEnabled(event.target.checked)}
            />
            <em>{enabled ? '已启用' : '未启用'}</em>
          </span>
        </label>
        <label className="admin-filter-field">
          <span>每日备份时间</span>
          <input
            type="text"
            value={fireAt}
            onChange={(event) => setFireAt(event.target.value)}
            placeholder="03:30"
            pattern="\d{2}:\d{2}"
          />
        </label>
        <label className="admin-filter-field">
          <span>保留份数</span>
          <input
            type="number"
            min={1}
            max={60}
            value={keep}
            onChange={(event) => setKeep(event.target.value)}
          />
        </label>
      </div>
      <div className="settings-actions">
        <button type="button" className="btn" onClick={onSave} disabled={isPending}>
          {isPending ? '保存中…' : '保存备份计划'}
        </button>
        <button type="button" className="btn" onClick={onBackupNow} disabled={isBackingUp}>
          {isBackingUp ? '生成中…' : '立即生成备份'}
        </button>
      </div>
      <Feedback error={error} notice={notice} />
    </section>
  );
}

/**
 * CPU 配额：限制训练进程占用的 CPU 比例，给系统留余量。
 */
function CpuQuotaPanel({ defaults }: { defaults: CpuConfig }) {
  const router = useRouter();
  const [percent, setPercent] = useState(String(Math.round(defaults.maxRatio * 100)));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const onSave = () => {
    const value = Number(percent);
    if (!Number.isFinite(value) || value < 10 || value > 100) {
      setError('CPU 占用上限需为 10–100 之间的百分比');
      return;
    }
    setError(null);
    setNotice(null);
    startTransition(async () => {
      try {
        const result = await saveCpuQuotaAction(value / 100);
        if (!result.ok) {
          setError(ERROR_LABELS[result.error] ?? ERROR_LABELS.unknown ?? '操作失败，请稍后重试');
          return;
        }
        setNotice(`已保存：训练进程 CPU 占用上限 ${value}%（下次训练生效）。`);
        router.refresh();
      } catch (actionError) {
        console.error('[ui] 操作请求失败：', actionError);
        setError('请求失败，请稍后重试');
      }
    });
  };

  return (
    <section className="settings-card" aria-labelledby="cpu-quota-heading">
      <div className="settings-card-head">
        <div>
          <h3 id="cpu-quota-heading">CPU 配额</h3>
          <p className="muted">
            训练是唯一能吃满 CPU 的进程。这里限制它能占用的比例，给网页服务、
            采集与备份留出余量：填 90 就是最多用整机的 90%（按核数换算，
            16 核机器约 14.4 核），1 核机器则是 0.9 核。
            环境变量 <code>LOTTERY_CPU_MAX_RATIO</code> 优先级更高（便于临时覆盖）。
          </p>
        </div>
      </div>
      <div className="settings-inline-form">
        <label className="admin-filter-field">
          <span>训练进程 CPU 占用上限（占整机的 %）</span>
          <input
            type="number"
            min={10}
            max={100}
            value={percent}
            onChange={(event) => setPercent(event.target.value)}
          />
        </label>
        <button type="button" className="btn" onClick={onSave} disabled={isPending}>
          {isPending ? '保存中…' : '保存 CPU 配额'}
        </button>
      </div>
      <Feedback error={error} notice={notice} />
    </section>
  );
}
