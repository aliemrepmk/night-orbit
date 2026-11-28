import type { PoolId } from '../mission/lines';

/**
 * Radio orders to Ridgeback (M11 Phase B): `R` toggles an ordered HOLD. A hold stops the team
 * where it stands (it fights back while holding); MOVE lifts the player's hold only. The
 * script's own waits still apply, so MOVE during one gets "we're waiting on the plan".
 * Pure: returns the new order and the pool Ridgeback answers from.
 */
export function toggleHold(s: { ordered: boolean; scriptedHold: boolean }): {
  ordered: boolean;
  reply: PoolId;
} {
  if (!s.ordered) return { ordered: true, reply: 'orderHold' };
  return { ordered: false, reply: s.scriptedHold ? 'orderMoveWaiting' : 'orderMove' };
}
