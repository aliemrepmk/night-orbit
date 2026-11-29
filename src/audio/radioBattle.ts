import { CONFIG } from '../config';
import { range, type Rng } from '../core/rng';

export type RadioBattleConfig = typeof CONFIG.radioBattle;

/** How much fight Ridgeback's mic picks up: none, contact (enemies close), heavy (taking fire). */
export type BattleLevel = 'none' | 'contact' | 'heavy';

/**
 * The fight around Ridgeback while they talk (user idea, 2026-11-29): taking fire is heavy,
 * enemies within `contactRadius` is contact, otherwise quiet.
 */
export function battleLevel(underFire: boolean, enemiesNear: number): BattleLevel {
  if (underFire) return 'heavy';
  return enemiesNear > 0 ? 'contact' : 'none';
}

/** One gunshot heard over the radio: when (s after the line starts) and how loud (0–1). */
export interface RadioShot {
  readonly at: number;
  readonly gain: number;
}

/**
 * The gunfire behind a line `seconds` long: bursts arriving at random (a Poisson process at the
 * level's rate), each a few shots a rifle's cadence apart, each burst at its own loudness (near or
 * far). Shots past the end of the line are dropped. Pure: same rng, same pattern.
 */
export function radioGunfire(
  rng: Rng,
  seconds: number,
  level: BattleLevel,
  cfg: RadioBattleConfig = CONFIG.radioBattle,
): RadioShot[] {
  if (level === 'none' || seconds <= 0) return [];
  const l = cfg[level];
  const shots: RadioShot[] = [];
  // The first burst comes early, so even a short line has the fight under it.
  let t = range(rng, 0, Math.min(0.5, seconds / 3));
  while (t < seconds) {
    const n = Math.floor(range(rng, l.shotsMin, l.shotsMax + 1));
    const gain = range(rng, l.gainMin, l.gainMax);
    let at = t;
    for (let i = 0; i < n && at < seconds; i++) {
      shots.push({ at, gain: gain * range(rng, 0.8, 1) });
      at += range(rng, cfg.shotGapMin, cfg.shotGapMax);
    }
    t = at - Math.log(1 - rng()) / l.burstsPerSecond;
  }
  return shots;
}

/**
 * How loud a blast `distance` m from Ridgeback comes through their radio (0 = not at all):
 * full at the team, fading to nothing at `blastRadius`.
 */
export function radioBlastGain(
  distance: number,
  cfg: RadioBattleConfig = CONFIG.radioBattle,
): number {
  if (distance >= cfg.blastRadius) return 0;
  const near = 1 - distance / cfg.blastRadius;
  return cfg.blastGain * (0.35 + 0.65 * near);
}
