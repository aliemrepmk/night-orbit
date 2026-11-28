import { threatScore, type Contact } from './gunnerBot';

/**
 * The FCO's target callout (M11 Phase C, `C`): the biggest threat near Ridgeback, said the way
 * a crew would ("Two troops, Ridgeback's four o'clock, 120 meters, north of the mill.").
 * Pure: the game hands in the contacts, the team's position and facing, and a place name.
 */
export interface CalloutContact extends Contact {
  /** What the FCO calls it: "APC", "AA gun"; soldiers are named by their group size. */
  readonly noun?: string;
}

/** The highest threat within `radius` m of the team, or null when it is quiet. */
export function pickCallout<C extends CalloutContact>(
  contacts: readonly C[],
  team: { x: number; z: number },
  radius: number,
): C | null {
  let best: C | null = null;
  let bestScore = -Infinity;
  for (const c of contacts) {
    if (Math.hypot(c.x - team.x, c.z - team.z) > radius) continue;
    const s = threatScore(c, team.x, team.z);
    if (s > bestScore) {
      best = c;
      bestScore = s;
    }
  }
  return best;
}

/**
 * Clock direction of (x, z) from `from`, with 12 o'clock along `heading` (forward is
 * (sin h, cos h); seen from above with north up, the clock runs clockwise).
 */
export function clockOf(heading: number, from: { x: number; z: number }, x: number, z: number) {
  const rel = heading - Math.atan2(x - from.x, z - from.z);
  const h = Math.round(rel / (Math.PI / 6));
  return (((h % 12) + 12) % 12 || 12) as number;
}

const NUMBER = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six'];

/** "One troop", "Three troops", "Group of nine"; a vehicle or site by its noun. */
export function calloutNoun(c: CalloutContact): string {
  if (c.kind !== 'infantry') return c.noun ?? 'Vehicle';
  if (c.cluster <= 1) return 'One troop';
  if (c.cluster < NUMBER.length) return `${NUMBER[c.cluster]} troops`;
  return `Group of ${c.cluster}`;
}

/** The FCO's line; `place` is `describePlace`'s text (dropped when it is only a compass point). */
export function calloutLine(
  c: CalloutContact | null,
  team: { x: number; z: number },
  heading: number,
  place: string,
): string {
  if (!c) return 'No threats near Ridgeback.';
  const clock = clockOf(heading, team, c.x, c.z);
  const d = Math.max(10, Math.round(Math.hypot(c.x - team.x, c.z - team.z) / 10) * 10);
  const where = place.startsWith('to the ') ? '' : `, ${place}`;
  return `${calloutNoun(c)}, Ridgeback's ${clock} o'clock, ${d} meters${where}.`;
}
