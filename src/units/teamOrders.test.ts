import { describe, expect, it } from 'vitest';
import { POOLS } from '../mission/lines';
import { toggleHold } from './teamOrders';

describe('toggleHold (M11 Phase B)', () => {
  it('HOLD while walking or waiting', () => {
    expect(toggleHold({ ordered: false, scriptedHold: false })).toEqual({
      ordered: true,
      reply: 'orderHold',
    });
    expect(toggleHold({ ordered: false, scriptedHold: true }).ordered).toBe(true);
  });
  it('MOVE lifts the hold; during a scripted wait Ridgeback says they still wait', () => {
    expect(toggleHold({ ordered: true, scriptedHold: false }).reply).toBe('orderMove');
    expect(toggleHold({ ordered: true, scriptedHold: true })).toEqual({
      ordered: false,
      reply: 'orderMoveWaiting',
    });
  });
  it('every reply is a Ridgeback line', () => {
    for (const p of ['orderHold', 'orderMove', 'orderMoveWaiting'] as const) {
      expect(POOLS[p].speaker).toBe('RIDGEBACK');
      expect(POOLS[p].lines.length).toBeGreaterThan(1);
    }
  });
});
