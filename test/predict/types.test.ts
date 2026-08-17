import { describe, expect, it } from 'vitest';
import { GAME_META } from '../../src/lib/predict/game-meta';

describe('GAME_META', () => {
  it('ssq mainMax is 33 and mainPick is 6', () => {
    expect(GAME_META.ssq.mainMax).toBe(33);
    expect(GAME_META.ssq.mainPick).toBe(6);
  });

  it('all digit games marked baguaApplicable', () => {
    expect(GAME_META['3d'].baguaApplicable).toBe(true);
    expect(GAME_META.pl5.baguaApplicable).toBe(true);
  });

  it('kl8 has no rule ranges', () => {
    expect(GAME_META.kl8.ruleRanges).toBeNull();
  });
});