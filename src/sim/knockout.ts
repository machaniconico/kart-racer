import { getRank } from './laps';
import type { KartState, RaceState } from './types';

export const KNOCKOUT_LAPS = 7;

export interface KnockoutElimination {
  kartId: number;
  name: string;
  lap: number;
  rank: number;
  time: number;
}

export interface KnockoutState {
  alive: Set<number>;
  eliminated: KnockoutElimination[];
  latestEvent: KnockoutElimination | null;
  winnerId: number | null;
  finished: boolean;
}

export function createKnockoutState(karts: readonly KartState[]): KnockoutState {
  return {
    alive: new Set(karts.map(kart => kart.id)), eliminated: [], latestEvent: null,
    winnerId: karts.length === 1 ? karts[0]!.id : null, finished: karts.length <= 1,
  };
}

/** Reuse the race's finish-time, progress and id tie breaks. */
function survivors(ko: KnockoutState, state: RaceState): KartState[] {
  return state.karts.filter(kart => ko.alive.has(kart.id))
    .sort((a, b) => getRank(state, a.id) - getRank(state, b.id));
}

export function stepKnockout(ko: KnockoutState, state: RaceState, localKartId: number): KnockoutElimination | null {
  const lap = ko.eliminated.length + 1;
  if (ko.finished || lap > KNOCKOUT_LAPS) return null;
  let last: KartState | undefined;
  for (const kart of state.karts) {
    if (!ko.alive.has(kart.id) || kart.lap >= lap || kart.finishTime !== null) continue;
    if (last) return null; // At least two racers still short of the line.
    last = kart;
  }
  // Multiple racers may cross on the same simulation tick.
  last ??= survivors(ko, state).at(-1)!;
  const event = { kartId: last.id, name: last.name, lap, rank: ko.alive.size, time: state.time };
  ko.alive.delete(last.id);
  ko.eliminated.push(event);
  ko.latestEvent = event;
  if (ko.alive.size === 1) ko.winnerId = ko.alive.values().next().value!;
  ko.finished = last.id === localKartId || ko.alive.size <= 1;
  return event;
}

export function isDangerZone(ko: KnockoutState, state: RaceState, kartId: number): boolean {
  if (ko.finished || !ko.alive.has(kartId)) return false;
  const active = state.karts.filter(kart => ko.alive.has(kart.id));
  return getRank({ ...state, karts: active }, kartId) === active.length;
}

export function knockoutStandings(ko: KnockoutState, state: RaceState): KartState[] {
  const order = survivors(ko, state);
  for (let i = ko.eliminated.length - 1; i >= 0; i--) {
    const id = ko.eliminated[i]!.kartId;
    order.push(state.karts.find(kart => kart.id === id)!);
  }
  return order;
}
