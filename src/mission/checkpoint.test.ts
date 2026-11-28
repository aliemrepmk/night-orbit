import { describe, expect, it } from 'vitest';
import { AirSupport } from '../gunship/AirSupport';
import { createRng } from '../core/rng';
import { createWorld } from './battle';
import {
  applyCheckpoint,
  captureCheckpoint,
  gradeAfterRetries,
  offersRetry,
  type RunParts,
} from './checkpoint';
import { headlessGame } from './headlessGame';

const world = createWorld();

function run(phase?: string): RunParts & ReturnType<typeof headlessGame> {
  const g = headlessGame(world);
  const air = new AirSupport(createRng(1));
  g.host.start(phase);
  return { ...g, air };
}

describe('checkpoint (M11 Phase A)', () => {
  it('carries team health, hull, flares, engine, downed AA, stats, flags, timers and cooldowns', () => {
    const a = run('village');
    a.units.team.damage(30);
    a.units.squad.speedScale = 0.7;
    a.units.team.damageScale = 1.4;
    a.airDefense.hull = 40;
    a.airDefense.flares = 2;
    a.airDefense.gun('aa_ridge')!.hp = 0;
    a.stats.kills = 37;
    a.stats.civilians = 1;
    a.stats.killsBy['105'] = 12;
    a.host.mission.setFlag('aaDown:aa_ridge');
    a.host.mission.timers.push({ id: 'kestrel', label: 'KESTREL 6', left: 42 });
    a.host.bonuses.push('HVT destroyed');
    a.air.mode = 'bomb';
    a.air.call(0, 0);
    const cp = captureCheckpoint(a, 321)!;
    expect(cp.phase).toBe('village');
    expect(cp.clock).toBe(321);

    const b = run('village');
    applyCheckpoint(cp, b);
    expect(b.units.team.value).toBeCloseTo(a.units.team.value);
    expect(b.units.team.taken).toBeCloseTo(a.units.team.taken);
    expect(b.units.squad.speedScale).toBe(0.7);
    expect(b.units.team.damageScale).toBe(1.4);
    expect(b.airDefense.hull).toBe(40);
    expect(b.airDefense.flares).toBe(2);
    expect(b.airDefense.gun('aa_ridge')!.alive).toBe(false);
    expect(b.airDefense.gun('aa_village')!.alive).toBe(true);
    expect(b.stats.kills).toBe(37);
    expect(b.host.civiliansKilled).toBe(1); // two more abort the mission, not three
    expect(b.stats.killsBy['105']).toBe(12);
    expect(b.host.mission.flags.has('aaDown:aa_ridge')).toBe(true);
    expect(b.host.mission.timer('kestrel')?.left).toBe(42);
    expect(b.host.bonuses).toEqual(['HVT destroyed']);
    expect(b.air.cooldownLeft('bomb')).toBeCloseTo(a.air.cooldownLeft('bomb'));
    expect(b.air.ready('gunrun')).toBe(true);
  });

  it('a site destroyed before the checkpoint is not reported destroyed again', () => {
    const a = run('village');
    a.airDefense.gun('aa_village')!.hp = 0;
    const cp = captureCheckpoint(a, 0)!;
    const b = run('village');
    const heard: string[] = [];
    b.bus.on('aaDestroyed', (e) => heard.push(e.id));
    applyCheckpoint(cp, b);
    b.airDefense.update(1 / 60, null, () => {});
    expect(heard).toEqual([]);
  });

  it('a lost engine stays lost and the hull keeps counting down from where it was', () => {
    const a = run('vehicles');
    a.airDefense.restore({ hull: 30, flares: 1, engineOut: true, down: [] });
    const b = run('vehicles');
    const lost: unknown[] = [];
    b.bus.on('engineLost', (e) => lost.push(e));
    applyCheckpoint(captureCheckpoint(a, 0)!, b);
    expect(b.airDefense.engineLost).toBe(true);
    expect(lost).toEqual([]);
  });

  it('only offers a retry after the first phase', () => {
    expect(offersRetry(null)).toBe(false);
    expect(offersRetry(captureCheckpoint(run(), 0))).toBe(false);
    expect(offersRetry(captureCheckpoint(run('fields'), 0))).toBe(true);
  });
});

describe('gradeAfterRetries (user: each retry lowers the grade one step)', () => {
  const a = { score: 90, grade: 'A', label: 'OUTSTANDING' };
  it('no retries: unchanged', () => expect(gradeAfterRetries(a, 0)).toBe(a));
  it('one retry: A → B, score kept', () =>
    expect(gradeAfterRetries(a, 1)).toEqual({ score: 90, grade: 'B', label: 'SOLID WORK' }));
  it('never below D', () => expect(gradeAfterRetries(a, 9).grade).toBe('D'));
  it('S drops to A', () =>
    expect(gradeAfterRetries({ score: 99, grade: 'S', label: '' }, 1).grade).toBe('A'));
});
