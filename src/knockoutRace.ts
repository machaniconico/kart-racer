import { createKnockoutState, KNOCKOUT_LAPS, stepKnockout, type KnockoutState } from './sim/knockout';
import { createRace, NEUTRAL_INPUT, stepRace } from './sim/race';
import type { InputFrame, RaceOptions, RaceState } from './sim/types';

export function createKnockoutRace(seed: number, options: Pick<RaceOptions, 'trackId' | 'cpuLevel' | 'speedClass' | 'racers'>) {
  // Keep the shared 1–3 lap validator (including online and replay formats) intact.
  const state = createRace(seed, { ...options, karts: 8 });
  state.laps = KNOCKOUT_LAPS;
  return { state, ko: createKnockoutState(state.karts) };
}

export function stepKnockoutRace(ko: KnockoutState, state: RaceState, localId: number,
  sample: (race: RaceState, id: number) => InputFrame): void {
  if (ko.finished) return;
  // Physics and AI only see survivors. Retain the full id-indexed roster for snapshots and results.
  const roster = state.karts;
  state.karts = roster.filter(kart => ko.alive.has(kart.id));
  try {
    stepRace(state, roster.map(({ id }) => ko.alive.has(id) ? sample(state, id) : NEUTRAL_INPUT));
  } finally {
    state.karts = roster;
  }
  const out = stepKnockout(ko, state, localId);
  if (out) roster[out.kartId]!.speed = 0;
  // A leader can finish seven laps while others are still racing for an earlier cut.
  if (ko.finished) state.phase = 'finished';
  else if (state.phase === 'finished') state.phase = 'racing';
}
