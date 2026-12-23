import { expect, it } from 'vitest';
import { createRace, getAIInput, isSpeedClass, stepRace, TRACK_IDS, type RaceState, type SpeedClass } from './index';

function advance(state: RaceState) {
  stepRace(state, [getAIInput(state, 0)]);
}

it('keeps the default state and trajectory identical for explicit 150cc', () => {
  const a = createRace(42, { karts: 1 });
  const b = createRace(42, { karts: 1, speedClass: '150cc' });
  for (let i = 0; i < 1200; i++) {
    advance(a);
    advance(b);
    expect(b).toStrictEqual(a);
  }
});

it('falls back to legacy physics for invalid classes', () => {
  for (const value of [undefined, null, 200, '250cc']) {
    expect(isSpeedClass(value)).toBe(false);
    expect(createRace(1, { speedClass: value as SpeedClass })).toStrictEqual(createRace(1));
  }
});

it('accelerates significantly faster at 200cc', () => {
  const speeds = (['150cc', '200cc'] as const).map(speedClass => {
    const state = createRace(42, { karts: 1, speedClass });
    for (let i = 0; i < 240; i++) advance(state);
    return state.karts[0]!.speed;
  });
  expect(speeds[1]).toBeGreaterThan(speeds[0]! * 1.2);
});

it.each(TRACK_IDS)('finishes %s at 200cc', trackId => {
  const state = createRace(42, { trackId, laps: 1, karts: 1, itemBoxes: false, speedClass: '200cc' });
  while (state.phase !== 'finished' && state.tick < 10800) advance(state);
  expect(state.karts[0]!.finishTime).not.toBeNull();
});
