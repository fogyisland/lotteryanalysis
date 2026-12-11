// LICENSE —— Apache 2.0 官方文本（防误删 / 防截断）。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const LICENSE = readFileSync('LICENSE', 'utf8');

describe('LICENSE 文件', () => {
  it('是 Apache License 2.0 全文', () => {
    expect(LICENSE).toContain('Apache License');
    expect(LICENSE).toContain('Version 2.0, January 2004');
    expect(LICENSE).toContain('TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION');
    expect(LICENSE).toContain('1. Definitions.');
    expect(LICENSE).toContain('4. Redistribution.');
    expect(LICENSE).toContain('9. Accepting Warranty or Additional Liability.');
    expect(LICENSE).toContain('END OF TERMS AND CONDITIONS');
    expect(LICENSE).toContain('APPENDIX: How to apply the Apache License to your work.');
    expect(LICENSE).toContain('http://www.apache.org/licenses/LICENSE-2.0');
  });

  it('版权行填了真实持有人，占位符已替换', () => {
    expect(LICENSE).toContain('Copyright 2026 徐鹏');
    expect(LICENSE).not.toContain('[yyyy]');
    expect(LICENSE).not.toContain('[name of copyright owner]');
  });

  it('没有 BOM（部分工具会把 BOM 当正文）', () => {
    expect(LICENSE.charCodeAt(0)).not.toBe(0xfeff);
  });

  it('行数与官方文本一致（约 200 行，少于此说明被截断）', () => {
    const lines = LICENSE.split('\n').length;
    expect(lines).toBeGreaterThan(190);
    expect(lines).toBeLessThan(215);
  });
});
