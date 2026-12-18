import 'server-only';
import { cache } from 'react';
import { pool } from '../../src/lib/db/client';
import { getSiteConfig, type SiteConfig } from '../../src/lib/settings';

/**
 * 站点品牌配置（settings.site）—— **同一请求内只查一次库**。
 *
 * 根布局的 `generateMetadata` 与各分区布局（/app、/admin）、登录页都会读它；
 * 不加缓存时一次页面渲染要发 2~3 条一模一样的 `SELECT value FROM settings`。
 *
 * 为什么用 React 的 `cache` 而不是跨请求缓存（unstable_cache / use cache）：
 * 站点名要求「后台改完立刻生效」，跨请求缓存必须同时保证每个写入点都记得
 * 失效，漏一处就是脏数据；`cache` 的作用域是**一次请求**，天然没有这个问题。
 */
export const getSiteConfigCached = cache((): Promise<SiteConfig> => getSiteConfig(pool));

/** 只要网站名称（导航栏、页脚用）。与 getSiteConfigCached 共享同一次查询。 */
export const getSiteNameCached = cache(async (): Promise<string> => (await getSiteConfigCached()).name);
