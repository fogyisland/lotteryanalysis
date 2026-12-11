// 帮助页（/help）与关于页（/about）—— SSR 渲染 + 内容不变量。
import { describe, it, expect } from 'vitest';
import { renderToString } from 'react-dom/server';
import {
  HELP_STEPS,
  HELP_MODULES,
  HELP_SECTIONS,
} from '../../src/lib/marketing/help';
import {
  ABOUT_FACTS,
  ABOUT_STACK,
  ABOUT_DATA,
  ABOUT_AUTHORS,
  ABOUT_CREDITS,
} from '../../src/lib/marketing/about';

describe('帮助页内容', () => {
  it('快速开始有 3 步，且每步都有标题与正文', () => {
    expect(HELP_STEPS).toHaveLength(3);
    for (const step of HELP_STEPS) {
      expect(step.title.length).toBeGreaterThan(0);
      expect(step.body.length).toBeGreaterThan(10);
    }
  });

  it('功能地图覆盖六大模块，链接都指向站内路径', () => {
    expect(HELP_MODULES.length).toBeGreaterThanOrEqual(6);
    for (const mod of HELP_MODULES) {
      expect(mod.href.startsWith('/')).toBe(true);
      expect(mod.title.length).toBeGreaterThan(0);
      expect(mod.desc.length).toBeGreaterThan(10);
    }
    // 模块 id 不重复
    expect(new Set(HELP_MODULES.map((m) => m.id)).size).toBe(HELP_MODULES.length);
  });

  it('使用指引覆盖看数据/跑预测/接 MCP/账号权限四块', () => {
    const ids = HELP_SECTIONS.map((s) => s.id);
    expect(ids).toContain('data-guide');
    expect(ids).toContain('predict-guide');
    expect(ids).toContain('mcp-guide');
    expect(ids).toContain('account-guide');
    for (const section of HELP_SECTIONS) {
      expect(section.entries.length).toBeGreaterThan(0);
    }
  });

  it('预测相关章节必须带免责说明', () => {
    const predict = HELP_SECTIONS.find((s) => s.id === 'predict-guide')!;
    const texts = predict.entries.map((e) => `${e.title}${e.body}`).join('');
    expect(texts).toContain('仅供数据分析与娱乐');
  });
});

describe('关于页内容', () => {
  it('基本信息齐全：定位、协议、仓库', () => {
    const labels = ABOUT_FACTS.map((f) => f.label);
    expect(labels).toContain('定位');
    expect(labels).toContain('协议');
    expect(labels).toContain('仓库');
  });

  it('技术栈、数据来源、作者与致谢都非空', () => {
    expect(ABOUT_STACK.length).toBeGreaterThanOrEqual(5);
    expect(ABOUT_DATA.length).toBeGreaterThanOrEqual(3);
    expect(ABOUT_AUTHORS.length).toBeGreaterThan(0);
    expect(ABOUT_CREDITS.length).toBeGreaterThan(0);
    for (const item of [...ABOUT_STACK, ...ABOUT_DATA.map((d) => ({ name: d.label, role: d.value }))]) {
      expect(item.name.length).toBeGreaterThan(0);
      expect(item.role.length).toBeGreaterThan(0);
    }
  });
});

describe('页面 SSR', () => {
  it('/help 渲染出快速开始、功能地图、使用指引与常见问题', async () => {
    const { default: Page } = await import('../../app/(marketing)/help/page');
    const html = renderToString(await Page());
    expect(html).toContain('快速开始');
    expect(html).toContain('功能地图');
    expect(html).toContain('使用指引');
    expect(html).toContain('常见问题');
    // FAQ 来自 content/faq.md（复用，不重复维护）
    expect(html).toContain('这是赌博网站吗？');
    // 每个功能模块的入口链接都在
    expect(html).toContain('/app/mcp');
    expect(html).toContain('/admin/backup');
  });

  it('/about 渲染出简介、技术栈、数据来源、作者与致谢', async () => {
    const { default: Page } = await import('../../app/(marketing)/about/page');
    const html = renderToString(await Page());
    expect(html).toContain('项目简介');
    expect(html).toContain('技术栈');
    expect(html).toContain('数据从哪来');
    expect(html).toContain('作者与致谢');
    // 作者：中文名 + GitHub 账号
    expect(html).toContain('徐鹏');
    expect(html).toContain('fogyisland');
    expect(html).toContain('Apache License 2.0');
    // 免责说明必须在
    expect(html).toContain('不涉及任何投注');
  });
});
