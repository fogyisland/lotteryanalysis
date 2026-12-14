// test/auth/download-guard.test.ts
//
// 下载类 GET 的来源限制与附件头净化。
//
// 为什么值得单测：这两个函数是「导出/下载」这条路径上唯一的来源判断，
// 写反了要么把管理员正常下载挡在 403（点一下就失败），要么等于没做。
import { describe, expect, it } from 'vitest';
import {
  attachmentHeader, rejectCrossSiteDownload,
} from '../../src/lib/auth/download-guard';

function requestWith(headers: Record<string, string>): Request {
  return new Request('https://lottery.example.com/api/backup/export', { headers });
}

describe('rejectCrossSiteDownload', () => {
  it('来自别的站点（跨站点击）→ 403', async () => {
    const res = rejectCrossSiteDownload(requestWith({ 'sec-fetch-site': 'cross-site' }));
    expect(res).toBeDefined();
    expect(res!.status).toBe(403);
    expect(await res!.json()).toEqual({ ok: false, error: 'cross_site' });
  });

  it('同源下载（页面上的下载链接）→ 放行', () => {
    expect(rejectCrossSiteDownload(requestWith({ 'sec-fetch-site': 'same-origin' }))).toBeUndefined();
  });

  it('直接输入地址 / 从收藏夹打开（none）→ 放行', () => {
    expect(rejectCrossSiteDownload(requestWith({ 'sec-fetch-site': 'none' }))).toBeUndefined();
  });

  it('同站不同端口（same-site）→ 放行', () => {
    expect(rejectCrossSiteDownload(requestWith({ 'sec-fetch-site': 'same-site' }))).toBeUndefined();
  });

  it('客户端不发这个头（旧 Safari）→ 放行（真正的门是管理员会话）', () => {
    expect(rejectCrossSiteDownload(requestWith({}))).toBeUndefined();
  });
});

describe('attachmentHeader', () => {
  it('正常文件名原样保留', () => {
    expect(attachmentHeader('lottery-backup-20261214.zip'))
      .toBe('attachment; filename="lottery-backup-20261214.zip"');
  });

  it('引号与分号被清掉 —— 不能靠它们往响应头里追加参数', () => {
    expect(attachmentHeader('a"; filename*=UTF-8\'\'evil'))
      .toBe('attachment; filename="a___filename__UTF-8__evil"');
  });

  it('路径分隔符被清掉（附件名里不该出现目录）', () => {
    expect(attachmentHeader('../../etc/passwd')).toBe('attachment; filename="etc_passwd"');
  });

  it('空名 / 全是非法字符 → 用兜底名', () => {
    expect(attachmentHeader('', 'download.bin')).toBe('attachment; filename="download.bin"');
    expect(attachmentHeader('""""', 'download.bin')).toBe('attachment; filename="download.bin"');
  });

  it('超长名截到 120 字符', () => {
    const header = attachmentHeader(`${'a'.repeat(300)}.zip`);
    expect(header).toBe(`attachment; filename="${'a'.repeat(120)}"`);
  });
});
