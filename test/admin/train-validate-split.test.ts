// 后台「训练 / 设置 / 验证 / 迁移」四页的职责划分。
//
// 拆分的原因：/admin/train 一页里塞了训练卡片、训练预设、模型迁移、版本排行、
// 逐期对比 —— 训练的人要翻过预测表单才能看到训练卡片，想看「哪个模型更准」
// 的人又在一个叫「训练」的页面里找；而预设编辑器本身也挤得没法看。
//
// 现在：
//   · /admin/train          → 只做训练
//   · /admin/train-settings → 设置（默认参数、预设、后端状态）
//   · /admin/validate      → 预测设置与模型验证
//   · /admin/model-transfer → 模型迁移
import '../_lib/mock-client.js';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function sourceOf(...segments: string[]): string {
  return readFileSync(join(process.cwd(), ...segments), 'utf8');
}

describe('后台侧栏菜单', () => {
  it('模型相关有四个入口：训练 / 训练设置 / 验证 / 迁移', () => {
    // AdminSidebar 用了 usePathname（客户端 hook），SSR 渲染会抛错，
    // 所以这里按源码断言（与本仓库其他 UI 测试同一套路）。
    const source = sourceOf('app', 'admin', 'AdminSidebar.tsx');
    expect(source).toContain("href: '/admin/train'");
    expect(source).toContain("href: '/admin/train-settings'");
    expect(source).toContain("href: '/admin/validate'");
    expect(source).toContain("href: '/admin/model-transfer'");
    expect(source).toContain("label: '模型训练'");
    expect(source).toContain("label: '训练设置'");
    expect(source).toContain("label: '模型验证'");
    expect(source).toContain("label: '模型迁移'");
    // 新图标必须在图标表里注册，否则渲染成空白
    const icons = sourceOf('app', 'admin', 'AdminIcons.tsx');
    expect(icons).toContain("| 'validate'");
    expect(icons).toContain('validate: (');
  });
});

describe('训练 / 设置 / 验证 / 迁移的职责划分', () => {
  it('训练页只做训练：没有验证内容，也没有预设编辑与模型迁移', () => {
    const source = sourceOf('app', 'admin', '(authed)', 'train', 'page.tsx');
    expect(source).not.toContain('getModelLeaderboard');
    expect(source).not.toContain('getIssueComparison');
    expect(source).not.toContain('模型版本排行');
    expect(source).not.toContain('TrainPlanEditor');
    expect(source).not.toContain('ModelImportPanel');
    // 训练本身还在
    expect(source).toContain('TrainPanel');
    // 但要有指路
    expect(source).toContain('/admin/train-settings');
    expect(source).toContain('/admin/model-transfer');
    expect(source).toContain('/admin/validate');
  });

  it('验证页包含排行与逐期对比', () => {
    const source = sourceOf('app', 'admin', '(authed)', 'validate', 'page.tsx');
    expect(source).toContain('getModelLeaderboard');
    expect(source).toContain('getIssueComparison');
    expect(source).toContain('模型版本排行');
    expect(source).toContain('逐期对比');
    // 预测设置也在验证页（生成号码分析 + 各版本实测）
    expect(source).toContain('PredictClient');
  });

  it('训练设置页包含默认参数、预设编辑器与后端状态', () => {
    const source = sourceOf('app', 'admin', '(authed)', 'train-settings', 'page.tsx');
    expect(source).toContain('TrainDefaultsForm');
    expect(source).toContain('TrainPlanEditor');
    expect(source).toContain('getTrainConfig');
    expect(source).toContain('训练后端');
  });

  it('模型迁移页包含导入面板', () => {
    const source = sourceOf('app', 'admin', '(authed)', 'model-transfer', 'page.tsx');
    expect(source).toContain('ModelImportPanel');
  });
});

describe('预设编辑器的可读性（曾经很挤）', () => {
  const css = sourceOf('app', 'globals.css');

  it('复选框不能继承文本输入框的 220px 最小宽度', () => {
    // 这条规则以前对所有 input 生效 → 复选框被撑到 220px 宽，
    // 胶囊拉到近 300px、文字被挤成竖排（「双 色 球」），整页没法看。
    expect(css).toContain(".admin-filter-field input:not([type='checkbox']):not([type='radio'])");
    expect(css).not.toMatch(/\.admin-filter-field input \{ min-width: 220px; \}/);
  });

  it('胶囊不收缩、不换行（避免中文被逐字折行）', () => {
    expect(css).toMatch(/\.train-plan-day \{[^}]*flex: 0 0 auto;[^}]*white-space: nowrap;/s);
  });
});
