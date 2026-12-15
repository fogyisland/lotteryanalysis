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

  it('两个发到服务器执行的 shell 脚本都是 LF（CRLF 会让 bash 直接罢工）', () => {
    // 本机 core.autocrlf=true，没有 .gitattributes 的话 checkout 会把 LF 写成 CRLF
    const systemd = readFileSync(join(process.cwd(), 'scripts', 'install-systemd.sh'), 'utf8');
    expect(systemd).not.toMatch(/\r\n/);
    expect(script).not.toMatch(/\r\n/);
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

describe('部署自检脚本（verify-standalone.sh）', () => {
  const verifyScript = readFileSync(
    join(process.cwd(), 'scripts', 'verify-standalone.sh'),
    'utf8',
  );

  it('行尾是 LF（CRLF 会让服务器上的 bash 直接罢工）', () => {
    expect(verifyScript).not.toMatch(/\r\n/);
  });

  it('检查 static 是否拷进 standalone —— 漏了就是整站 ChunkLoadError', () => {
    expect(verifyScript).toContain('.next/standalone/.next/static');
    expect(verifyScript).toContain('cp -r');
  });

  it('核对 BUILD_ID 是否与本次 build 一致（防止拷了上一次的 static）', () => {
    expect(verifyScript).toContain('BUILD_ID');
  });

  it('直接请求一个线上 chunk，验证真的能取到（200）', () => {
    expect(verifyScript).toContain('/_next/static/chunks/');
    expect(verifyScript).toContain('200');
  });
});

describe('部署脚本（deploy.sh）', () => {
  const deployScript = readFileSync(join(process.cwd(), 'scripts', 'deploy.sh'), 'utf8');

  it('行尾是 LF', () => {
    expect(deployScript).not.toMatch(/\r\n/);
  });

  it('固定顺序：构建 → 拷 static → 自检 → 重启 → 复检', () => {
    const build = deployScript.indexOf('npm run build');
    const copyStatic = deployScript.indexOf('cp -r "$APP_DIR/.next/static"');
    const verify = deployScript.indexOf('verify-standalone.sh');
    // 回滚函数里也有一次 systemctl start，取最后一次（正常路径上的重启）
    const restart = deployScript.lastIndexOf('systemctl start "$SERVICE"');
    expect(build).toBeGreaterThan(-1);
    expect(copyStatic).toBeGreaterThan(build);
    expect(verify).toBeGreaterThan(copyStatic);
    expect(restart).toBeGreaterThan(verify);
  });

  it('构建前备份 .next，失败自动回滚', () => {
    expect(deployScript).toContain('.next.prev');
    expect(deployScript).toContain('rollback');
  });

  it('提醒纯 JS 后端要放行训练开关', () => {
    expect(deployScript).toContain('LOTTERY_ALLOW_SLOW_TRAINING');
  });
});
