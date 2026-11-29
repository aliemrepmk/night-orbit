import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { createRng } from '../core/rng';
import { battleLevel, battleMic, radioBlastGain, radioGunfire } from './radioBattle';

describe('radio battle sounds (user idea: the fight behind Ridgeback’s voice)', () => {
  it('taking fire is heavy, enemies close is contact, otherwise quiet', () => {
    expect(battleLevel(true, 0)).toBe('heavy');
    expect(battleLevel(false, 3)).toBe('contact');
    expect(battleLevel(false, 0)).toBe('none');
  });

  it('no fight, no gunfire', () => {
    expect(radioGunfire(createRng(1), 4, 'none')).toEqual([]);
  });

  it('shots stay inside the line, in order, at a rifle cadence or slower, never silent', () => {
    for (const level of ['contact', 'heavy'] as const) {
      for (let seed = 1; seed < 30; seed++) {
        const s = radioGunfire(createRng(seed), 3, level);
        expect(s.length).toBeGreaterThan(0);
        for (let i = 0; i < s.length; i++) {
          expect(s[i].at).toBeGreaterThanOrEqual(0);
          expect(s[i].at).toBeLessThan(3);
          expect(s[i].gain).toBeGreaterThan(0);
          expect(s[i].gain).toBeLessThanOrEqual(1);
          if (i > 0)
            expect(s[i].at - s[i - 1].at).toBeGreaterThanOrEqual(
              CONFIG.radioBattle.shotGapMin - 1e-9,
            );
        }
      }
    }
  });

  it('heavy fire is denser and louder than contact (averaged over many lines)', () => {
    const avg = (level: 'contact' | 'heavy') => {
      let shots = 0;
      let gain = 0;
      for (let seed = 1; seed <= 200; seed++) {
        const s = radioGunfire(createRng(seed), 4, level);
        shots += s.length;
        gain += s.reduce((n, x) => n + x.gain, 0) / s.length;
      }
      return { shots: shots / 200, gain: gain / 200 };
    };
    const c = avg('contact');
    const h = avg('heavy');
    expect(h.shots).toBeGreaterThan(c.shots * 1.5);
    expect(h.gain).toBeGreaterThan(c.gain);
  });

  it('the same seed gives the same pattern', () => {
    expect(radioGunfire(createRng(9), 3, 'heavy')).toEqual(radioGunfire(createRng(9), 3, 'heavy'));
  });

  it('a blast is loudest at the team, fades with distance, and is not heard past the radius', () => {
    const r = CONFIG.radioBattle.blastRadius;
    expect(radioBlastGain(0)).toBeCloseTo(CONFIG.radioBattle.blastGain);
    expect(radioBlastGain(r * 0.5)).toBeLessThan(radioBlastGain(0));
    expect(radioBlastGain(r * 0.5)).toBeGreaterThan(radioBlastGain(r * 0.9));
    expect(radioBlastGain(r)).toBe(0);
    expect(radioBlastGain(r * 3)).toBe(0);
  });
});

describe('battleMic (whose radio hears the fight)', () => {
  const team = { x: 10, z: 20, underFire: true };
  const helo = (exposed: boolean) => ({ exposed, underFire: true, position: { x: 300, z: -40 } });
  it('Ridgeback: always, at the team', () => {
    expect(battleMic('RIDGEBACK', team, helo(false))).toBe(team);
  });
  it('Kestrel 6: only while low at the LZ, at the helicopter (user: "the same for Kestrel at the LZ")', () => {
    expect(battleMic('KESTREL', team, helo(true))).toEqual({ x: 300, z: -40, underFire: true });
    expect(battleMic('KESTREL', team, helo(false))).toBeNull(); // inbound, high up
  });
  it('the crew in the air: never', () => {
    for (const s of ['FCO', 'NAV', 'PILOT'] as const)
      expect(battleMic(s, team, helo(true))).toBeNull();
  });
});
