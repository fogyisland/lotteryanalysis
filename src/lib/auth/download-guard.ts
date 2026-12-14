// src/lib/auth/download-guard.ts
//
// 下载类 GET 接口的**来源校验**与附件头净化。
//
// ## 为什么 GET 也要校验
//
// 这几个接口（导出 ZIP / 导出 CSV / 下载采集日志 / 下载服务端备份归档）都要
// 管理员会话，看起来「有鉴权就够了」。但会话 cookie 是 `SameSite=Lax`：跨站的
// **顶层导航**（攻击者页面上的一个链接、一张伪装成按钮的图）仍然会带上 cookie。
// 于是「管理员随手点一下」就变成了一次全库导出 / 归档生成 —— 数据到不了攻击者
// 手里（CORS 不许读响应），但 3.8 万期全表读 + 打 ZIP 是实打实的 CPU/IO 消耗，
// 属于可被反复触发的放大器。
//
// ## 判据为什么用 Sec-Fetch-Site
//
// 这个头由**浏览器**写入，页面脚本改不了（不能靠伪造）。取值：
//   · cross-site → 拒绝（来源站点与本站不是同一个站点）；
//   · same-origin / same-site / none（直接输入地址、从收藏夹/桌面打开）→ 放行；
//   · 缺失（旧版 Safari 等不发这个头）→ 放行。
//
// 缺失也放行是刻意的：这里只是**多一层**来源限制，真正的门是管理员会话。
// 宁可对不发头的客户端少一层性价比不高的限制，也不能把「点链接下载备份」
// 这种正常操作锁死。
//
// ⚠ 它挡不住「同源」攻击者（XSS 或已被接管的管理员会话）—— 那种情况下
// 请求就是同源的，任何基于来源头的判断都会放行。
const CROSS_SITE_BLOCKED = 'cross_site';

/** 跨站来源 → 403；否则 undefined（放行）。 */
export function rejectCrossSiteDownload(request: Request): Response | undefined {
  const site = request.headers.get('sec-fetch-site');
  if (site !== 'cross-site') return undefined;
  return new Response(JSON.stringify({ ok: false, error: CROSS_SITE_BLOCKED }), {
    status: 403,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      // 响应本身不该被缓存，也不该被任何中间层当资源复用。
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * 生成 `Content-Disposition: attachment` 头。
 *
 * 附件名可能来自查询参数（日志名、归档名）。不净化的话，一个带 `"` 或 `;`
 * 的名字就能在响应头里**追加参数**（例如伪造 `filename*=...`），而且某些
 * 老浏览器对含路径的名字处理很随意。这里只留 `[A-Za-z0-9._-]`，其余替换成
 * 下划线；太长的截到 120 字符；全空则用兜底名。
 *
 * 注意：现有下载名都是 ASCII（`lottery-backup-*.zip` / `*.log` / `*.csv`），
 * 所以不需要 RFC 5987 的 `filename*` 编码。
 */
export function attachmentHeader(name: string, fallback = 'download'): string {
  const safe = name.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^[._]+/, '').slice(0, 120);
  return `attachment; filename="${safe || fallback}"`;
}
