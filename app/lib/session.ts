import 'server-only';
import { cache } from 'react';
import * as session from '../../src/lib/auth/session';

/**
 * 当前会话（含「强制下线」版本号校验）—— **同一请求内只校验一次**。
 *
 * 分区布局（/app、/admin）已经调过一次，子页面再调就是重复的
 * `SELECT session_epoch`。`cache` 的作用域是一次请求，布局与页面共享。
 *
 * ⚠ 这里通过命名空间在**调用时**取 `getActiveSession`（而不是
 * `cache(session.getActiveSession)` 把引用钉死），单元测试里
 * `vi.spyOn(session, 'getActiveSession')` 才能继续生效。
 */
export const getActiveSessionCached = cache(
  (): Promise<session.SessionPayload | undefined> => session.getActiveSession(),
);
