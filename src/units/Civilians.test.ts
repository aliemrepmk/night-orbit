import { describe, expect, it } from 'vitest';
import { EventBus } from '../core/EventBus';
import type { GameEvents } from '../core/events';
import { createRng } from '../core/rng';
import { MAP } from '../world/MapData';
import { Civilians, doorOf, villageDoors } from './Civilians';
import { UnitManager } from './UnitManager';
import { INFANTRY } from './unitDefs';

const cfg = {
  count: 4,
  emergeEvery: 1,
  walkSpeed: 1.3,
  runSpeed: 4.2,
  panicRadius: 90,
  enemyRadius: 45,
  quietSeconds: 25,
  walkReach: 140,
  doorReach: 1.5,
  stuckSeconds: 5,
  failAt: 3,
};
// A row of doors 30 m apart on open ground.
const DOORS = [0, 30, 60, 90, 120].map((x) => ({ x, z: 0 }));
const route = [
  { x: 2000, z: 2000 },
  { x: 2010, z: 2000 },
];

function setup() {
  const units = new UnitManager(() => 0, new EventBus<GameEvents>(), createRng(1), route);
  const civ = new Civilians(units, DOORS, createRng(2), cfg);
  const step = (s: number) => {
    for (let t = 0; t < s; t += 1 / 30) {
      civ.update(1 / 30);
      units.update(1 / 30);
    }
  };
  return { units, civ, step };
}

describe('Civilians (M11 Phase D)', () => {
  it('every village house gives a door just outside its walls; the clinic is not one', () => {
    const doors = villageDoors(MAP.buildings);
    expect(doors.length).toBeGreaterThan(20);
    const b = {
      id: 'h',
      kind: 'house' as const,
      pos: [10, 20] as const,
      rot: 0,
      size: [8, 6] as const,
    };
    expect(doorOf(b)).toEqual({ x: 10, z: 24.5 });
    const clinic = MAP.buildings.find((x) => x.protected && x.kind === 'house');
    if (clinic) {
      const d = doorOf(clinic);
      expect(doors.some((x) => x.x === d.x && x.z === d.z)).toBe(false);
    }
  });

  it('starts indoors, then steps out one at a time up to the count', () => {
    const { units, civ, step } = setup();
    expect(civ.out).toBe(0);
    expect(units.civilians.every((c) => c.side === 'civilian')).toBe(true);
    step(1.5);
    expect(civ.out).toBeGreaterThanOrEqual(1);
    step(4);
    expect(civ.out).toBe(4);
  });

  it('walks to another door and goes inside (the slot comes free again)', () => {
    const { civ, step } = setup();
    step(0.1);
    expect(civ.out).toBe(1);
    // ≤ 140 m at 1.3 m/s: inside within ~110 s; more step out meanwhile, so watch one slot.
    let wentIn = false;
    const first = [...civ.alive()][0];
    for (let i = 0; i < 4000 && !wentIn; i++) {
      step(1 / 30);
      wentIn = !first.alive && first.sinceDeath === Infinity;
    }
    expect(wentIn).toBe(true);
  });

  it('a shell nearby sends them running indoors, and nobody steps out near it for a while', () => {
    const { civ, step } = setup();
    step(5);
    expect(civ.out).toBe(4);
    civ.scare(60, 0);
    step(12); // running 4.2 m/s, doors 30 m apart: everyone is in well before this
    expect(civ.out).toBe(0);
    step(10); // 22 s: the doors near the shell are still shut (25 s)
    expect(civ.out).toBe(0);
    step(10); // after the quiet time they come back out
    expect(civ.out).toBeGreaterThan(0);
  });

  it('an enemy in the street is a scare too: nobody walks up to it', () => {
    const { units, civ } = setup();
    units.spawnEnemy(INFANTRY.mortar, 60, 5); // a mortar crew stays put
    let closest = Infinity;
    for (let t = 0; t < 60; t += 1 / 30) {
      civ.update(1 / 30);
      units.update(1 / 30);
      for (const c of civ.alive())
        closest = Math.min(closest, Math.hypot(c.position.x - 60, c.position.z - 5));
    }
    // They turn back once inside 45 m; the door they run to may be ~30 m from it.
    expect(closest).toBeGreaterThan(20);
  });
});
