import { CONFIG } from '../config';
import { range, type Rng } from '../core/rng';
import type { BuildingDef } from '../world/mapTypes';
import type { Infantry } from './Infantry';
import type { UnitManager } from './UnitManager';
import { INFANTRY } from './unitDefs';

export type CiviliansConfig = { readonly [K in keyof typeof CONFIG.civilians]: number };

/** A house door: where villagers step out and go back in. */
export interface Door {
  readonly x: number;
  readonly z: number;
  /** Mission time until which this door stays shut (a scare nearby). */
  quietUntil: number;
}

/** What one villager is doing; `door` is where they are going. */
interface Walker {
  readonly u: Infantry;
  door: Door | null;
  running: boolean;
  /** Closest they have been to the door, and how long since they got any closer. */
  best: number;
  stuck: number;
}

/**
 * The door of a house: the middle of its front wall (local +z), a step outside. Houses face
 * every way, so "front" is only a choice; the point just has to be outside the walls.
 */
export function doorOf(b: BuildingDef, step = 1.5): { x: number; z: number } {
  const out = b.size[1] / 2 + step;
  return { x: b.pos[0] + Math.sin(b.rot) * out, z: b.pos[1] + Math.cos(b.rot) * out };
}

/** The village's houses (`v_` ids, PLAN.md §8): where villagers live. */
export function villageDoors(buildings: readonly BuildingDef[]): Door[] {
  return buildings
    .filter((b) => b.kind === 'house' && b.id.startsWith('v_') && !b.protected)
    .map((b) => ({ ...doorOf(b), quietUntil: 0 }));
}

/**
 * Villagers (M11 Phase D, PLAN.md §10 M11). Up to `count` are out at a time, each walking from
 * one house door to another. A shell landing near them, or an enemy close by, sends every
 * villager nearby running for the nearest door (and shuts the doors around it for a while). Going
 * in frees the slot; another steps out of a quiet door later. They are `side: 'civilian'`
 * targets: blasts kill them like anyone else (Explosions reports it), but nobody aims at them.
 * Logic only: `UnitManager` owns the soldiers and does the steering and wall sliding.
 */
export class Civilians {
  readonly doors: Door[];
  private readonly walkers: Walker[] = [];
  private time = 0;
  private emergeLeft = 0;

  constructor(
    private readonly units: UnitManager,
    doors: readonly { x: number; z: number }[],
    private readonly rng: Rng,
    private readonly cfg: CiviliansConfig = CONFIG.civilians,
  ) {
    this.doors = doors.map((d) => ({ x: d.x, z: d.z, quietUntil: 0 }));
    for (let i = 0; i < cfg.count; i++) {
      this.walkers.push({ u: units.addCivilian(), door: null, running: false, best: 0, stuck: 0 });
    }
  }

  /** Villagers outside right now. */
  get out(): number {
    let n = 0;
    for (const w of this.walkers) if (w.u.alive) n++;
    return n;
  }

  /** Living villagers (for the strike preview and the gunner bot). */
  *alive(): Generator<Infantry> {
    for (const w of this.walkers) if (w.u.alive) yield w.u;
  }

  /** A shell (or any blast) landed at (x, z): everyone near it runs indoors, nearby doors shut. */
  scare(x: number, z: number): void {
    const r = this.cfg.panicRadius;
    for (const d of this.doors) {
      if (Math.hypot(d.x - x, d.z - z) < r) d.quietUntil = this.time + this.cfg.quietSeconds;
    }
    for (const w of this.walkers) {
      if (!w.u.alive || w.running) continue;
      if (Math.hypot(w.u.position.x - x, w.u.position.z - z) < r) this.flee(w);
    }
  }

  update(dt: number): void {
    this.time += dt;
    // Enemies in the streets are a scare too (checked against each villager).
    for (const w of this.walkers) {
      if (!w.u.alive || w.running) continue;
      if (this.enemyNear(w.u.position.x, w.u.position.z)) this.flee(w);
    }
    for (const w of this.walkers) if (w.u.alive) this.walk(w, dt);
    this.emergeLeft -= dt;
    if (this.emergeLeft <= 0) {
      this.emergeLeft = this.cfg.emergeEvery;
      this.emerge();
    }
  }

  private walk(w: Walker, dt: number): void {
    const d = w.door;
    if (!d) return;
    const dist = Math.hypot(d.x - w.u.position.x, d.z - w.u.position.z);
    if (dist < w.best - 0.2) {
      w.best = dist;
      w.stuck = 0;
    } else {
      w.stuck += dt;
    }
    // At the door (or stuck against a wall for too long, in a doorway as far as anyone can see).
    if (dist <= this.cfg.doorReach || w.stuck > this.cfg.stuckSeconds) {
      this.goInside(w);
      return;
    }
    this.units.steerCivilian(w.u, d.x, d.z, w.running ? this.cfg.runSpeed : this.cfg.walkSpeed);
  }

  /** Runs for the nearest door (any, even a shut one: getting inside is all that matters). */
  private flee(w: Walker): void {
    w.running = true;
    w.door = this.nearestDoor(w.u.position.x, w.u.position.z);
    w.best = Infinity;
    w.stuck = 0;
  }

  private goInside(w: Walker): void {
    const u = w.u;
    u.hp = 0;
    u.state = 'dead';
    u.sinceDeath = Infinity; // an unused slot: not drawn, not a target
    u.velocity.set(0, 0, 0);
    w.door = null;
    w.running = false;
  }

  /** One villager steps out of a quiet door and walks to another one nearby. */
  private emerge(): void {
    const w = this.walkers.find((x) => !x.u.alive && x.u.sinceDeath === Infinity);
    if (!w) return;
    const quiet = this.doors.filter((d) => d.quietUntil <= this.time && !this.enemyNear(d.x, d.z));
    if (quiet.length < 2) return;
    const from = quiet[Math.floor(this.rng() * quiet.length)];
    const near = quiet.filter((d) => {
      const r = Math.hypot(d.x - from.x, d.z - from.z);
      return d !== from && r > 10 && r < this.cfg.walkReach;
    });
    if (near.length === 0) return;
    const to = near[Math.floor(this.rng() * near.length)];
    w.u.spawn(INFANTRY.civilian, from.x, from.z, Math.atan2(to.x - from.x, to.z - from.z));
    w.u.thinkTimer = range(this.rng, 0, 1);
    w.door = to;
    w.running = false;
    w.best = Infinity;
    w.stuck = 0;
  }

  private nearestDoor(x: number, z: number): Door {
    let best = this.doors[0];
    let bestD = Infinity;
    for (const d of this.doors) {
      const r = (d.x - x) ** 2 + (d.z - z) ** 2;
      if (r < bestD) {
        bestD = r;
        best = d;
      }
    }
    return best;
  }

  private enemyNear(x: number, z: number): boolean {
    const r = this.cfg.enemyRadius;
    for (const e of this.units.enemies) {
      if (e.alive && Math.abs(e.position.x - x) < r && Math.abs(e.position.z - z) < r) {
        if (Math.hypot(e.position.x - x, e.position.z - z) < r) return true;
      }
    }
    return false;
  }
}
