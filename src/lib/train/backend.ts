// src/lib/train/backend.ts
//
// 训练准入检查：没有 tfjs-node 原生后端时，不该在本机训练。
//
// 背景：训练要吃满 CPU，Windows 上装不上 `@tensorflow/tfjs-node` 的原生
// binding，训练退回纯 JS 后端 —— 慢一个数量级以上（100 epochs 要几小时），
// 而且是在开发机上跑。训练应该放在有原生后端的服务器上。
//
// 所以这里把「能不能训练」变成一个显式判断：默认拒绝，命令行显式加
// `--allow-slow-backend` 才放行（用于本机冒烟验证）。

/** 没有原生后端时的提示（脚本直接打这一段，退出码 2）。 */
export const SLOW_BACKEND_NOTICE = [
  '[train-lstm] 拒绝训练：当前环境没有 tfjs-node 原生后端。',
  '  纯 JS 后端慢一个数量级以上（100 epochs 要几小时），训练请在服务器上跑：',
  '    · 后台：/admin/train → 选择彩种 → 「开始训练」',
  '    · 命令行（服务器上）：npm run train:lstm -- <gameCode>',
  '  确实要在本机冒烟验证时，显式加 --allow-slow-backend。',
  '  服务器**故意用纯 JS 后端**部署（为了少 390MB 依赖、少一批安装期漏洞）时，',
  '  在配置文件里设 LOTTERY_ALLOW_SLOW_TRAINING=1 —— 后台按钮与计划训练都会放行。',
].join('\n');

/**
 * 拒绝训练的一句话原因（写进 model_train_jobs.error）。
 *
 * 完整提示（SLOW_BACKEND_NOTICE）仍然打给训练日志 —— 那里有可以照着做的命令；
 * 任务行只留一句能和运维对得上号的摘要，避免把 7 行提示灌进表格。
 */
export const SLOW_BACKEND_SUMMARY =
  '没有可用的 tfjs-node 原生后端，且未启用纯 JS 训练'
  + ' —— 在服务器配置文件里设 LOTTERY_ALLOW_SLOW_TRAINING=1 后重启服务再训练（细节见训练日志）';

export interface BackendCheck {
  /** 是否允许训练。 */
  allowed: boolean;
  /** 拒绝时的提示（允许时为 null）。 */
  message: string | null;
}

/**
 * 慢后端（纯 JS）是否被允许训练。
 *
 * 两种放行方式：
 *   · 命令行 `--allow-slow-backend` —— 本机冒烟验证用
 *   · 环境变量 `LOTTERY_ALLOW_SLOW_TRAINING=1` —— **服务器用纯 JS 后端部署时用**
 *
 * 为什么需要环境变量这一条：命令行参数只对**命令行**生效，
 * 而后台按钮与计划训练都是 Next 进程 spawn 出来的子进程 —— 它们继承的是
 * `process.env`，拿不到命令行参数。环境变量是唯一能同时覆盖三条路径的开关。
 */
export function slowBackendAllowed(
  flag: boolean | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return (flag ?? false) || env.LOTTERY_ALLOW_SLOW_TRAINING === '1';
}

/**
 * 训练准入检查。
 *
 * @param native           是否有 tfjs-node 原生后端
 * @param allowSlowBackend 是否显式允许在慢后端上训练（--allow-slow-backend）
 */
export function checkTrainingBackend(native: boolean, allowSlowBackend: boolean): BackendCheck {
  if (native || allowSlowBackend) return { allowed: true, message: null };
  return { allowed: false, message: SLOW_BACKEND_NOTICE };
}

/**
 * 当前这台机器能不能跑**计划训练**。
 *
 * Windows 上装不上 `@tensorflow/tfjs-node` 的预编译 binding（Node 25 没有），
 * 训练会退回纯 JS —— 慢一个数量级以上，而且会在开发机上弹出控制台窗口。
 * 训练放服务器跑。
 *
 * 真的要在本机跑（比如冒烟验证）时设 `LOTTERY_ALLOW_SLOW_TRAINING=1`。
 */
export function trainingAllowedHere(): BackendCheck {
  if (process.env.LOTTERY_ALLOW_SLOW_TRAINING === '1') {
    return { allowed: true, message: null };
  }
  if (process.platform === 'win32') {
    return {
      allowed: false,
      message:
        '当前是 Windows：没有 tfjs-node 原生 binding（训练会退回纯 JS，慢一个数量级以上，'
        + '而且会弹控制台窗口）。计划训练已跳过 —— 训练请在服务器上执行；'
        + '本机确需训练时设 LOTTERY_ALLOW_SLOW_TRAINING=1。',
    };
  }
  return { allowed: true, message: null };
}
