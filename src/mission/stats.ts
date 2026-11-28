import { CONFIG } from '../config';
import type { EventBus } from '../core/EventBus';
import type { GameEvents } from '../core/events';
import { WEAPON_ORDER, type OrdnanceId, type StrikeId, type WeaponId } from '../gunship/weaponDefs';

/** What the fail and complete screens show (PLAN.md §7.16). */
export interface MissionSummary {
  /** Enemies killed by the player's guns and air support. */
  readonly kills: number;
  /** Gun rounds that landed, and how many of them hurt at least one enemy. */
  readonly impacts: number;
  readonly hits: number;
  /** hits / impacts (0 when nothing was fired). */
  readonly accuracy: number;
  /** Ridgeback health lost to enemy fire over the whole mission. */
  readonly damageTaken: number;
  readonly dangerClose: number;
  /** Villagers killed by the player's fire (M11 Phase D); optional for older callers. */
  readonly civilians?: number;
  /** Mission time in seconds. */
  readonly seconds: number;
  /** Bonus objectives achieved (M8+ Phase F: pilot rescued, HVT destroyed). */
  readonly bonuses?: readonly string[];
}

export interface Rating {
  readonly score: number;
  readonly grade: string;
  readonly label: string;
}

export type RatingConfig = {
  readonly [K in Exclude<keyof typeof CONFIG.rating, 'grades'>]: number;
} & { readonly grades: readonly { grade: string; min: number; label: string }[] };

const GUNS = new Set<string>(WEAPON_ORDER);

/**
 * Counts what the end screens need, from the event bus: kills, gun accuracy (an impact that
 * hurt an enemy is a hit; air strikes don't count toward accuracy) and danger-close impacts.
 * Damage taken and time come from the caller when the summary is made.
 */
export interface StatsSnapshot {
  readonly kills: number;
  readonly impacts: number;
  readonly hits: number;
  readonly dangerClose: number;
  readonly civilians: number;
  readonly killsBy: Readonly<Record<OrdnanceId, number>>;
  readonly shots: Readonly<Record<WeaponId, number>>;
  readonly strikes: Readonly<Record<StrikeId, number>>;
}

export class MissionStats {
  kills = 0;
  impacts = 0;
  hits = 0;
  dangerClose = 0;
  /** Villagers killed by the player's fire (M11 Phase D). */
  civilians = 0;
  /** M10+ (after-action report): kills per gun and strike, rounds fired per gun, strikes called. */
  readonly killsBy: Record<OrdnanceId, number> = { '25': 0, '40': 0, '105': 0, gunrun: 0, bomb: 0 };
  readonly shots: Record<WeaponId, number> = { '25': 0, '40': 0, '105': 0 };
  readonly strikes: Record<StrikeId, number> = { gunrun: 0, bomb: 0 };

  constructor(bus: EventBus<GameEvents>) {
    bus.on('unitKilled', (e) => {
      if (e.by === 'team') return;
      this.kills++;
      this.killsBy[e.by]++;
    });
    bus.on('shotFired', (e) => this.shots[e.weapon]++);
    bus.on('strikeCalled', (e) => this.strikes[e.strike]++);
    bus.on('impact', (e) => {
      if (!GUNS.has(e.weapon)) return;
      this.impacts++;
      if (e.enemiesHit > 0) this.hits++;
    });
    bus.on('dangerClose', () => this.dangerClose++);
    bus.on('civilianKilled', () => this.civilians++);
  }

  /** The counts so far, for a checkpoint (M11 Phase A). */
  snapshot(): StatsSnapshot {
    return {
      kills: this.kills,
      impacts: this.impacts,
      hits: this.hits,
      dangerClose: this.dangerClose,
      civilians: this.civilians,
      killsBy: { ...this.killsBy },
      shots: { ...this.shots },
      strikes: { ...this.strikes },
    };
  }

  restore(s: StatsSnapshot): void {
    this.kills = s.kills;
    this.impacts = s.impacts;
    this.hits = s.hits;
    this.dangerClose = s.dangerClose;
    this.civilians = s.civilians;
    Object.assign(this.killsBy, s.killsBy);
    Object.assign(this.shots, s.shots);
    Object.assign(this.strikes, s.strikes);
  }

  summary(damageTaken: number, seconds: number, bonuses: readonly string[] = []): MissionSummary {
    return {
      bonuses: [...bonuses],
      kills: this.kills,
      impacts: this.impacts,
      hits: this.hits,
      accuracy: this.impacts > 0 ? this.hits / this.impacts : 0,
      damageTaken,
      dangerClose: this.dangerClose,
      civilians: this.civilians,
      seconds,
    };
  }
}

/**
 * Where the score comes from (M10+, the after-action report): 100, minus damage, danger close
 * and lateness, plus (or minus) accuracy and bonuses. Each part is a positive number of points
 * taken (`damage`, `danger`, `time`) or signed points given (`accuracy`, `bonus`).
 */
export interface RatingBreakdown {
  readonly damage: number;
  readonly danger: number;
  /** Points lost for villagers killed (M11 Phase D). */
  readonly civilians: number;
  readonly time: number;
  readonly accuracy: number;
  readonly bonus: number;
  /** The final score, 0–100, rounded. */
  readonly score: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function ratingBreakdown(
  s: MissionSummary,
  cfg: RatingConfig = CONFIG.rating,
): RatingBreakdown {
  const damage = Math.min(cfg.damageMax, s.damageTaken * cfg.damagePerPoint);
  const danger = Math.min(cfg.dangerCloseMax, s.dangerClose * cfg.perDangerClose);
  const accuracy =
    s.impacts > 0
      ? clamp((s.accuracy - cfg.accuracyPar) * cfg.accuracyScale, -cfg.accuracyMax, cfg.accuracyMax)
      : 0;
  const late = Math.max(0, s.seconds - cfg.parSeconds) / 60;
  const time = Math.min(cfg.timeMax, late * cfg.perMinuteOver);
  const bonus = (s.bonuses?.length ?? 0) * CONFIG.twists.bonusPoints;
  const civilians = (s.civilians ?? 0) * cfg.perCivilian;
  const score = Math.round(
    clamp(100 - damage - danger - civilians - time + accuracy + bonus, 0, 100),
  );
  return { damage, danger, civilians, time, accuracy, bonus, score };
}

/** The score (0–100, rounded) and grade for a completed mission. */
export function rateMission(s: MissionSummary, cfg: RatingConfig = CONFIG.rating): Rating {
  const { score } = ratingBreakdown(s, cfg);
  const g = cfg.grades.find((x) => score >= x.min) ?? cfg.grades[cfg.grades.length - 1];
  return { score, grade: g.grade, label: g.label };
}

/** `m:ss` (or `h:mm:ss` past an hour). */
export function formatDuration(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  const h = Math.floor(t / 3600);
  const m = Math.floor(t / 60) % 60;
  const s = String(t % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** The stat rows of the end screens, as [label, value] pairs. */
export function summaryRows(s: MissionSummary): [string, string][] {
  return [
    ['KILLS', String(s.kills)],
    [
      'ACCURACY',
      s.impacts > 0 ? `${Math.round(s.accuracy * 100)}%  (${s.hits}/${s.impacts})` : '--',
    ],
    ['DAMAGE TAKEN', String(Math.round(s.damageTaken))],
    ['DANGER CLOSE', String(s.dangerClose)],
    ['TIME', formatDuration(s.seconds)],
    ...(s.bonuses && s.bonuses.length > 0
      ? ([['BONUS', s.bonuses.join(', ')]] as [string, string][])
      : []),
  ];
}
