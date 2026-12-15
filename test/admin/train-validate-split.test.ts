// 后台「训练 / 验证」两页的职责划分。
//
// 拆分的原因：之前 /admin/train 一页里塞了训练卡片、预测参数、版本排行、
// 逐期对比 —— 训练的人要翻过预测表单才能看到训练卡片，想看「哪个模型更准」
// 的人又在一个叫「训练」的页面里找。
//
// 现在：
//   · /admin/train   → 只做训练
//   · /admin/validate → 设置 + 验证
import '../_lib/mock-client.js';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function sourceOf(...segments: string[]): string {
  return readFileSync(join(process.cwd(), ...segments), 'utf8');
}

describe('后台侧栏菜单', () => {
  it('同时有「模型训练」与「模型验证」两个入口', () => {
    // AdminSidebar 用了 usePathname（客户端 hook），SSR 渲染会抛错，
    // 所以这里按源码断言（与本仓库其他 UI 测试同一套路）。
    const source = sourceOf('app', 'admin', 'AdminSidebar.tsx');
    expect(source).toContain("href: '/admin/train'");
    expect(source).toContain("href: '/admin/validate'");
    expect(source).toContain("label: '模型训练'");
    expect(source).toContain("label: '模型验证'");
    // 新图标必须在图标表里注册，否则渲染成空白
    const icons = sourceOf('app', 'admin', 'AdminIcons.tsx');
    expect(icons).toContain("| 'validate'");
    expect(icons).toContain('validate: (');
  });
});

describe('训练页与验证页的职责划分', () => {
  it('训练页源码里不再有验证内容（排行 / 逐期对比）', async () => {
    const source = sourceOf('app', 'admin', '(authed)', 'train', 'page.tsx');
    expect(source).not.toContain('getModelLeaderboard');
    expect(source).not.toContain('getIssueComparison');
    expect(source).not.toContain('模型版本排行');
    // 训练相关的内容还在
    expect(source).toContain('TrainPanel');
    expect(source).toContain('TrainPlanEditor');
    expect(source).toContain('ModelImportPanel');
  });

  it('验证页包含排行与逐期对比', async () => {
    const source = sourceOf('app', 'admin', '(authed)', 'validate', 'page.tsx');
    expect(source).toContain('getModelLeaderboard');
    expect(source).toContain('getIssueComparison');
    expect(source).toContain('模型版本排行');
    expect(source).toContain('逐期对比');
    // 预测设置也在验证页（生成号码分析 + 各版本实测）
    expect(source).toContain('PredictClient');
  });
});
