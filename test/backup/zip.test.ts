import { describe, expect, it } from 'vitest';
import { createZip, readZip } from '../../src/lib/backup/zip';

describe('backup zip', () => {
  it('round-trips multiple entries and UTF-8 names', () => {
    const json = JSON.stringify({ hello: '彩票数据', value: 42 });
    const zip = createZip([
      { name: 'lottery-backup.json', data: Buffer.from(json, 'utf8') },
      { name: '说明.txt', data: '备份说明' },
    ]);

    const entries = readZip(zip);
    expect(entries).toHaveLength(2);
    expect(entries[0]!.name).toBe('lottery-backup.json');
    expect(entries[0]!.data.toString('utf8')).toBe(json);
    expect(entries[1]!.name).toBe('说明.txt');
    expect(entries[1]!.data.toString('utf8')).toBe('备份说明');
  });

  it('keeps incompressible data intact and supports empty files', () => {
    const bytes = Buffer.from([0xff, 0x00, 0xfe, 0x01]);
    const zip = createZip([
      { name: 'binary.bin', data: bytes },
      { name: 'empty.txt', data: '' },
    ]);
    const entries = readZip(zip);
    expect(entries[0]!.data.equals(bytes)).toBe(true);
    expect(entries[1]!.data.length).toBe(0);
  });

  it('rejects corrupted payloads via CRC check', () => {
    const zip = createZip([{ name: 'a.txt', data: 'abc' }]);
    // 破坏文件数据区（本地头 30 + 文件名 5 = 偏移 35）
    zip[35] = zip[35]! ^ 0xff;
    expect(() => readZip(zip)).toThrow(/CRC/);
  });

  it('rejects non-zip input', () => {
    expect(() => readZip(Buffer.from('not a zip file'))).toThrow(/ZIP/);
  });
});
