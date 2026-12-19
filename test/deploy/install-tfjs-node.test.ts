// test/deploy/install-tfjs-node.test.ts
//
// scripts/install-tfjs-node.sh 是**发到服务器上执行**的原生后端安装脚本。
// 它有两个容易被忽略、但会直接让服务器上失败的点：
//   · **行尾必须是 LF** —— CRLF 会让 bash 在 shebang 后报 `bad interpreter`，
//     脚本整体跑不起来（而且失败信息很不直观）；
//   · **探针必须补 util.isNullOrUndefined** —— tfjs-node 4.20–4.23 的发布
//     产物把 tfjs-core 的 util 当成了 Node 内置 util，不补的话 `tf.eye(2)`
//     直接 TypeError，探针会**误报「原生后端不可用」**（实测复现）。
//
// 这个测试把这两点钉住，顺带保证下载地址与目录结构没被改坏。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCRIPT_PATH = join(process.cwd(), 'scripts', 'install-tfjs-node.sh');
const script = readFileSync(SCRIPT_PATH, 'utf8');

describe('原生后端安装脚本（发到服务器执行）', () => {
  it('行尾是 LF，不是 CRLF', () => {
    expect(script).not.toMatch(/\r\n/);
    expect(script.includes('\n')).toBe(true);
  });

  it('下载的是 tfjs-node 4.22 对应的两个文件（动态库 + N-API addon）', () => {
    // libtensorflow：CPU / linux / x86_64 / 2.9.1
    expect(script).toContain('libtensorflow-cpu-linux-x86_64-${LIBTENSORFLOW_VERSION}.tar.gz');
    // addon：napi-v8 / 4.22.0 / CPU-linux-4.22.0.tar.gz
    expect(script).toContain('napi-v${NAPI_VERSION}/${TFJS_NODE_VERSION}/CPU-linux-${TFJS_NODE_VERSION}.tar.gz');
  });

  it('摆放路径与 tfjs-node 的加载约定一致', () => {
    // addon 的 RPATH 是 $ORIGIN/../../deps/lib —— 动态库必须放在 deps/lib 下
    expect(script).toContain('deps/lib');
    expect(script).toContain('lib/napi-v${NAPI_VERSION}');
    // 解包出来的符号链接要解成真实文件（跨机拷贝后链接会失效）
    expect(script).toContain('cp -L');
  });

  it('探针补了 util.isNullOrUndefined（否则会误报不可用）', () => {
    expect(script).toContain('isNullOrUndefined');
    expect(script).toContain('util');
  });

  it('提供镜像 / 代理 / 本地包三种下载通道', () => {
    expect(script).toContain('TFJS_NODE_MIRROR');
    expect(script).toContain('TFJS_NODE_PROXY');
    expect(script).toContain('TFJS_NODE_LIB_TARBALL');
    expect(script).toContain('TFJS_NODE_ADDON_TARBALL');
  });

  it('装包时不跑包自带脚本（它的下载失败是静默的），也不改 lock 文件', () => {
    expect(script).toContain('--ignore-scripts');
    expect(script).toContain('--no-save');
  });
});

describe('构建产物形态（标准 next start，不启用 standalone）', () => {
  const nextConfig = readFileSync(join(process.cwd(), 'next.config.ts'), 'utf8');
  const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  };

  it('next.config.ts 不再启用 output: standalone', () => {
    // 宝塔面板用 `npm run start`（next start）拉起进程，standalone 产物用不上；
    // 留着只会让每次 build 多生成一份约 280MB 的 .next/standalone/node_modules，
    // 并且引出「必须把 .next/static 拷进 standalone」这类本不存在的部署步骤。
    expect(nextConfig).not.toMatch(/output:\s*['"]standalone['"]/);
  });

  it('package.json 的 start 是 next start（宝塔的启动命令）', () => {
    expect(pkg.scripts.start).toContain('next start');
  });
});
