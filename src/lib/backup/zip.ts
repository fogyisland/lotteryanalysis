import { deflateRawSync, inflateRawSync } from 'node:zlib';

/**
 * 极简 ZIP 读写实现（无第三方依赖）。
 *
 * 只覆盖本项目需要的场景：
 *  - 写入：UTF-8 文件名、store/deflate 两种方法、单层目录。
 *  - 读取：解析中央目录，支持 store(0)/deflate(8)，校验 CRC32。
 *  - 拒绝 ZIP64、加密、分卷等复杂特性，避免解析歧义。
 *
 * 备份包最多几十 MB，全部在内存中处理；超过上限由调用方先做大小检查。
 */

const SIG_LOCAL = 0x04034b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_EOCD = 0x06054b50;

const FLAG_UTF8 = 0x0800;
const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

const MAX_ENTRIES = 64;
/** 单个文件解压后上限，防止压缩炸弹（64MB 的 deflate 流可以膨胀到 GB 级）。 */
const MAX_ENTRY_BYTES = 256 * 1024 * 1024;
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    const byte = data[i] ?? 0;
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date: Date): { time: number; day: number } {
  const time =
    (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day =
    ((Math.max(date.getFullYear(), 1980) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

export interface ZipEntryInput {
  /** 归档内文件名，需使用 UTF-8 且不允许以 / 开头 */
  name: string;
  data: Uint8Array | string;
}

interface PreparedEntry {
  nameBytes: Buffer;
  method: number;
  crc: number;
  compressed: Buffer;
  originalSize: number;
  offset: number;
}

function toBuffer(data: Uint8Array | string): Buffer {
  return typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
}

/** 打包为 ZIP 字节流；小文件优先 deflate，压缩后反而变大时回退为 store。 */
export function createZip(entries: ZipEntryInput[], now: Date = new Date()): Buffer {
  if (entries.length === 0) throw new Error('zip: 至少需要一个文件');
  if (entries.length > MAX_ENTRIES) throw new Error(`zip: 文件数量超过上限 ${MAX_ENTRIES}`);

  const { time, day } = dosDateTime(now);
  const prepared: PreparedEntry[] = [];
  const chunks: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    if (!entry.name || entry.name.startsWith('/') || entry.name.includes('..')) {
      throw new Error(`zip: 非法文件名 "${entry.name}"`);
    }
    const nameBytes = Buffer.from(entry.name, 'utf8');
    const raw = toBuffer(entry.data);
    if (raw.length >= 0xffffffff) throw new Error('zip: 单个文件超过 4GB，暂不支持');

    const deflated = deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const compressed = useDeflate ? deflated : raw;
    const method = useDeflate ? METHOD_DEFLATE : METHOD_STORE;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(SIG_LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(FLAG_UTF8, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    chunks.push(local, nameBytes, compressed);
    prepared.push({
      nameBytes,
      method,
      crc: crc32(raw),
      compressed,
      originalSize: raw.length,
      offset,
    });
    offset += local.length + nameBytes.length + compressed.length;
  }

  const centralChunks: Buffer[] = [];
  let centralSize = 0;
  for (const entry of prepared) {
    const header = Buffer.alloc(46);
    header.writeUInt32LE(SIG_CENTRAL, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(FLAG_UTF8, 8);
    header.writeUInt16LE(entry.method, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(day, 14);
    header.writeUInt32LE(entry.crc, 16);
    header.writeUInt32LE(entry.compressed.length, 20);
    header.writeUInt32LE(entry.originalSize, 24);
    header.writeUInt16LE(entry.nameBytes.length, 28);
    header.writeUInt16LE(0, 30);
    header.writeUInt16LE(0, 32);
    header.writeUInt16LE(0, 34);
    header.writeUInt16LE(0, 36);
    header.writeUInt32LE(0, 38);
    header.writeUInt32LE(entry.offset, 42);

    centralChunks.push(header, entry.nameBytes);
    centralSize += header.length + entry.nameBytes.length;
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(SIG_EOCD, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(prepared.length, 8);
  eocd.writeUInt16LE(prepared.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...chunks, ...centralChunks, eocd]);
}

export interface ZipEntry {
  name: string;
  data: Buffer;
}

/** 解析 ZIP；遇到不支持的特性或损坏数据时抛出可读错误。 */
export function readZip(buffer: Buffer): ZipEntry[] {
  if (buffer.length < 22) throw new Error('zip: 文件过小，不是有效的 ZIP');

  let eocd = -1;
  const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('zip: 找不到中央目录（文件可能不完整）');

  const totalEntries = buffer.readUInt16LE(eocd + 10);
  const centralSize = buffer.readUInt32LE(eocd + 12);
  const centralOffset = buffer.readUInt32LE(eocd + 16);

  if (totalEntries === 0) throw new Error('zip: 归档为空');
  if (totalEntries > MAX_ENTRIES) throw new Error(`zip: 文件数量超过上限 ${MAX_ENTRIES}`);
  if (centralOffset + centralSize > buffer.length) throw new Error('zip: 中央目录越界');

  const entries: ZipEntry[] = [];
  let cursor = centralOffset;
  let totalBytes = 0;
  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buffer.length) throw new Error('zip: 中央目录条目被截断');
    if (buffer.readUInt32LE(cursor) !== SIG_CENTRAL) throw new Error('zip: 中央目录签名无效');

    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const crc = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const originalSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);

    if (flags & 0x1) throw new Error('zip: 不支持加密文件');
    if (compressedSize === 0xffffffff || originalSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('zip: 不支持 ZIP64');
    }
    if (method !== METHOD_STORE && method !== METHOD_DEFLATE) {
      throw new Error(`zip: 不支持的压缩方法 ${method}`);
    }
    if (originalSize > MAX_ENTRY_BYTES) throw new Error(`zip: 单个文件解压后超过 ${MAX_ENTRY_BYTES} 字节`);
    if (totalBytes + originalSize > MAX_TOTAL_BYTES) throw new Error('zip: 解压总大小超过上限');

    const nameStart = cursor + 46;
    if (nameStart + nameLength > buffer.length) throw new Error('zip: 文件名越界');
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString('utf8');
    cursor = nameStart + nameLength + extraLength + commentLength;

    if (localOffset + 30 > buffer.length) throw new Error('zip: 本地文件头越界');
    if (buffer.readUInt32LE(localOffset) !== SIG_LOCAL) throw new Error('zip: 本地文件头签名无效');
    const localNameLength = buffer.readUInt16LE(localOffset + 26);
    const localExtraLength = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) throw new Error('zip: 文件数据越界');

    const compressed = buffer.subarray(dataStart, dataEnd);
    const data = method === METHOD_DEFLATE
      ? inflateRawSync(compressed, { maxOutputLength: MAX_ENTRY_BYTES })
      : Buffer.from(compressed);
    if (data.length !== originalSize) throw new Error(`zip: 大小校验失败（${name}）`);
    if (crc32(data) !== crc) throw new Error(`zip: CRC 校验失败（${name}）`);

    totalBytes += data.length;
    entries.push({ name, data });
  }

  return entries;
}
