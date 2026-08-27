import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CONTENT_DIR = join(process.cwd(), 'content');

interface FaqItem { q: string; a: string; }
interface FaqContent { title: string; items: FaqItem[]; }

function parseFrontmatter<T>(raw: string): { data: T; body: string } {
  const match = raw.match(/^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/);
  if (!match) return { data: {} as T, body: raw };
  const yamlBlock = match[1]!;
  const body = match[2]!;
  // Minimal key:value parser for our flat frontmatter (no nested arrays/objects in YAML beyond what we use)
  const data: Record<string, unknown> = {};
  let currentKey: string | null = null;
  let currentArray: unknown[] | null = null;
  for (const line of yamlBlock.split('\n')) {
    if (line.startsWith('  - ')) {
      if (currentArray && currentKey) {
        const item: Record<string, string> = {};
        const inline = line.slice(4).trim();
        if (inline.includes(': ')) {
          const [k, v] = inline.split(': ', 2);
          item[k!.trim()] = v!.trim();
        }
        currentArray.push(item);
      }
    } else if (line.startsWith('    ')) {
      const trimmed = line.trim();
      if (currentArray && currentArray.length > 0) {
        const last = currentArray[currentArray.length - 1] as Record<string, string>;
        const [k, v] = trimmed.split(': ', 2);
        last[k!] = (last[k!] ?? '') + (last[k!] ? ' ' : '') + v!;
      }
    } else if (line.includes(':')) {
      const [k, v] = line.split(':', 2);
      const key = k!.trim();
      const value = v!.trim();
      if (value === '') {
        currentKey = key;
        currentArray = [];
        data[key] = currentArray;
      } else {
        currentKey = null;
        currentArray = null;
        data[key] = value;
      }
    }
  }
  return { data: data as T, body };
}

export function readContent<T>(filename: string): { data: T; body: string } {
  const raw = readFileSync(join(CONTENT_DIR, filename), 'utf8');
  return parseFrontmatter<T>(raw);
}

export function readFaq(): FaqContent {
  const { data } = readContent<FaqContent>('faq.md');
  return data;
}