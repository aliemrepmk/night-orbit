import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { createRng } from '../core/rng';
import { WaveSpawner } from '../units/spawning';
import { VEHICLES } from '../units/vehicleDefs';
import { MAP } from '../world/MapData';
import { allVoiceLines, voiceKey } from '../audio/voiceLines';
import { createWorld } from './battle';
import { headlessGame, type HeadlessGame } from './headlessGame';
import type { Action, Condition, Phase } from './missionTypes';
import { FAULT_LINES, LESSONS, lessonById, TRAINING_FLAGS } from './trainingDef';

const DT = 1 / 30;

function conditions(c: Condition): Condition[] {
  if (c.kind === 'allOf') return [c, ...c.all.flatMap(conditions)];
  if (c.kind === 'anyOf') return [c, ...c.any.flatMap(conditions)];
  return [c];
}
const actions = (p: Phase): Action[] => [
  ...p.onEnter,
  ...p.steps.flatMap((s) => [...s.do, ...(s.onTimeout ?? []), ...(s.remind?.actions ?? [])]),
];

/** A player who does every prompt at once and kills every enemy within half a second. */
function bot(g: HeadlessGame) {
  let t = 0;
  return (dt: number) => {
    for (const f of TRAINING_FLAGS) g.host.playerDid(f);
    t += dt;
    if (t < 0.5) return;
    t = 0;
    for (const e of g.units.enemies) {
      if (!e.alive) continue;
      e.takeDamage(1e6, '25', e.position);
      g.bus.emit('unitKilled', { kind: 'infantry', by: '25' });
    }
    for (const v of g.vehicles.vehicles) {
      if (!v.inUse || !v.alive || v.def.civilian) continue;
      v.takeDamage(1e7, '105', v.position);
      g.bus.emit('unitKilled', { kind: 'vehicle', by: '105' });
    }
    for (const a of g.airDefense.guns)
      if (a.active && a.alive) a.takeDamage(1e6, '105', a.position);
  };
}

describe('the training course (M12)', () => {
  it('has nine lessons, numbered in order, with unique ids', () => {
    expect(LESSONS.map((l) => l.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(new Set(LESSONS.map((l) => l.id)).size).toBe(9);
    expect(lessonById('lesson4')?.title).toBe('105 MM & VEHICLES');
    expect(lessonById('nope')).toBeUndefined();
  });

  it('every spawn site, team route, vehicle path and AA site exists on the map', () => {
    const spawner = new WaveSpawner(createRng(1));
    for (const l of LESSONS)
      for (const p of l.def.phases) {
        for (const a of actions(p)) {
          if (a.kind === 'spawnWave') expect(spawner.hasSite(a.site), a.site).toBe(true);
          if (a.kind === 'moveTeam') expect(MAP.friendlyRoutes[a.route], a.route).toBeDefined();
          if (a.kind === 'activateAA')
            expect(
              MAP.aaSites.some((s) => s.id === a.site),
              a.site,
            ).toBe(true);
          if (a.kind === 'spawnConvoy') {
            expect(MAP.vehiclePaths[a.path], a.path).toBeDefined();
            for (const v of a.vehicles) expect(VEHICLES[v]).toBeDefined();
          }
        }
        for (const s of p.steps)
          for (const c of conditions(s.when))
            if (c.kind === 'teamReached')
              expect(MAP.friendlyRoutes[c.route], c.route).toBeDefined();
      }
  });

  it('no step can soft-lock: a step that waits on the player repeats a hint or times out', () => {
    for (const l of LESSONS)
      for (const p of l.def.phases)
        for (const s of p.steps) {
          const waitsOnPlayer = conditions(s.when).some(
            (c) => c.kind === 'flag' || c.kind === 'enemiesBelow' || c.kind === 'vehiclesDestroyed',
          );
          const timed = conditions(s.when).some((c) => c.kind === 'timeInStep');
          if (waitsOnPlayer && !timed)
            expect(s.remind ?? s.timeout, `${l.id}/${p.id}/${s.note}`).toBeDefined();
        }
  });

  it('every drill ends by moving on, and each lesson’s last drill completes it', () => {
    for (const l of LESSONS) {
      const ps = l.def.phases;
      for (const p of ps.slice(0, -1))
        expect(p.steps[p.steps.length - 1].do.some((a) => a.kind === 'nextPhase')).toBe(true);
      const last = ps[ps.length - 1];
      expect(last.steps[last.steps.length - 1].do.some((a) => a.kind === 'completeMission')).toBe(
        true,
      );
    }
  });

  it('every training line and every drill-reset line is in the voice-over', () => {
    const all = allVoiceLines();
    for (const text of Object.values(FAULT_LINES))
      expect(all.has(voiceKey('FCO', text)), text).toBe(true);
    for (const l of LESSONS)
      for (const p of l.def.phases)
        for (const a of actions(p))
          if (a.kind === 'say') expect(all.has(voiceKey(a.speaker, a.text)), a.text).toBe(true);
  });

  const world = createWorld();
  for (const lesson of LESSONS)
    it(`lesson ${lesson.number} (${lesson.title}) completes for a player who does each step`, () => {
      const g = headlessGame(world, undefined, lesson.def);
      const play = bot(g);
      g.host.start(lesson.def.phases[0].id);
      let time = 0;
      while (time < 600 && g.host.mission.status === 'running') {
        play(DT);
        g.host.update(DT, { x: 0, z: -2000 });
        g.units.update(DT);
        g.vehicles.update(DT);
        g.airDefense.update(DT, null, () => {});
        time += DT;
      }
      expect(g.failures).toEqual([]);
      expect(g.host.mission.timedOut).toEqual([]);
      expect(g.host.mission.status).toBe('complete');
    });

  it('Ridgeback holds fire except in the lessons about working with them (6 and 9)', () => {
    const fires = LESSONS.filter((l) => !l.def.teamHoldsFire).map((l) => l.number);
    expect(fires).toEqual([6, 9]);
    const held = headlessGame(world, undefined, LESSONS[1].def);
    expect(held.units.holdFire).toBe(true);
    const fight = headlessGame(world, undefined, LESSONS[5].def);
    expect(fight.units.holdFire).toBe(false);
    expect(headlessGame(world).units.holdFire).toBe(false);
  });

  it('a lesson can’t wear Ridgeback down, and dead villagers never fail it', () => {
    const g = headlessGame(world, undefined, LESSONS[4].def);
    g.host.start(LESSONS[4].def.phases[0].id);
    expect(g.units.team.invulnerable).toBe(true);
    for (let i = 0; i < 5; i++) g.bus.emit('civilianKilled', { by: '105' });
    expect(g.failures).toEqual([]);
  });

  it('the radio keeps a drill’s last lines when the next drill starts (they are the lesson)', () => {
    const l = LESSONS[1]; // 25 mm: "Good hits." then the moving drill's briefing
    const g = headlessGame(world, undefined, l.def);
    g.host.start(l.def.phases[0].id);
    g.host.radio.say('FCO', 'still waiting', 3);
    g.host.radio.say('FCO', 'and me', 3);
    g.host.mission.skipPhase();
    expect(g.host.radio.waiting).toBeGreaterThanOrEqual(1);
  });

  it('the host turns what the player did into flags a step can wait on', () => {
    const g = headlessGame(world, undefined, LESSONS[6].def);
    g.host.start(LESSONS[6].def.phases[0].id);
    const flags = g.host.mission.flags;
    g.bus.emit('shotFired', { weapon: '40' });
    g.bus.emit('unitKilled', { kind: 'infantry', by: '105' });
    g.bus.emit('unitKilled', { kind: 'infantry', by: 'team' });
    g.bus.emit('strikeCalled', { strike: 'bomb', x: 0, z: 0, danger: false });
    g.bus.emit('flares', { result: 'wasted', left: 3 });
    expect([...flags].sort()).toEqual(['fired:40', 'kill:105', 'strike:bomb']);
    g.bus.emit('flares', { result: 'decoyed', left: 2 });
    expect(flags.has('decoyed')).toBe(true);
  });

  it('a missile drill launches at the gunship, and never with the flares empty', () => {
    const g = headlessGame(world, undefined, LESSONS[7].def);
    g.host.start(LESSONS[7].def.phases[0].id);
    g.airDefense.flares = 0;
    g.host.perform({ kind: 'launchMissile', at: [-520, -116] });
    expect(g.airDefense.missiles.length).toBe(1);
    expect(g.airDefense.flares).toBe(CONFIG.training.minFlares);
  });
});
