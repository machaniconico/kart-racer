import { describe, expect, it } from 'vitest';
import { createKnockoutRace, stepKnockoutRace } from '../knockoutRace';
import { createRace, NEUTRAL_INPUT } from './race';
import { createKnockoutState, isDangerZone, KNOCKOUT_LAPS, knockoutStandings, stepKnockout } from './knockout';

describe('knockout', () => {
  it('waits for all but one survivor each lap, records each cut once and crowns the last racer', () => {
    const { ko, state } = createKnockoutRace(7, {});
    expect(state.laps).toBe(7);
    expect(ko.alive.size).toBe(8);
    expect(ko.latestEvent).toBeNull();
    const order = [0, 4, 1, 7, 5, 3, 6, 2];
    for (let lap = 1; lap <= KNOCKOUT_LAPS; lap++) {
      const rank = 9 - lap;
      const id = order[rank - 1];
      state.time = 45 * lap;
      for (const survivor of order.slice(0, rank - 2)) state.karts[survivor].lap = lap;
      expect(stepKnockout(ko, state, 0)).toBeNull();
      state.karts[order[rank - 2]].lap = lap;
      const event = stepKnockout(ko, state, 0);
      expect(event).toEqual({ kartId: id, name: state.karts[id].name, lap, time: state.time, rank });
      expect(ko.latestEvent).toBe(event);
      expect(ko.eliminated).toHaveLength(lap);
      expect(ko.alive.has(id)).toBe(false);
      expect(ko.finished).toBe(lap === 7);
      expect(ko.winnerId).toBe(lap === 7 ? 0 : null);
      expect(stepKnockout(ko, state, 0)).toBeNull();
      expect(knockoutStandings(ko, state).slice(rank - 1).map(k => k.id)).toEqual(order.slice(rank - 1));
    }
    expect(ko.alive).toEqual(new Set([0]));
    expect(isDangerZone(ko, state, 0)).toBe(false);
    expect(knockoutStandings(ko, state).map(k => k.id)).toEqual(order);
    expect(ko.eliminated.map(event => event.rank)).toEqual([8, 7, 6, 5, 4, 3, 2]);
  });

  it('ends immediately on a local loss, without assigning a winner among multiple survivors', () => {
    const { state, ko } = createKnockoutRace(9, {});
    for (const kart of state.karts) kart.lap = kart.id === 7 ? 0 : 1;
    stepKnockout(ko, state, 4);
    for (const kart of state.karts) if (kart.id !== 4) kart.lap = 2;
    expect(stepKnockout(ko, state, 4)).toMatchObject({ kartId: 4, lap: 2, rank: 7 });
    expect(ko.finished).toBe(true);
    expect(ko.winnerId).toBeNull();
    state.karts.forEach(k => k.lap = 7);
    expect(stepKnockout(ko, state, 4)).toBeNull();
    expect(knockoutStandings(ko, state).slice(-2).map(k => k.id)).toEqual([4, 7]);
  });

  it('tracks changing danger by progress, ignoring previous losses and resolving simultaneous crossings by id', () => {
    const state = createRace(1, { karts: 3 });
    const ko = createKnockoutState(state.karts);
    for (const kart of state.karts) Object.assign(kart, { lap: 1, startedLap: true, lapProgress: 1 });
    expect(isDangerZone(ko, state, 2)).toBe(true);
    expect(stepKnockout(ko, state, 0)?.kartId).toBe(2);
    expect(isDangerZone(ko, state, 2)).toBe(false);
    expect(isDangerZone(ko, state, 1)).toBe(true);
    state.karts[1].lapProgress++;
    expect(isDangerZone(ko, state, 0)).toBe(true);
    expect(knockoutStandings(ko, state).map(k => k.id)).toEqual([1, 0, 2]);
    state.karts[1].finishTime = 80;
    expect(stepKnockout(ko, state, 0)?.kartId).toBe(0);
    expect(ko.winnerId).toBe(1);
    expect(ko.finished).toBe(true);
  });

  it('uses finish times when both finalists have finished on the same update', () => {
    const state = createRace(1, { karts: 2 });
    const ko = createKnockoutState(state.karts);
    state.karts[0].finishTime = 81;
    state.karts[1].finishTime = 80;
    expect(stepKnockout(ko, state, 0)?.kartId).toBe(0);
    expect(ko.winnerId).toBe(1);
  });

  it('stops eliminated karts and excludes them from AI, collision and pickup processing while retaining roster slots', () => {
    const { state, ko } = createKnockoutRace(1, {});
    state.phase = 'racing';
    const out = state.karts[3];
    out.speed = 12;
    for (const kart of state.karts) if (kart !== out) kart.lap = 1;
    stepKnockoutRace(ko, state, 0, () => NEUTRAL_INPUT);
    expect(out.speed).toBe(0);
    Object.assign(out, { x: state.karts[0].x, z: state.karts[0].z });
    const parked = structuredClone(out);
    const sampled: number[] = [];
    stepKnockoutRace(ko, state, 0, (active, id) => {
      expect(active.karts).not.toContain(out);
      sampled.push(id);
      return NEUTRAL_INPUT;
    });
    expect(sampled).toEqual([0, 1, 2, 4, 5, 6, 7]);
    expect(state.karts[3]).toEqual(parked);
    expect(state.karts).toHaveLength(8);
    for (const kart of state.karts.slice(1)) kart.lap = 2;
    stepKnockoutRace(ko, state, 0, () => NEUTRAL_INPUT);
    expect(state.phase).toBe('finished');
    expect(ko.latestEvent?.kartId).toBe(0);
  });
});
