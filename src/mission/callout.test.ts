import { describe, expect, it } from 'vitest';
import { calloutLine, calloutNoun, clockOf, pickCallout, type CalloutContact } from './callout';

const NORTH = Math.PI; // forward (sin π, cos π) = (0, −1): −z is north
const team = { x: 0, z: 0 };
const troop = (x: number, z: number, cluster = 1): CalloutContact => ({
  kind: 'infantry',
  x,
  z,
  weight: 1,
  cluster,
});

describe('clockOf (12 = where the team faces, clockwise seen from above)', () => {
  it('facing north: ahead 12, east 3, behind 6, west 9', () => {
    expect(clockOf(NORTH, team, 0, -100)).toBe(12);
    expect(clockOf(NORTH, team, 100, 0)).toBe(3);
    expect(clockOf(NORTH, team, 0, 100)).toBe(6);
    expect(clockOf(NORTH, team, -100, 0)).toBe(9);
  });
  it("facing east: north is 9 o'clock, south-east (ahead-right) about 1–2", () => {
    expect(clockOf(Math.PI / 2, team, 0, -100)).toBe(9);
    expect([1, 2]).toContain(clockOf(Math.PI / 2, team, 100, 100));
  });
});

describe('pickCallout', () => {
  it('ignores anything beyond the radius, and says nothing when it is quiet', () => {
    expect(pickCallout([troop(600, 0)], team, 450)).toBeNull();
  });
  it('a vehicle outranks one soldier at the same range; closer wins between equals', () => {
    const apc: CalloutContact = {
      kind: 'vehicle',
      x: 200,
      z: 0,
      weight: 2,
      cluster: 1,
      noun: 'APC',
    };
    expect(pickCallout([troop(200, 0), apc], team, 450)).toBe(apc);
    const near = troop(50, 0);
    expect(pickCallout([troop(300, 0), near], team, 450)).toBe(near);
  });
});

describe('calloutLine', () => {
  it('reads like a crew call: what, clock, rounded distance, landmark', () => {
    expect(calloutLine(troop(118, 0, 2), team, NORTH, 'north of the mill')).toBe(
      "Two troops, Ridgeback's 3 o'clock, 120 meters, north of the mill.",
    );
  });
  it('drops a bare compass place (the clock already says it)', () => {
    expect(calloutLine(troop(0, -64), team, NORTH, 'to the north of Ridgeback')).toBe(
      "One troop, Ridgeback's 12 o'clock, 60 meters.",
    );
  });
  it('nothing near → "No threats near Ridgeback."', () => {
    expect(calloutLine(null, team, NORTH, '')).toBe('No threats near Ridgeback.');
  });
  it('names groups and vehicles', () => {
    expect(calloutNoun(troop(0, 0, 9))).toBe('Group of 9');
    expect(calloutNoun({ kind: 'aa', x: 0, z: 0, weight: 3, cluster: 1, noun: 'AA gun' })).toBe(
      'AA gun',
    );
  });
});
