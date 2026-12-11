import { describe, expect, it } from 'vitest';
import {
  KART_CLASS_LABELS, kartClassBarsHtml, kartClassOptions, medalBadgeSvg, statBarPercent, trophyBadgeSvg,
} from './badges';

describe('statBarPercent', () => {
  it('maps multipliers monotonically into [8, 100]', () => {
    expect(statBarPercent(0.9)).toBe(8);
    expect(statBarPercent(1.15)).toBe(100);
    expect(statBarPercent(0.5)).toBe(8);
    expect(statBarPercent(9)).toBe(100);
    expect(statBarPercent(0.93)).toBeLessThan(statBarPercent(1));
    expect(statBarPercent(1)).toBeLessThan(statBarPercent(1.12));
  });

  it('treats NaN and infinities safely', () => {
    expect(statBarPercent(Number.NaN)).toBe(statBarPercent(1));
    expect(statBarPercent(Infinity)).toBe(statBarPercent(1));
    expect(statBarPercent(-Infinity)).toBe(statBarPercent(1));
  });
});

describe('kart class markup', () => {
  it('renders four radios in order with balanced checked', () => {
    expect([...kartClassOptions.matchAll(/value="([^"]*)"/g)].map(m => m[1])).toEqual(['balanced', 'speed', 'accel', 'handling']);
    expect([...kartClassOptions.matchAll(/aria-label="([^"]*)"/g)].map(m => m[1])).toEqual(['バランス', 'スピード', '加速', 'ハンドリング']);
    expect(kartClassOptions.match(/ checked/g)).toHaveLength(1);
    expect(kartClassOptions).toMatch(/value="balanced"[^>]* checked/);
    expect(Object.keys(KART_CLASS_LABELS)).toHaveLength(4);
  });

  it('renders four bars whose widths differ per class', () => {
    const widths = (html: string) => [...html.matchAll(/width:(\d+)%/g)].map(m => Number(m[1]));
    expect(widths(kartClassBarsHtml('balanced'))).toHaveLength(4);
    expect(kartClassBarsHtml('speed')).toContain('data-stat="topSpeed"');
    expect(widths(kartClassBarsHtml('speed'))[0]).toBeGreaterThan(widths(kartClassBarsHtml('balanced'))[0]!);
    expect(widths(kartClassBarsHtml('handling'))[2]).toBeGreaterThan(widths(kartClassBarsHtml('balanced'))[2]!);
    expect(widths(kartClassBarsHtml('bogus' as never))).toEqual(widths(kartClassBarsHtml('balanced')));
  });
});

describe('svg badges', () => {
  it('uses distinct metal colours per rank and medal, with no external references', () => {
    const trophies = [1, 2, 3].map(rank => trophyBadgeSvg(rank as 1 | 2 | 3));
    const medals = (['gold', 'silver', 'bronze'] as const).map(medalBadgeSvg);
    expect(new Set(trophies).size).toBe(3);
    expect(new Set(medals).size).toBe(3);
    for (const svg of [...trophies, ...medals]) {
      expect(svg.startsWith('<svg')).toBe(true);
      expect(svg).toContain('aria-hidden="true"');
      expect(svg).not.toMatch(/https?:|<image|href=/);
    }
    expect(trophies[0]).toContain('#ffd23f');
  });
});
