import type { Civilians } from '../units/Civilians';
import { describePlace, landmarks } from './landmarks';
import { INFANTRY } from '../units/unitDefs';
import type { AirDefense } from '../combat/AirDefense';
import { Vector3 } from 'three';
import { Path } from '../ai/Paths';
import { CONFIG } from '../config';
import type { EventBus } from '../core/EventBus';
import type { GameEvents } from '../core/events';
import type { Rng } from '../core/rng';
import { ORDNANCE } from '../gunship/airSupportDefs';
import { Helicopter } from '../units/Helicopter';
import type { WaveSpawner } from '../units/spawning';
import type { UnitManager } from '../units/UnitManager';
import { VEHICLES } from '../units/vehicleDefs';
import type { VehicleManager } from '../units/VehicleManager';
import { toPathPoints, type MapData, type ZoneId } from '../world/mapTypes';
import { Chatter } from './Chatter';
import { clinicVerdict, nearestFootprint, type Footprint } from './clinic';
import { Mission, type HelicopterStage, type MissionWorld } from './Mission';
import type { Action, MissionDef, Phase, Speaker } from './missionTypes';
import { Radio } from './Radio';

export type MissionHostConfig = {
  readonly [K in Exclude<keyof typeof CONFIG.mission, 'calibrationLookAway'>]: number;
} & { readonly calibrationLookAway: readonly [number, number] };

/** Lines the host says itself (twist outcomes), with their speakers (the voice-over needs both). */
export const HOST_LINES = {
  hvtKilled: 'Commander’s car is burning. That one counts.',
  hvtEscaped: 'The commander got away down the east road.',
  pilotLost: 'They reached the pilot. He is gone. Nothing we can do now.',
  pilotSaved: 'Rescue bird has the pilot. Good work keeping them off him.',
} as const;
export const HOST_SPEAKERS: Readonly<Record<keyof typeof HOST_LINES, Speaker>> = {
  hvtKilled: 'FCO',
  hvtEscaped: 'NAV',
  pilotLost: 'NAV',
  pilotSaved: 'NAV',
};

export interface MissionHostDeps {
  readonly map: MapData;
  readonly bus: EventBus<GameEvents>;
  readonly units: UnitManager;
  readonly vehicles: VehicleManager;
  readonly spawner: WaveSpawner;
  readonly groundAt: (x: number, z: number) => number;
  /** Footprints of the protected buildings (the clinic and its generator). */
  readonly protectedFootprints: readonly Footprint[];
  readonly rng: Rng;
  readonly cfg?: MissionHostConfig;
  /** Enemy air defense (M8+ Phase E): `activateAA` and the air-defense radio calls. */
  readonly airDefense?: AirDefense;
  /** Villagers (M11 Phase D): scared by impacts, walked every step. */
  readonly civilians?: Civilians;
  /**
   * A training lesson (M12): lines keep their place in the queue across drills (each drill is a
   * phase), and dead villagers never fail it (the game resets the drill instead).
   */
  readonly training?: boolean;
}

/**
 * Plays a `MissionDef` on the real game systems (PLAN.md §7.14–7.15, §8): it is the `Mission`
 * runner's world (team routes, zone counts, tagged convoys, the helicopter), owns the radio and
 * its reactive chatter, and enforces the protected-clinic rule. `Game` wires it to the screen;
 * the headless auto-play test runs it with no screen at all. Pure: no DOM.
 */
export class MissionHost implements MissionWorld {
  readonly mission: Mission;
  readonly radio = new Radio();
  readonly chatter: Chatter;
  readonly helicopter: Helicopter;
  /** Zone the orbit should hold over (null: follow Ridgeback). */
  focus: ZoneId | null = null;
  /** Seconds left to draw the clinic marker. */
  clinicMarkLeft = 0;
  private route: string | null = null;
  private boarding = false;
  /** Bonus objectives achieved this run (M8+ Phase F), for the end screen and rating. */
  readonly bonuses: string[] = [];
  /** Villagers killed by the player's fire (M11 Phase D). */
  civiliansKilled = 0;
  /** A downed strike pilot to protect (M8+ Phase F), or null. */
  pilot: {
    readonly x: number;
    readonly z: number;
    state: 'down' | 'rescued' | 'captured';
    time: number;
    near: number;
  } | null = null;
  private wasUnderFire = false;
  private readonly roads = new Map<string, Path>();
  private readonly cfg: MissionHostConfig;

  constructor(
    def: MissionDef,
    private readonly d: MissionHostDeps,
  ) {
    this.cfg = d.cfg ?? CONFIG.mission;
    this.mission = new Mission(def, this);
    this.chatter = new Chatter(this.radio, d.rng);
    this.helicopter = new Helicopter(d.groundAt);
    // Kestrel 6 is a real target: blasts can hit it (via the grid), soldiers shoot it when low.
    d.units.addTarget(this.helicopter);
    d.units.airTarget = this.helicopter;
    for (const [id, pts] of Object.entries(d.map.vehiclePaths)) {
      this.roads.set(id, new Path(toPathPoints(pts)));
    }
    // The script decides when enemies come; no free-running waves.
    d.spawner.auto = false;
    // Background groups get a landmark callout (M8+ Phase F): "Movement north of the barn."
    const marks = landmarks(d.map);
    d.spawner.onGroup = (x, z) =>
      this.chatter.sayPlace('contact', describePlace(marks, x, z, d.units.teamPosition));

    const bus = d.bus;
    // The radio's key drives the squelch (M9).
    this.radio.onKey = (on, line) =>
      bus.emit('radioKey', { on, speaker: line.speaker, text: line.text });
    bus.on('unitKilled', (e) => {
      if (e.by === 'team') return;
      if (e.aa) return; // the "Triple-A destroyed" call comes from `aaDestroyed`
      if (e.kind === 'vehicle') this.chatter.vehicleKilled();
      else this.chatter.infantryKilled();
    });
    bus.on('dangerClose', () => this.chatter.say('dangerClose'));
    bus.on('strikeCalled', (e) => {
      if (e.danger) this.chatter.say('strikeDangerClose');
    });
    bus.on('impact', (e) => this.onImpact(e.pos.x, e.pos.z, e.weapon));
    // Villagers (M11 Phase D): blasts send them indoors; each death is a warning, the
    // `failAt`-th fails the mission.
    bus.on('impact', (e) => d.civilians?.scare(e.pos.x, e.pos.z));
    bus.on('enemyShell', (e) => d.civilians?.scare(e.x, e.z));
    bus.on('civilianKilled', () => {
      this.civiliansKilled++;
      if (this.mission.status !== 'running' || d.training) return;
      if (this.civiliansKilled >= CONFIG.civilians.failAt) {
        bus.emit('missionFailed', { reason: 'civilian_casualties' });
      } else {
        this.chatter.say('civilianKilled');
      }
    });
    bus.on('missionFailed', () => this.mission.fail());
    // What the player did, as flags a training step can wait on (M12): `fired:40`, `kill:105`,
    // `strike:gunrun`, `decoyed`, `dangerClose`.
    const did = (f: string) => this.mission.setFlag(f);
    bus.on('shotFired', (e) => did(`fired:${e.weapon}`));
    bus.on('unitKilled', (e) => {
      if (e.by !== 'team') did(`kill:${e.by}`);
    });
    bus.on('strikeCalled', (e) => did(`strike:${e.strike}`));
    bus.on('flares', (e) => {
      if (e.result === 'decoyed') did('decoyed');
    });
    bus.on('dangerClose', () => did('dangerClose'));
    // Air defense (M8+ Phase E): the crew calls what is happening to the aircraft.
    bus.on('aaFiring', () => this.chatter.say('aaFiring'));
    bus.on('aaDestroyed', (e) => {
      this.chatter.say('aaDestroyed');
      this.mission.setFlag(`aaDown:${e.id}`); // e.g. the forest gun must die before Kestrel returns
    });
    bus.on('hullHit', (e) => this.chatter.say(e.by === 'missile' ? 'missileHit' : 'hullHit'));
    bus.on('engineLost', () => this.chatter.say('engineLost'));
    bus.on('missileLaunch', () => this.chatter.say('missileLaunch'));
    bus.on('missileDefeated', () => this.chatter.say('missileDefeated'));
    bus.on('flares', (e) => {
      if (e.result === 'wasted') this.chatter.say('flaresWasted');
      else if (e.result === 'empty') this.chatter.say('flaresEmpty');
    });
    bus.on('jetHit', () => this.chatter.say('jetHit'));
    bus.on('strikeAborted', () => this.chatter.say('strikeAborted'));
  }

  /** Starts the mission (at a phase, for `?phase=` and tests). */
  start(phaseId?: string): void {
    const p = this.mission.def.phases.find((x) => x.id === phaseId) ?? this.mission.def.phases[0];
    if (phaseId) this.placeTeam(p);
    this.mission.start(p.id);
  }

  /** Dev cheat `N`: clears the field and jumps to the next phase. */
  skipPhase(): void {
    this.d.spawner.clearQueue();
    this.d.units.killAllEnemies();
    this.d.vehicles.destroyAll();
    const i = this.mission.phaseIndex + 1;
    const next = this.mission.def.phases[i];
    if (next) this.placeTeam(next);
    this.mission.skipPhase();
  }

  /** A player prompt was done (calibration: `weapon25`, `weapon40`, `weapon105`, `sensor`). */
  playerDid(flag: string): void {
    this.mission.setFlag(flag);
  }

  /** Per fixed step. `aim` is the sensor's ground point. */
  update(dt: number, aim: { x: number; z: number }): void {
    const { units, spawner } = this.d;
    // Calibration: "find Ridgeback" means the crosshair is really on them (M8+ fix: it used to
    // count any mouse movement). The prompt clears the flag, so only a look after it counts.
    const team = units.teamPosition;
    if (Math.hypot(aim.x - team.x, aim.z - team.z) < this.cfg.locateRadius) {
      this.mission.setFlag('located');
    }
    this.mission.update(dt);
    this.d.civilians?.update(dt);
    spawner.update(dt, units, aim);
    this.helicopter.update(dt);
    this.updateHelicopterDamage();
    this.updateBoarding();
    this.updatePilot(dt);
    this.updateHvt();
    this.updateTeamChatter();
    this.clinicMarkLeft = Math.max(0, this.clinicMarkLeft - dt);
    const onClinic =
      nearestFootprint(this.d.protectedFootprints, aim.x, aim.z) < this.cfg.clinicHoverRadius;
    if (onClinic) this.mission.setFlag('onClinic'); // training: look at the clinic
    this.chatter.update(dt, onClinic, !units.team.underFire && units.aliveEnemies === 0);
    this.radio.update(dt);
  }

  // --- MissionWorld ---

  teamReached(route: string): boolean {
    return this.route === route && this.d.units.squad.arrived;
  }

  enemiesInZone(zone: ZoneId): number {
    const z = this.d.map.zones[zone];
    // Soldiers still trickling in count too: a wave that hasn't appeared yet isn't "clear".
    return this.d.units.enemiesWithin(z.center[0], z.center[1], z.radius) + this.d.spawner.queued;
  }

  enemiesAlive(): number {
    return this.d.units.aliveEnemies + this.d.spawner.queued;
  }

  vehiclesAlive(tag: string): number {
    return this.d.vehicles.aliveTagged(tag);
  }

  helicopterStage(): HelicopterStage {
    return this.helicopter.stage;
  }

  phaseEntered(): void {
    if (!this.d.training) this.radio.dropWaiting();
  }

  perform(a: Action): void {
    const { units, vehicles, spawner, map } = this.d;
    switch (a.kind) {
      case 'say':
        this.radio.say(a.speaker, a.text, a.priority);
        return;
      case 'setOrbitFocus':
        this.focus = a.zone;
        return;
      case 'spawnWave':
        spawner.queueAt(units, a.site, a.count, a.type);
        return;
      case 'launchMissile': {
        const ad = this.d.airDefense;
        if (!ad) return;
        // A drill can always be done: never leave the player without a flare for it.
        ad.flares = Math.max(ad.flares, CONFIG.training.minFlares);
        const [x, z] = a.at;
        ad.launch(new Vector3(x, this.d.groundAt(x, z) + 1.5, z));
        return;
      }
      case 'activateAA':
        this.d.airDefense?.activate(a.site);
        return;
      case 'startMortar':
        for (const [dx, dz] of [
          [0, 0],
          [3, 2],
        ]) {
          units.spawnEnemy(INFANTRY.mortar, a.at[0] + dx, a.at[1] + dz);
        }
        return;
      case 'woundTeam':
        units.squad.speedScale = CONFIG.twists.woundSpeed;
        units.team.damageScale = CONFIG.twists.woundDamage;
        return;
      case 'jamGun':
        this.d.bus.emit('gunJammed', { seconds: a.seconds });
        return;
      case 'fogIn':
        this.d.bus.emit('fog', { seconds: a.seconds });
        return;
      case 'downPilot':
        this.pilot = { x: a.at[0], z: a.at[1], state: 'down', time: 0, near: 0 };
        return;
      case 'abortHelicopter':
        this.helicopter.abort();
        return;
      case 'resolveHvt': {
        const hvt = vehicles.vehicles.find((v) => v.tag === 'hvt');
        if (hvt && !hvt.alive) {
          this.bonuses.push('HVT destroyed');
          this.radio.say('FCO', HOST_LINES.hvtKilled, 2);
        } else {
          this.radio.say('NAV', HOST_LINES.hvtEscaped, 2);
        }
        return;
      }
      case 'spawnConvoy': {
        const road = this.roads.get(a.path);
        if (!road) throw new Error(`Unknown vehicle path "${a.path}"`);
        const n = a.vehicles.length;
        a.vehicles.forEach((type, k) => {
          // The lead starts farthest along, the rest queue up behind it.
          const v = vehicles.spawn(VEHICLES[type], road, (n - 1 - k) * this.cfg.convoyGap);
          if (v) v.tag = a.tag;
        });
        return;
      }
      case 'zoneWaves':
        spawner.auto = a.zone !== null;
        spawner.zone = a.zone;
        if (a.interval > 0) spawner.waveInterval = a.interval;
        return;
      case 'moveTeam': {
        const pts = map.friendlyRoutes[a.route];
        if (!pts) throw new Error(`Unknown team route "${a.route}"`);
        this.route = a.route;
        units.squad.walk(toPathPoints(pts));
        return;
      }
      case 'teamHold':
        units.squad.halt();
        return;
      case 'routZone': {
        const z = map.zones[a.zone];
        spawner.clearQueue();
        units.routEnemiesWithin(z.center[0], z.center[1], z.radius, this.cfg.routSeconds);
        return;
      }
      case 'spawnHelicopter':
        this.helicopter.call(a.from[0], a.from[1], a.pad[0], a.pad[1]);
        return;
      case 'boardHelicopter':
        this.boarding = true;
        return;
      case 'markClinic':
        this.clinicMarkLeft = a.seconds;
        return;
      default:
        // setObjective, setFlag, startTimer, nextPhase, completeMission: the runner's own.
        return;
    }
  }

  private placeTeam(p: Phase): void {
    this.route = null;
    this.d.units.placeTeam(p.teamStart[0], p.teamStart[1]);
  }

  /** Once Kestrel 6 is down, Ridgeback walks to it and climbs in. */
  private updateBoarding(): void {
    if (!this.boarding || this.helicopter.state !== 'landed') return;
    const units = this.d.units;
    const pad = this.helicopter.padPosition;
    const t = units.teamPosition;
    if (this.route !== 'helicopter') {
      this.route = 'helicopter';
      // Stop short of the airframe, beside its door.
      units.squad.walk([
        { x: t.x, z: t.z },
        { x: pad.x + this.cfg.boardOffset, z: pad.z },
      ]);
    }
    if (units.squad.arrived) {
      units.boarded = true;
      this.boarding = false;
      this.helicopter.board();
    }
  }

  /** The downed pilot (M8+ Phase F): rescued after holding long enough, taken if enemies close in. */
  private updatePilot(dt: number): void {
    const p = this.pilot;
    if (!p || p.state !== 'down') return;
    const c = CONFIG.twists;
    p.time += dt;
    const close = this.d.units.enemies.some(
      (e) => e.alive && Math.hypot(e.position.x - p.x, e.position.z - p.z) < c.pilotCaptureRadius,
    );
    p.near = close ? p.near + dt : 0;
    if (p.near >= 3) {
      p.state = 'captured';
      this.mission.setFlag('pilotDone');
      this.radio.say('NAV', HOST_LINES.pilotLost, 2);
    } else if (p.time >= c.pilotHold) {
      p.state = 'rescued';
      this.bonuses.push('Pilot rescued');
      this.mission.setFlag('pilotDone');
      this.radio.say('NAV', HOST_LINES.pilotSaved, 2);
    }
  }

  /** The HVT's car got to the end of the road: it escaped (M8+ Phase F). */
  private updateHvt(): void {
    const hvt = this.d.vehicles.vehicles.find((v) => v.tag === 'hvt' && v.inUse);
    if (hvt && hvt.alive && hvt.state !== 'driving') this.mission.setFlag('hvtEscaped');
  }

  /** Kestrel 6 under fire: its radio calls, and the fail when enemy fire brings it down. */
  private updateHelicopterDamage(): void {
    const h = this.helicopter;
    if (h.state === 'destroyed') {
      // Shot down by the player's own round: Explosions already failed the mission.
      if (h.killedBy === 'enemy' && this.mission.status === 'running')
        this.d.bus.emit('missionFailed', { reason: 'helicopter_lost' });
      return;
    }
    if (!h.underFire) return;
    if (h.hp < h.maxHp * this.cfg.heloHurtFraction) this.chatter.say('heloHurt');
    else this.chatter.say('heloUnderFire');
  }

  private updateTeamChatter(): void {
    const team = this.d.units.team;
    if (team.underFire && !this.wasUnderFire) this.chatter.say('teamUnderFire');
    this.wasUnderFire = team.underFire;
    if (team.value < team.max * this.cfg.teamHurtFraction && team.underFire)
      this.chatter.say('teamHurt');
  }

  /** Clinic rule, near-miss warnings and "off target" calls for every impact. */
  private onImpact(x: number, z: number, weapon: keyof typeof ORDNANCE): void {
    if (this.mission.status !== 'running') return;
    const w = ORDNANCE[weapon];
    const verdict = clinicVerdict(nearestFootprint(this.d.protectedFootprints, x, z), w);
    if (verdict === 'hit') {
      this.d.bus.emit('missionFailed', { reason: 'clinic_hit' });
      return;
    }
    if (verdict === 'nearMiss') {
      this.chatter.say('clinicNearMiss');
      return;
    }
    // Off target: a big round that landed near enemies but hit none of them.
    if (weapon !== '40' && weapon !== '105') return;
    const units = this.d.units;
    let near = false;
    let close = false;
    for (const e of units.enemies) {
      // The impact event comes after the blast: count soldiers it just killed as hits.
      if (!e.alive && e.sinceDeath > 0.5) continue;
      const dist = Math.hypot(e.position.x - x, e.position.z - z);
      if (dist < this.cfg.missNear) near = true;
      if (dist < w.blastRadius) close = true;
    }
    if (near && !close) this.chatter.say('miss');
  }
}
