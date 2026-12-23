// MCP Server 组装：注册 8 个 lottery_* 工具（stdio 传输由 src/scripts/mcp-server.ts 负责）。
//
// 命名遵循 MCP 惯例：服务前缀 + 动词，snake_case。
// 所有工具返回 text content（JSON 文本），agent 端可直接解析。
//
// 令牌分级（见 scopes.ts / tokens.ts）：查询级令牌只拿到 5 个只读工具，
// 管理级工具（触发采集 / 查任务 / 发企微）只有管理令牌的客户端能看见。

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  listGames, getLatestDraws, getDraw, analyzeFrequency,
  predict, triggerCollection, getJobs, sendWecomNotification, McpUserError,
} from './tools';
import { pool } from '../db/client';
import { type McpScope } from './scopes';

function ok(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }],
  };
}

function fail(e: unknown) {
  // 业务错误（参数/期号不对）可以把消息给客户端；未预期异常只写服务端日志，
  // 不把 SQL / 文件路径等内部细节返回给 MCP 客户端。
  if (e instanceof McpUserError) {
    return {
      isError: true,
      content: [{ type: 'text' as const, text: `Error: ${e.message}` }],
    };
  }
  console.error('[mcp] 工具执行失败：', e);
  return {
    isError: true,
    content: [{ type: 'text' as const, text: 'Error: 内部错误，请稍后重试或查看服务端日志。' }],
  };
}

/**
 * 建一个 MCP Server。
 *
 * scope 决定注册哪些工具：
 *   · 'query'  —— 5 个只读工具（查询、追踪号码、频次、预测）
 *   · 'manage' —— 全部 8 个（含触发采集 / 查任务 / 发企微）
 *
 * 默认 'manage'：stdio 传输是本机进程（权限等同当前用户），HTTP 端点则由
 * 路由层按令牌级别显式传入。
 */
export function createMcpServer(scope: McpScope = 'manage'): McpServer {
  const server = new McpServer({
    name: 'lottery-mcp-server',
    version: '0.1.0',
  });
  const isManage = scope === 'manage';

  server.registerTool(
    'lottery_list_games',
    {
      title: '列出彩种',
      description:
        '列出彩票系统收录的全部彩种（code / 名称 / 数据来源 / 库内期数 / 最新开奖日期）。' +
        '在查询具体数据前先用它确认可用的 game_code。\n\n' +
        'Returns: [{ code, name, source, firstIssueDate, drawCount, latestDrawDate }]',
      inputSchema: {},
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      try {
        return ok(await listGames());
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'lottery_get_latest_draws',
    {
      title: '查询最新开奖',
      description:
        '查询指定彩种最近 N 期开奖号码。\n\n' +
        'Args:\n- game_code (string): 彩种 code，如 ssq、dlt（用 lottery_list_games 获取）\n' +
        '- limit (number, 默认 5，1-50): 返回期数\n' +
        '- shard (string, 默认 current): 数据分片 —— current=现行数据（参与统计与模型训练）、' +
        'legacy=历史遗留数据（已知有系统性偏差，不参与任何运算，仅供查阅）、all=全部\n\n' +
        'Returns: [{ issue, drawDate, numbersMain, numbersSpecial, salesAmount, poolAmount, shard }]',
      inputSchema: {
        game_code: z.string().min(1).describe('彩种 code，如 ssq'),
        limit: z.number().int().min(1).max(50).default(5).describe('返回期数'),
        shard: z
          .enum(['current', 'legacy', 'all'])
          .default('current')
          .describe('数据分片：current=现行数据（默认）、legacy=历史遗留（仅供查阅）、all=全部'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ game_code, limit, shard }) => {
      try {
        return ok(await getLatestDraws(game_code, limit, pool, shard));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'lottery_get_draw',
    {
      title: '查询指定期开奖详情',
      description:
        '查询指定彩种指定期号的开奖详情，含奖级（各奖等中奖注数与单注奖金）和中奖地区分布。\n\n' +
        'Args:\n- game_code (string): 彩种 code\n- issue (string): 期号，如 2026080\n\n' +
        'Returns: { issue, drawDate, numbersMain, numbersSpecial, prizeTiers[], winnerRegions[] }',
      inputSchema: {
        game_code: z.string().min(1).describe('彩种 code'),
        issue: z.string().min(1).describe('期号，如 2026080'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ game_code, issue }) => {
      try {
        return ok(await getDraw(game_code, issue));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'lottery_analyze_frequency',
    {
      title: '号码频次分析',
      description:
        '统计指定彩种最近 N 期主号码出现频次，返回热号（出现最多）与冷号（出现最少）。\n\n' +
        'Args:\n- game_code (string): 彩种 code\n- window (number, 默认 100，10-1000): 统计窗口期数\n\n' +
        'Returns: { window, hot: [{num,count}], cold: [{num,count}], frequency: [{num,count}] }',
      inputSchema: {
        game_code: z.string().min(1).describe('彩种 code'),
        window: z.number().int().min(10).max(1000).default(100).describe('统计窗口期数'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ game_code, window }) => {
      try {
        return ok(await analyzeFrequency(game_code, window));
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.registerTool(
    'lottery_predict',
    {
      title: '生成预测号码',
      description:
        '运行预测引擎（贝叶斯 + 马尔可夫 + LSTM 深度学习融合，自适应权重），生成推荐号码组合。' +
        '需要该彩种库内至少 10 期历史数据。\n\n' +
        'Args:\n- game_code (string): 彩种 code\n- top_n (number, 默认 5，1-20): 推荐组合数\n\n' +
        'Returns: { topCombinations: [{combo, finalScore}], topNumbers: [{num, score}], weightsUsed, computedAt }' +
        '\n\n注意：彩票开奖完全随机，预测仅供娱乐参考。',
      inputSchema: {
        game_code: z.string().min(1).describe('彩种 code'),
        top_n: z.number().int().min(1).max(20).default(5).describe('推荐组合数'),
      },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ game_code, top_n }) => {
      try {
        return ok(await predict(game_code, top_n));
      } catch (e) {
        return fail(e);
      }
    },
  );

  if (isManage) {
    server.registerTool(
      'lottery_trigger_collection',
      {
        title: '触发数据采集',
        description:
          '触发指定彩种（或全部彩种）的开奖历史采集，后台异步执行并返回任务句柄。' +
          '同一彩种同时只能跑一个采集任务。\n\n' +
          'Args:\n- game_codes (string[], 可选): 要采集的彩种 code 列表，缺省为全部彩种\n\n' +
          'Returns: { started: [{gameCode, jobUuid, logPath}], skipped: [{gameCode, reason}] }',
        inputSchema: {
          game_codes: z.array(z.string().min(1)).max(20).optional()
            .describe('要采集的彩种 code 列表，缺省为全部'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      async ({ game_codes }) => {
        try {
          return ok(await triggerCollection(game_codes));
        } catch (e) {
          return fail(e);
        }
      },
    );
  }

  if (isManage) {
    server.registerTool(
      'lottery_get_jobs',
      {
        title: '查询采集任务',
        description:
          '查询最近的采集任务状态（pending/running/done/failed/cancelled/rolled_back）。\n\n' +
          'Args:\n- limit (number, 默认 10，1-50): 返回条数\n\n' +
          'Returns: [{ jobUuid, gameCode, status, startedAt, finishedAt, exitCode, error }]',
        inputSchema: {
          limit: z.number().int().min(1).max(50).default(10).describe('返回条数'),
        },
        annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
      },
      async ({ limit }) => {
        try {
          return ok(await getJobs(limit));
        } catch (e) {
          return fail(e);
        }
      },
    );
  }

  if (isManage) {
    server.registerTool(
      'lottery_send_wecom_notification',
      {
        title: '发送企业微信通知',
        description:
          '向企业微信群机器人推送自定义 markdown 通知。默认推送给订阅了「手动自定义推送」事件的频道，' +
          '也可指定单个频道。\n\n' +
          'Args:\n- title (string): 消息标题\n- content (string): markdown 正文\n' +
          '- channel_id (string, 可选): 指定频道 id（见管理后台设置页）\n\n' +
          'Returns: { sent, failed }',
        inputSchema: {
          title: z.string().min(1).max(64).describe('消息标题'),
          content: z.string().min(1).max(3000).describe('markdown 正文'),
          channel_id: z.string().max(64).optional().describe('指定频道 id'),
        },
        annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
      },
      async ({ title, content, channel_id }) => {
        try {
          return ok(await sendWecomNotification(title, content, channel_id));
        } catch (e) {
          return fail(e);
        }
      },
    );
  }

  return server;
}
