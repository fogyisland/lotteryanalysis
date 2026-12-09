import { getActiveSession, type SessionPayload } from './session';

/**
 * API Route Handler 的管理员校验。
 *
 * 页面路由由 proxy 守卫，但 /api 不在 matcher 内（MCP 等接口需要独立鉴权），
 * 因此导出/导入接口必须自己确认会话、角色与强制下线版本号。
 */
export async function getAdminSession(): Promise<SessionPayload | undefined> {
  const session = await getActiveSession();
  if (!session || session.role !== 'admin') return undefined;
  return session;
}

export function forbiddenResponse(): Response {
  return new Response(JSON.stringify({ ok: false, error: 'forbidden' }), {
    status: 403,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}
