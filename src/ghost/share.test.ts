import { expect, it } from 'vitest';
import { KART_CLASSES } from '../sim/kartClasses';
import { getTrack } from '../sim/tracks';
import { encodeFrames } from './codec';
import { CHECKPOINT_INTERVAL, GHOST_FORMAT, MAX_GHOST_TICKS, type GhostRecord } from './record';
import { buildGhostShareUrl, decodeGhostShareCode, encodeGhostShareCode, MAX_SHARE_LENGTH, preferGhostCode } from './share';

const record: GhostRecord = {
  format: GHOST_FORMAT, trackId: 'meadow', layout: getTrack('meadow').def.layoutVersion ?? 1,
  laps: 1, seed: 5, time: 22, lapTimes: [22], ticks: 1, checkpoints: [],
  frames: encodeFrames([{ steer: 1, throttle: 1, brake: false, drift: true, useItem: false }]),
};

it.each(KART_CLASSES)('round trips %s with Unicode', kartClass => {
  const data = { ...record, kartClass };
  const label = '友達🏎'.repeat(5) + '星';
  const code = encodeGhostShareCode(data, label + '余');
  expect(code).toMatch(/^KC1:[\w-]+$/);
  expect(decodeGhostShareCode(code)).toEqual({ record: data, label });
});

it('handles legacy class omission, URLs, encoded query values and the link limit', () => {
  const url = buildGhostShareUrl('https://example.org/kart/?perf=1#x', record);
  expect(url).toContain('/kart/?ghost=KC1:');
  for (const input of [url, '?ghost=' + encodeURIComponent(encodeGhostShareCode(record))]) {
    expect(decodeGhostShareCode(input)).toEqual({ record, label: '' });
  }
  expect(preferGhostCode(url.padEnd(2000))).toBe(false);
  expect(preferGhostCode(url.padEnd(2001))).toBe(true);
});

it('accepts ten laps in the wire format', () => {
  const data = { ...record, laps: 10, lapTimes: Array(10).fill(2) };
  expect(decodeGhostShareCode(encodeGhostShareCode(data))).toEqual({ record: data, label: '' });
});

it('round trips three minutes of analog steering that changes every tick', () => {
  const ticks = 10_800;
  const frames = encodeFrames(Array.from({ length: ticks }, (_, tick) => ({
    steer: ((tick % 255) - 127) / 127, throttle: 0.8, brake: false, drift: false, useItem: false,
  })));
  const checkpoints = Array.from({ length: ticks / CHECKPOINT_INTERVAL + 1 }, (_, i) => ({
    tick: i * CHECKPOINT_INTERVAL, distance: i * 120,
  }));
  const data = { ...record, ticks, frames, checkpoints, laps: 3, time: 180, lapTimes: [60, 60, 60] };
  const code = encodeGhostShareCode(data);
  expect(code.length).toBeLessThanOrEqual(MAX_SHARE_LENGTH);
  expect(decodeGhostShareCode(code)).toEqual({ record: data, label: '' });
});

it('accepts spaces and line breaks in codes and URL query values', () => {
  const code = encodeGhostShareCode(record);
  const wrapped = ` \t${code.slice(0, 12)}\r\n ${code.slice(12, 24)}\t${code.slice(24)}\n`;
  for (const input of [wrapped, `https://example.org/kart/?ghost=${wrapped}`, `?ghost=${encodeURIComponent(wrapped)}`]) {
    expect(decodeGhostShareCode(input)).toEqual({ record, label: '' });
  }
});

it('strips bidi controls from labels on export and when importing legacy codes', () => {
  const label = 'a\u061C\u200E\u200Fb\u202A\u202B\u202C\u202D\u202Ec\u2066\u2067\u2068\u2069d';
  expect(decodeGhostShareCode(encodeGhostShareCode(record, label + 'e'.repeat(12)))).toEqual({
    record, label: 'abcd' + 'e'.repeat(12),
  });
  const json = JSON.stringify({ record, label });
  const bytes = new TextEncoder().encode(json);
  const legacy = btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  expect(decodeGhostShareCode(`KC1:${legacy}`)).toEqual({ record, label: 'abcd' });
});

it.each([
  { format: 0 }, { trackId: 'unknown' }, { layout: record.layout + 1 }, { laps: 0 }, { laps: 1.1 },
  { laps: 11, lapTimes: Array(11).fill(2) }, { ticks: 0, frames: '' }, { ticks: 2 }, { ticks: -1 },
  { ticks: MAX_GHOST_TICKS + 1 }, { time: Infinity }, { time: 0 }, { kartClass: 'bad' },
  { frames: 'AAAA' }, { frames: '!' }, { lapTimes: [] }, { checkpoints: [null] }, { seed: 1.2 },
])('rejects malformed record %#', patch => {
  expect(decodeGhostShareCode(encodeGhostShareCode({ ...record, ...patch } as GhostRecord))).toHaveProperty('error');
});

it('rejects non-JSON, missing prefix, corrupt Base64 and oversized inputs without throwing', () => {
  const code = encodeGhostShareCode(record);
  for (const input of ['', 'KC1:eA', 'KC1:_w', 'KC1:***', code.slice(4), code.slice(0, -2), code.padEnd(65537)]) {
    expect(decodeGhostShareCode(input)).toHaveProperty('error');
  }
});
