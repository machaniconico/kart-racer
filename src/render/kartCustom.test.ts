import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadKartCustom, saveKartCustom } from '../storage';
import { DEFAULT_KART_CUSTOM, sanitizeKartCustom } from './kartCustom';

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
