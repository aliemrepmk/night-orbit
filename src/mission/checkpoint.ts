import type { AirDefense } from '../combat/AirDefense';
import { CONFIG } from '../config';
import type { AirSupport } from '../gunship/AirSupport';
import type { StrikeId } from '../gunship/weaponDefs';
import type { MissionTimer } from './Mission';
import type { MissionHost } from './MissionHost';
import type { MissionStats, Rating, StatsSnapshot } from './stats';
import type { UnitManager } from '../units/UnitManager';
import type { Explosives } from '../world/explosives';

/**
 * A checkpoint (M11 Phase A, PLAN.md §10): what one run carries from phase to phase, saved
 * when a phase starts. A retry rebuilds the run on the same seed, starts that phase (which
 * places the team and runs its `onEnter`), then applies this on top.
 */
export interface Checkpoint {
  readonly phase: string;
  readonly phaseIndex: number;
  /** The mission clock when the phase started (s). */
  readonly clock: number;
  readonly team: { readonly value: number; readonly taken: number };
  /** The wounded-operator twist's effect on the team (1 = none). */
  readonly teamSpeed: number;
  readonly teamDamage: number;
  readonly hull: number;
  readonly flares: number;
  readonly engineOut: boolean;
  /** AA sites destroyed and fuel tanks gone up before this phase. */
  readonly aaDown: readonly string[];
  readonly tanksSpent: readonly string[];
  readonly flags: readonly string[];
  readonly bonuses: readonly string[];
  readonly timers: readonly MissionTimer[];
  readonly stats: StatsSnapshot;
  readonly cooldowns: Readonly<Record<StrikeId, number>>;
}

/** The parts of a run a checkpoint reads and writes. */
export interface RunParts {
  readonly units: UnitManager;
  readonly airDefense: AirDefense;
  readonly host: MissionHost;
  readonly stats: MissionStats;
  readonly air: AirSupport;
  readonly depot: Explosives;
}

export function captureCheckpoint(r: RunParts, clock: number): Checkpoint | null {
  const m = r.host.mission;
  const p = m.phase;
  if (!p) return null;
  return {
    phase: p.id,
    phaseIndex: m.phaseIndex,
    clock,
    team: { value: r.units.team.value, taken: r.units.team.taken },
    teamSpeed: r.units.squad.speedScale,
    teamDamage: r.units.team.damageScale,
    hull: r.airDefense.hull,
    flares: r.airDefense.flares,
    engineOut: r.airDefense.engineLost,
    aaDown: r.airDefense.guns.filter((g) => !g.alive).map((g) => g.id),
    tanksSpent: r.depot.spent(),
    flags: [...m.flags],
    bonuses: [...r.host.bonuses],
    timers: m.timers.map((t) => ({ ...t })),
    stats: r.stats.snapshot(),
    cooldowns: { gunrun: r.air.cooldownLeft('gunrun'), bomb: r.air.cooldownLeft('bomb') },
  };
}

/**
 * Applies a checkpoint to a run that was just started at `cp.phase`. Flags and timers are
 * merged with what the phase's `onEnter` set (it ran first and may have started its own).
 */
export function applyCheckpoint(cp: Checkpoint, r: RunParts): void {
  const team = r.units.team;
  team.value = cp.team.value;
  team.taken = cp.team.taken;
  team.damageScale = cp.teamDamage;
  r.units.squad.speedScale = cp.teamSpeed;
  r.airDefense.restore({
    hull: cp.hull,
    flares: cp.flares,
    engineOut: cp.engineOut,
    down: cp.aaDown,
  });
  r.depot.burnOut(cp.tanksSpent);
  const m = r.host.mission;
  for (const f of cp.flags) m.flags.add(f);
  for (const t of cp.timers) if (!m.timer(t.id)) m.timers.push({ ...t });
  for (const b of cp.bonuses) if (!r.host.bonuses.includes(b)) r.host.bonuses.push(b);
  r.stats.restore(cp.stats);
  r.host.civiliansKilled = cp.stats.civilians; // the fail-at-3 count goes on from there
  r.air.setCooldown('gunrun', cp.cooldowns.gunrun);
  r.air.setCooldown('bomb', cp.cooldowns.bomb);
}

/** Only phases after the first are worth a checkpoint (the first is a plain restart). */
export function offersRetry(cp: Checkpoint | null): cp is Checkpoint {
  return cp !== null && cp.phaseIndex > 0;
}

/**
 * The final rating after `retries` checkpoint retries (M11 Phase A, user's choice): each one
 * lowers the grade one step (A → B …), never below the last grade. The score stays.
 */
export function gradeAfterRetries(
  rating: Rating,
  retries: number,
  grades: readonly { grade: string; label: string }[] = CONFIG.rating.grades,
): Rating {
  if (retries <= 0) return rating;
  const i = grades.findIndex((g) => g.grade === rating.grade);
  const g = grades[Math.min(grades.length - 1, Math.max(0, i) + retries)];
  return { score: rating.score, grade: g.grade, label: g.label };
}
