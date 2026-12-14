// app/admin/error-labels.ts
//
// 后台各面板共用的错误文案。
//
// 为什么要有这个文件：`no_session` / `forbidden` / `unknown` 这几条在 8 个
// 客户端组件里各写了一遍（文案还悄悄漂了 —— 有「登录已失效」也有「登录状态
// 已失效，请重新登录。」）。同一件事在不同页面说不同的话，用户会以为严重程度
// 不同；改文案时也容易只改一半。
//
// 抽出来的原则：只收**跨上下文完全一致**的文案。`not_found`（说什么不存在）、
// `forbidden`（训练页要说「只有管理员可以…」）这类按页面区分的，继续留在各
// 面板自己的表里 —— 它们本来就该不同。
export const SESSION_EXPIRED_LABEL = '登录已失效，请重新登录';

export const SHARED_ERROR_LABELS: Record<string, string> = {
  /** 会话失效（被强制下线、epoch 变化、cookie 过期）。 */
  no_session: SESSION_EXPIRED_LABEL,
  /** 已登录但角色不够。 */
  forbidden: '当前账号无权执行该操作',
  /** 兜底：服务端返回了本面板没登记的错误码。 */
  unknown: '操作失败，请稍后重试',
};
