import { expect, it } from 'vitest';
import { MAX_GHOST_TICKS } from '../ghost/record';
import { createRace, getAIInput, NEUTRAL_INPUT, stepRace } from '../sim';
import { ReplayPlayer, ReplayRecorder } from './replay';

const options = { seed: 42, trackId: 'meadow', laps: 1, karts: 8, cpuLevel: 'normal', itemBoxes: true, autoRun: true } as const;

it('replays the complete race including all eight poses, items and finish times', () => {
  const live = createRace(options.seed, options);
  const recorder = new ReplayRecorder(options);
  while (live.phase !== 'finished' && live.tick < MAX_GHOST_TICKS) {
    const inputs = live.karts.map(kart => getAIInput(live, kart.id));
    inputs[0] = recorder.push(inputs[0]);
    stepRace(live, inputs);
  }
  expect(live.phase).toBe('finished');
  expect(live.karts).toHaveLength(8);
  const player = new ReplayPlayer(recorder.finish());
  while (!player.finished) player.step();
  player.step();
  expect(player.state).toEqual(live);
  player.seek(310);
  player.seek(Infinity);
  expect(player.state).toEqual(live);
});

it('seeks across checkpoints in either direction and clamps at both ends', () => {
  const recorder = new ReplayRecorder({ ...options, karts: 1, itemBoxes: false, autoRun: false });
  for (let i = 0; i < 740; i++) recorder.push({ ...NEUTRAL_INPUT, steer: 0.5, throttle: 1 });
  const data = recorder.finish();
  expect(data.frames[0].steer).toBe(64 / 127);
  const player = new ReplayPlayer(data);
  for (const tick of [670, 365, 313, 520, 20, -3, 900]) {
    player.seek(tick);
    const expected = new ReplayPlayer(data);
    const target = Math.max(0, Math.min(740, tick));
    for (let i = 0; i < target; i++) expected.step();
    expect(player.currentTick).toBe(target);
    expect(player.state).toEqual(expected.state);
    expect(player.finished).toBe(target === 740);
  }
});

it('caps recording at the ghost limit', () => {
  const recorder = new ReplayRecorder(options);
  for (let i = 0; i <= MAX_GHOST_TICKS; i++) recorder.push(NEUTRAL_INPUT);
  expect(recorder.finish().frames).toHaveLength(MAX_GHOST_TICKS);
});

it('seeks a mirrored 200cc replay without flipping recorded simulation inputs twice', () => {
  const settings = { ...options, speedClass: '200cc', mirrored: true, karts: 1 } as const;
  const live = createRace(settings.seed, settings);
  const recorder = new ReplayRecorder(settings);
  for (let i = 0; i < 700; i++) stepRace(live, [recorder.push(getAIInput(live, 0))]);
  const data = recorder.finish();
  expect(data.mirrored).toBe(true);
  const player = new ReplayPlayer(data);
  player.seek(700);
  player.seek(10);
  player.seek(700);
  expect(player.state).toStrictEqual(live);
});
