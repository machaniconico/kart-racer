import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadKartCustom, saveKartCustom } from '../storage';
import { DEFAULT_KART_CUSTOM, KART_COLOR_PRESETS, KART_RIM_PRESETS, sanitizeKartCustom } from './kartCustom';

const custom = { color: 0x2f88ff, number: 99, rimColor: 0x4ceeff };

describe('kart customization', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([0, 100, NaN, Infinity, 1.5, '42', null, false])('rejects number %s independently', number => {
    expect(sanitizeKartCustom({ ...custom, number })).toEqual({ ...custom, number: 1 });
  });

  it('accepts both endpoints and rejects invalid palettes and payloads', () => {
    for (const number of [1, 99]) {
      expect(sanitizeKartCustom({ color: 0xffffff, rimColor: NaN, number })).toEqual({ ...DEFAULT_KART_CUSTOM, number });
    }
    for (const raw of [undefined, null, 'invalid', [], { color: Infinity, rimColor: '0x4ceeff' }]) {
      expect(sanitizeKartCustom(raw)).toEqual(DEFAULT_KART_CUSTOM);
    }
  });

  it('preserves the legacy palette order and accepts every body and rim combination', () => {
    const body = KART_COLOR_PRESETS.map(p => p.hex);
    const rims = KART_RIM_PRESETS.map(p => p.hex);
    expect(body).toEqual([0xffbf38, 0xe83b3b, 0x2f88ff, 0x28c780, 0xff4fa3, 0x8c5bff, 0xeef2f7, 0xff7326,
      0x24e5d2, 0x1f3c88, 0xff6b6b, 0x232933]);
    expect(rims).toEqual([0xfdb75a, 0xd9e3ed, 0xff4252, 0x4ceeff, 0x2a303a, 0x34e89e, 0xff5ca8, 0xff8c2b]);
    for (const color of body) for (const rimColor of rims) {
      const saved = { color, rimColor, number: 42 };
      expect(sanitizeKartCustom(saved)).toEqual(saved);
    }
  });

  it('round trips, sanitizes writes and tolerates corrupt JSON', () => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: data.get.bind(data), setItem: data.set.bind(data) });
    const key = 'pocket-circuit.kart-custom.v1';
    data.set(key, '{');
    expect(loadKartCustom()).toEqual(DEFAULT_KART_CUSTOM);
    saveKartCustom(custom);
    expect(loadKartCustom()).toEqual(custom);
    saveKartCustom({ ...custom, number: 100 });
    expect(JSON.parse(data.get(key)!)).toEqual({ ...custom, number: 1 });
  });

  it('tolerates unavailable storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(() => saveKartCustom(custom)).not.toThrow();
    expect(loadKartCustom()).toEqual(DEFAULT_KART_CUSTOM);
  });
});
