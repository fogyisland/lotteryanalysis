// src/lib/train/process-guard.ts
//
// 结束「卡死」的训练进程之前的安全检查。
//
// ## 为什么需要这个检查
//
// 看门狗/回收逻辑判定「训练卡死了」之后会**真的杀掉进程**（不杀的话，
// 卡死的 LSTM 继续吃 CPU，而串行闸门已经放行了第二个训练 → 两个 LSTM
// 抢 CPU/内存，正是串行闸门要防的事）。
//
// 但 pid 可能被系统**回收复用**（机器重启、pid 回卷）：旧行里的 pid
// 指向了**别的进程**。这时直接 kill 会误杀无辜进程 —— 在生产服务器上
// 这是不能接受的事（可能杀掉别的服务，甚至杀掉自己）。
//
// ## 判据
//
// 训练进程的命令行里带着 `--job-id=<uuid>`（spawnTrain 传进去的参数），
// 对不上就不是「我们那个」训练进程 → 不杀。
//
// 非 Linux 平台没有 /proc 可查，只能相信 pid（Windows 上 taskkill 也
// 只能按 pid 杀；生产部署目标是 Linux）。

import { readFileSync } from 'node:fs';

/**
 * 这个 pid 是不是「我们那个」训练进程？
 *
 * @param pid    训练任务行里记的 pid
 * @param jobUuid 训练任务号（命令行里带 `--job-id=<uuid>`）
 */
export function isTrainingProcess(pid: number, jobUuid: string): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (process.platform !== 'linux') return true; // 没有 /proc 可查 → 只能相信 pid
  try {
    // /proc/<pid>/cmdline 的参数用 NUL 分隔，整体读出来是一串含 NUL 的文本。
    const cmdline = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    return cmdline.includes(jobUuid);
  } catch {
    // 读不到 = 进程已经退出了（或没权限）→ 不杀（杀一个已经不在的进程也没意义）
    return false;
  }
}
