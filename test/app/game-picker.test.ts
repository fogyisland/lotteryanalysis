// 「选彩种再预测」这条流程。
//
// 原来的问题：个人空间的「模型预测实验」快捷入口写死成双色球，
// 彩种子导航也只切「同一彩种的不同模块」—— 想预测别的彩种，
// 只能退回数据中心重新选一次彩种。
//
// 现在：
//   · 个人空间有「选择彩种开始预测」网格（8 个彩种，点哪个进哪个的模型实验）；
//   · 彩种子导航带「彩种」切换器，换彩种时**停留在同一个模块**。
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function sourceOf(...segments: string[]): string {
  return readFileSync(join(process.cwd(), ...segments), 'utf8');
}

describe('个人空间：选择彩种开始预测', () => {
  const source = sourceOf('app', 'app', 'page.tsx');

  it('有一个彩种选择网格，点哪个进哪个彩种的模型实验', () => {
    expect(source).toContain('选择彩种开始预测');
    expect(source).toContain('game-picker');
    expect(source).toContain('/app/games/${meta.code}/predict');
  });
});

describe('彩种子导航的彩种切换器', () => {
  const source = sourceOf('app', 'app', 'games', '[code]', 'GameSubNav.tsx');

  it('有下拉选择器，列出全部彩种', () => {
    expect(source).toContain('game-subnav-switch');
    expect(source).toContain('<select');
    expect(source).toContain('GAMES.map');
  });

  it('换彩种时保留当前模块（模型实验 → 另一个彩种的模型实验）', () => {
    // modulePath = pathname 去掉当前彩种前缀剩下的那段（'/predict'、'/numbers'…）
    expect(source).toContain('modulePath');
    expect(source).toContain('router.push(`/app/games/${nextCode}${modulePath}`)');
  });
});
