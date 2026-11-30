import { PerspectiveCamera, Vector3 } from 'three';
import { AudioEngine } from '../audio/AudioEngine';
import { engineTune } from '../audio/engineDrone';
import { dataBlipHz, impactVolume } from '../audio/sounds';
import { OUTSIDE_NET, wireSounds } from '../audio/soundMap';
import { Explosions } from '../combat/Explosions';
import { CONFIG } from '../config';
import { Effects } from '../fx/Effects';
import { AirSupport, footprint, footprintDistance } from '../gunship/AirSupport';
import { STRIKE_ORDER, STRIKES } from '../gunship/airSupportDefs';
import { ShotPlanner } from '../gunship/shot';
import { Gunship } from '../gunship/Gunship';
import { Projectiles } from '../gunship/Projectiles';
import { Sensor } from '../gunship/Sensor';
import { Weapons } from '../gunship/Weapons';
import { TriggerGate } from '../gunship/triggerGate';
import { Renderer } from '../render/Renderer';
import { SensorFX } from '../render/SensorFX';
import {
  grainForFov,
  nextSensorMode,
  sensorModeLabel,
  type SensorMode,
} from '../render/thermalMath';
import { WEAPONS, WEAPON_ORDER, type WeaponId } from '../gunship/weaponDefs';
import { HUD } from '../ui/HUD';
import {
  flareLine,
  hullLine,
  kestrelLine,
  objectiveLine,
  subtitleLine,
  timerLine,
  type GunReadout,
} from '../ui/hudFormat';
import { InfantryRenderer } from '../units/InfantryRenderer';
import { TANK_BLAST, type Explosives } from '../world/explosives';
import type { AirDefense } from '../combat/AirDefense';
import { createBattle, createWorld, type StaticWorld } from '../mission/battle';
import {
  describeRoll,
  rollTwists,
  seedFromUrl,
  twistsFromUrl,
  type TwistRoll,
} from '../mission/twists';
import { fogEnvelope } from '../render/thermalMath';
import { shakeFor } from '../combat/Explosions';
import { calloutLine, pickCallout, type CalloutContact } from '../mission/callout';
import { UNIT_WEIGHT } from '../mission/gunnerBot';
import { describePlace, landmarks } from '../mission/landmarks';
import { VoiceBank } from '../audio/VoiceBank';
import { unvoicedLine, voiceKey, type VoiceLine } from '../audio/voiceLines';
import { MenuVoice, type MenuContext } from '../audio/menuLines';
import { battleLevel, battleMic, radioBlastGain, radioGunfire } from '../audio/radioBattle';
import type { Speaker } from '../mission/missionTypes';
import type { RadioLine } from '../mission/Radio';
import { killCamPose } from '../render/killCam';
import { toggleHold } from '../units/teamOrders';
import {
  applyCheckpoint,
  captureCheckpoint,
  gradeAfterRetries,
  offersRetry,
  type Checkpoint,
  type RunParts,
} from '../mission/checkpoint';
import { rateMission, ratingBreakdown, type MissionStats } from '../mission/stats';
import { FAULT_LINES, LESSONS, lessonById, type Lesson } from '../mission/trainingDef';
import {
  loadProgress,
  recordLesson,
  saveProgress,
  type TrainingProgress,
} from '../mission/trainingProgress';
import { briefingMap, gridRef, type MapGrid } from '../ui/briefingMap';
import {
  afterAction,
  holdStatus,
  incidentReport,
  missionTime,
  recordRows,
  timeline,
} from '../ui/reports';
import { edgeArrow } from '../ui/edgeArrow';
import type { FriendlyArrow } from '../ui/HUD';
import { ScreenFlow, type ScreenAction } from '../ui/screenFlow';
import { Screens, type CommsLine, type ScreenButton } from '../ui/Screens';
import { browserStorage, loadSettings, saveSettings, type Settings } from '../ui/settings';
import { DebugOverlay } from '../debug/DebugOverlay';
import { formatPlacement, mapOverlay, nextTourStop } from '../debug/mapOverlay';
import { HelicopterRenderer } from '../units/HelicopterRenderer';
import { AirRenderer } from '../render/AirRenderer';
import { CHEAT_KEYS, nextTimeScale, phaseFromUrl } from '../debug/cheats';
import { largestFootprint } from '../mission/clinic';
import type { MissionHost } from '../mission/MissionHost';
import type { UnitManager } from '../units/UnitManager';
import type { VehicleManager } from '../units/VehicleManager';
import type { EventBus } from './EventBus';
import { VehicleRenderer } from '../units/VehicleRenderer';
import { MAP } from '../world/MapData';
import type { ZoneId } from '../world/mapTypes';
import type { FailReason, GameEvents } from './events';
import { FixedStepper } from './FixedStepper';
import { Input } from './Input';
import { createRng } from './rng';

/** Where a burning fuel tank's flames sit, as fractions of its radius. */
const BURN_SPOTS: readonly (readonly [number, number])[] = [
  [0, 0],
  [0.55, 0.2],
  [-0.45, 0.4],
  [0.1, -0.55],
];

/** What the FCO calls each vehicle type (M11 Phase C). */
const VEHICLE_NOUN: Readonly<Partial<Record<string, string>>> = {
  truck: 'Truck',
  technical: 'Technical',
  apc: 'APC',
  aaa: 'AA truck',
};

/**
 * Owns every system and runs them in a fixed order (see PLAN.md §6).
 *
 * Two lifetimes: the static world, renderer, screens and input live for the whole page; a
 * "run" (event bus, soldiers, vehicles, mission script, guns, stats) is rebuilt by `newRun()`
 * on every restart (M8), so a retry starts exactly like the first attempt.
 */
export class Game {
  /** The screen state machine (M8): title → briefing → playing ⇄ paused → failed | complete. */
  /** Starts on the mission computer's self test (M10+), then the title. */
  readonly flow = new ScreenFlow('intro');

  private readonly renderer: Renderer;
  // The handcrafted map (PLAN.md §7.12): terrain, houses, collision, cover. Built once.
  private readonly w: StaticWorld = createWorld();
  private readonly terrain = this.w.terrain;
  private readonly collision = this.w.collision;
  private readonly world = this.w.world;
  /** Map-authoring overlay (F2) and placer (P): dev builds or `?debug=1` only. */
  private readonly overlay: DebugOverlay | null = null;
  private readonly effects: Effects;
  private readonly heliView = new HelicopterRenderer();
  /** Strike jets and AA emplacements (M8+ Phase E). */
  private readonly airView = new AirRenderer();
  private readonly infantryView = new InfantryRenderer();
  private readonly vehicleView = new VehicleRenderer();
  private readonly audio = new AudioEngine();
  private readonly gunship = new Gunship();
  private readonly sensor: Sensor;
  private readonly input: Input;
  private readonly hud: HUD;
  private readonly screens: Screens;
  private readonly stepper = new FixedStepper(CONFIG.loop.step, CONFIG.loop.maxFrame);
  private settings: Settings = loadSettings(browserStorage);

  // ---- One run of the mission (rebuilt by `newRun`). ----
  private bus!: EventBus<GameEvents>;
  private units!: UnitManager;
  private vehicles!: VehicleManager;
  /** The mission script and its radio (M7). */
  private host!: MissionHost;
  private stats!: MissionStats;
  /** The fuel depot's tanks (M8+ Phase D). */
  private depot!: Explosives;
  /** Enemy air defense (M8+ Phase E): AA, hull, missiles, flares. */
  private airDefense!: AirDefense;
  /** Seconds to the next missile-warning beep. */
  private beepLeft = 0;
  /** This run's seed and twists (M8+ Phase F); `?seed=` sets the first one (dev builds). */
  private seed = 0;
  private nextSeed: number | null = null;
  private roll!: TwistRoll;
  /** Ground fog left (s) and the pilot beacon's blink timer. */
  private fogLeft = 0;
  private fogTotal = 1;
  private beaconLeft = 0;
  private weapons!: Weapons;
  private projectiles!: Projectiles;
  private explosions!: Explosions;
  private air!: AirSupport;
  private spreadRng!: ReturnType<typeof createRng>;
  private sensorFx!: SensorFX;
  /** Zone the F3 look-test tour has parked the orbit over (null = following Ridgeback). */
  private tourStop: ZoneId | null = null;
  /** Orbit focus the mission asked for last (null: following Ridgeback). */
  private focus: ZoneId | null = null;
  /** Who the trigger belongs to: the guns or the strike being aimed. */
  private readonly trigger = new TriggerGate();
  /** Trigger state gathered per frame, consumed by the next fixed step. */
  private fireHeld = false;
  private fireClicks = 0;
  private sensorMode: SensorMode = 'white';
  private missionClock = 0;
  /** Seconds the "DANGER CLOSE" warning stays on screen. */
  private dangerCloseLeft = 0;

  /** Dev cheats (PLAN.md §7.18): time scale (kept across restarts). */
  private timeScale = 1;
  /** The controls overlay (`H`). */
  private help = false;
  /** True once the first run has been deployed (the HUD stays hidden behind title/briefing). */
  private deployed = false;
  private viewportHeight = window.innerHeight;
  private lastFrame = performance.now();
  private debug = new URLSearchParams(location.search).has('debug');
  private fps = 60;
  /** M10+ screens: when each phase began, Ridgeback's lowest health, the last radio lines. */
  private phaseLog: { id: string; at: number }[] = [];
  private teamLowest = 1;
  private comms: CommsLine[] = [];
  /** M11 Phase C: seconds until `C` works again, and the called target blinking in the feed. */
  private calloutCooldown = 0;
  /** `onAir` false while the FCO's line waits its turn on the radio; the blink starts with it. */
  private calloutMark: { at: Vector3; left: number; text: string; onAir: boolean } | null = null;
  private readonly marks = landmarks(MAP);
  /** M11 Phase E: the strike jet's camera, and what the HUD says about it this frame. */
  private readonly jetCam = new PerspectiveCamera(16, 16 / 9, 1, 6000);
  private killCam: { label: string; swapped: boolean } | null = null;
  /** M11 Phase F: the recorded radio voices (relative to the page, like every asset). */
  private readonly voices = new VoiceBank('voice/');
  /** The crew on the menu screens (M11+) and what the end screen is about. */
  private readonly menuVoice = new MenuVoice();
  private menuContext: MenuContext = {};
  /** Whose recorded line is on air (the fight around Ridgeback comes through theirs). */
  private voiceSpeaker: Speaker | null = null;
  /** The radio line whose clip was last started (a line keyed off-play is voiced on deploy). */
  private voicedLine: RadioLine | null = null;
  private readonly battleRng = createRng(2911);
  private voicesPreloading = false;
  /** Saved when each phase starts (M11 Phase A), with the run's log up to then. */
  private checkpoint: {
    cp: Checkpoint;
    phaseLog: { id: string; at: number }[];
    teamLowest: number;
  } | null = null;
  /** Checkpoint retries this attempt; each lowers the final grade one step. */
  private retries = 0;
  /** Seconds since the mission completed, holding the score screen for the last line. */
  private endHold = 0;
  /** The briefing map's grid, for grid references on the incident report. */
  private readonly grid: MapGrid = briefingMap(MAP).grid;
  /** M12: the training lesson being played (null: the mission), the saved lesson list, the
   * lesson's own clock (drill resets don't restart it), and a mistake waiting to reset the drill. */
  private lesson: Lesson | null = null;
  private progress: TrainingProgress = loadProgress(browserStorage);
  private lessonClock = 0;
  private pendingFault: FailReason | null = null;
  /** Smoothed CPU time of one frame (simulation + render submission + HUD), ms, for F1 (M10). */
  private cpuMs = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    hudRoot: HTMLElement,
    screenRoot: HTMLElement,
  ) {
    const ground = (x: number, z: number) => this.terrain.heightAt(x, z);
    this.sensor = new Sensor(this.gunship, this.terrain, window.innerWidth / window.innerHeight);

    this.renderer = new Renderer(canvas, this.sensor.camera);
    this.renderer.scene.add(this.world.root);
    this.renderer.scene.add(this.infantryView.root, this.vehicleView.mesh, this.heliView.mesh);
    this.renderer.scene.add(this.airView.root);
    this.effects = new Effects(ground, createRng(77));
    this.renderer.scene.add(this.effects.root);

    this.hud = new HUD(hudRoot);
    if (import.meta.env.DEV || this.debug) {
      this.overlay = new DebugOverlay(hudRoot, mapOverlay(MAP, this.world.cover.points), ground);
    }
    this.input = new Input(canvas);
    this.input.onLockChange = (locked) => this.go(locked ? 'lockGained' : 'lockLost');
    this.input.onFocusLost = () => this.go('lockLost');
    this.input.onHidden = (hidden) => this.audio.setHidden(hidden);
    this.input.onLockRefused = () =>
      this.screens.setLockHint('The browser needs a moment after Esc: click RESUME again.');

    this.screens = new Screens(screenRoot, MAP, this.settings);
    this.screens.onButton = (b) => this.button(b);
    this.screens.onSettings = (s) => this.applySettings(s, true);
    this.screens.onFocusMove = () => this.audio.beep(1700, 0.018, 0.035);
    this.screens.onHover = () => this.audio.play('uiHover');
    this.screens.onLesson = (id) => this.startLesson(id);
    // The self test (user: "more military style"): a radio-teletype warble while it types, an
    // avionics double beep per status.
    let blip = 0;
    this.screens.onBootType = (status) => {
      if (status) this.audio.play('uiBootOk');
      else {
        const m = CONFIG.menuAudio;
        this.audio.beep(dataBlipHz(blip++), m.bootBlipSeconds, m.bootBlipGain, 'sine');
      }
    };
    this.applySettings(this.settings, false);

    window.addEventListener('resize', () => this.resize());
    this.resize();
    if (import.meta.env.DEV || this.debug) this.nextSeed = seedFromUrl(location.search);
    this.newRun();
    void this.voices.loadManifest(); // M11 Phase F: which lines have a recorded clip
    this.go('lockLost'); // shows the title screen
  }

  /**
   * Starts a fresh run on the same world: new bus, soldiers, vehicles, mission, guns and stats
   * (seeded the same way every time), effects cleared, and the orbit back over the OP.
   */
  private newRun(newSeed = true, startAt?: string): void {
    this.effects.clear();
    this.endHold = 0;
    if (!startAt) {
      this.checkpoint = null; // a fresh attempt: no checkpoint yet, no retries used
      this.retries = 0;
    }
    // Every new run gets a new seed (its twists); a restart / retry replays the same one.
    if (newSeed) this.seed = this.nextSeed ?? Math.floor(Math.random() * 1e6);
    this.nextSeed = null;
    const cheats = import.meta.env.DEV || this.debug;
    const roll = rollTwists(this.seed, cheats ? twistsFromUrl(location.search) : []);
    const b = createBattle(this.w, roll, this.lesson?.def ?? null);
    this.pendingFault = null;
    this.roll = roll;
    this.bus = b.bus;
    this.units = b.units;
    this.vehicles = b.vehicles;
    this.host = b.host;
    this.stats = b.stats;
    this.phaseLog = [];
    this.teamLowest = 1;
    this.comms = [];
    b.host.radio.onLine = (l) => {
      const mark = this.calloutMark;
      if (mark && !mark.onAir && l.text === mark.text) {
        mark.onAir = true;
        mark.left = CONFIG.callout.markSeconds;
      }
      this.comms.push({ time: missionTime(this.missionClock), speaker: l.speaker, text: l.text });
      if (this.comms.length > CONFIG.ui.commsLines) this.comms.shift();
    };
    this.depot = b.depot;
    this.airDefense = b.airDefense;
    this.units.plane = this.gunship; // MANPADS teams launch at the gunship
    this.audio.setEnginesRunning(4);
    this.weapons = new Weapons();
    this.projectiles = new Projectiles();
    this.air = new AirSupport(createRng(8080));
    this.spreadRng = createRng(31337);
    this.sensorFx = new SensorFX();
    this.explosions = new Explosions(this.effects, this.sensor, this.sensorFx, this.bus, (c, r) =>
      this.units.targetsNear(c, r),
    );
    this.units.onMuzzleFlash = (p) => this.effects.muzzleFlash(p);
    this.tourStop = null;
    this.focus = null;
    this.fireHeld = false;
    this.fireClicks = 0;
    this.trigger.reset();
    this.sensorMode = 'white';
    this.missionClock = 0;
    this.dangerCloseLeft = 0;
    this.calloutCooldown = 0;
    this.calloutMark = null;
    this.help = false;
    this.fogLeft = 0;

    this.bus.on('dangerClose', () => (this.dangerCloseLeft = CONFIG.hud.dangerCloseSeconds));
    this.bus.on('radioKey', (e) => this.radioVoice(e.on, e.speaker, e.text));
    // A blast near Ridgeback while they talk comes through their radio (user idea, 2026-11-29).
    this.bus.on('impact', (e) => this.radioBlast(e.pos.x, e.pos.z));
    this.bus.on('enemyShell', (e) => this.radioBlast(e.x, e.z));
    // A lesson never fails (M12): a mistake resets the drill (on the next step, not mid-blast).
    this.bus.on('missionFailed', (e) => {
      if (this.lesson) this.pendingFault ??= e.reason;
      else this.fail(e.reason);
    });
    this.bus.on('civilianKilled', () => {
      if (this.lesson) this.pendingFault ??= 'civilian_casualties';
    });
    // Sounds react to events (M9, `soundMap.ts`); nobody else needs to know about audio.
    this.audio.radioHiss(false); // a line cut off by the restart
    wireSounds(this.bus, this.audio, (x, z) =>
      Math.hypot(x - this.sensor.aim.x, z - this.sensor.aim.z),
    );
    this.bus.on('strikeCalled', () => this.sensorFx.triggerSwitch()); // a radio-call blip
    // Air defense (M8+ Phase E): hits shake the feed and break it up with static.
    this.bus.on('hullHit', (e) => {
      this.sensor.addShake(e.by === 'missile' ? 0.9 : 0.3, e.by === 'missile' ? 0.6 : undefined);
      this.sensorFx.triggerSwitch();
    });
    this.bus.on('engineLost', () => {
      this.gunship.speedScale = CONFIG.airDefense.engineOutSpeed;
      this.sensor.jitterScale = CONFIG.airDefense.engineOutJitter;
      this.audio.setEnginesRunning(3);
    });
    // Twists (M8+ Phase F): enemy mortar rounds, a jammed 105 mm, ground fog.
    this.bus.on('enemyShell', (e) => {
      const at = new Vector3(e.x, this.terrain.heightAt(e.x, e.z), e.z);
      this.effects.explosion(at, WEAPONS['40'], true);
      const d = Math.hypot(e.x - this.sensor.aim.x, e.z - this.sensor.aim.z);
      this.sensor.addShake(shakeFor(WEAPONS['40'], d));
    });
    this.bus.on('gunJammed', (e) => this.weapons.guns['105'].jam(e.seconds));
    this.bus.on('fog', (e) => {
      this.fogLeft = this.fogTotal = e.seconds;
    });
    this.bus.on('flares', (e) => {
      if (e.result === 'empty') return;
      this.effects.flares(this.gunship.position, this.sensor.aim);
    });

    // `?phase=village` starts at a phase (dev builds or ?debug=1).
    this.host.start(
      startAt ??
        // A lesson puts Ridgeback where its first drill happens.
        (this.lesson?.def.phases[0].id ||
          (cheats
            ? phaseFromUrl(
                location.search,
                b.mission.phases.map((p) => p.id),
              )
            : undefined)),
    );
    const t = this.units.teamPosition;
    this.gunship.reset(t.x, t.z);
    // Calibration starts looking away from Ridgeback: finding their strobes is the first task
    // (so does the sensor lesson; a drill reset looks at Ridgeback).
    const away = this.lesson
      ? (!startAt && this.lesson.lookAway) || [0, 0]
      : this.host.mission.phaseIndex === 0
        ? CONFIG.mission.calibrationLookAway
        : [0, 0];
    this.sensor.reset(t.x + away[0], t.z + away[1]);
  }

  /** What a screen button does. */
  private button(b: ScreenButton): void {
    this.audio.unlock(); // browsers allow audio only after a user gesture
    this.preloadVoices();
    this.audio.play(b === 'back' || b === 'quit' ? 'uiBack' : 'uiClick');
    switch (b) {
      case 'begin':
        this.go('begin');
        break;
      case 'training':
        this.screens.setTraining(true, this.progress);
        this.menuContext = {};
        this.go('openTraining');
        break;
      case 'deploy':
      case 'resume':
        this.screens.setLockHint('');
        this.input.requestLock(); // aiming starts play (`lockGained`)
        break;
      case 'checkpoint':
        if (this.checkpoint) this.retryFromCheckpoint(this.checkpoint);
        this.go('restart');
        this.screens.setLockHint('');
        this.input.requestLock();
        break;
      case 'restart':
      case 'retry':
      case 'again':
        this.newRun(b === 'again'); // retry the same run; PLAY AGAIN rolls new events
        this.lessonClock = 0; // a lesson restarts from the top
        this.go('restart');
        this.screens.setLockHint('');
        this.input.requestLock();
        break;
      case 'powerOn':
        this.go('powerOn'); // the click above unlocked the audio: the self test types with sound
        break;
      case 'continue':
        this.go('continue');
        break;
      case 'settings':
        this.go('openSettings');
        break;
      case 'controls':
        this.go('openControls');
        break;
      case 'back':
        if (this.flow.state === 'lessons') {
          // Leaving training: the next BEGIN MISSION gets a fresh mission run.
          this.lesson = null;
          this.newRun(true);
          this.deployed = false;
          this.screens.setTraining(false, this.progress);
          this.go('closeTraining');
          break;
        }
        this.go(this.flow.state === 'controls' ? 'closeControls' : 'closeSettings');
        break;
      case 'quit':
        if (this.lesson) {
          // A lesson's LESSON LIST: back to the list (the run behind it is rebuilt on the next pick).
          this.deployed = false;
          this.screens.setTraining(true, this.progress);
          this.menuContext = {};
          this.go('quit');
          break;
        }
        // Back to the title: this run is thrown away, the next deploy is a fresh one.
        if (this.flow.state !== 'briefing') {
          this.newRun(true);
          this.deployed = false;
        }
        this.go('quit');
        break;
    }
  }

  /** M12: a lesson picked on the lesson list: build its run and start aiming. */
  private startLesson(id: string): void {
    const l = lessonById(id);
    if (!l) return;
    this.audio.unlock();
    this.preloadVoices();
    this.audio.play('uiClick');
    this.lesson = l;
    this.newRun(true);
    this.lessonClock = 0;
    this.screens.setLockHint('');
    this.input.requestLock(); // aiming starts play (`lockGained`)
  }

  /**
   * M12: a mistake in a lesson (Ridgeback, a villager, the clinic, the gunship lost) rebuilds
   * the run at the start of the current drill, and the FCO says what went wrong.
   */
  private resetDrill(reason: FailReason): void {
    const drill = this.host.mission.phase?.id;
    this.newRun(false, drill);
    this.host.radio.say('FCO', FAULT_LINES[reason], 4);
    this.sensorFx.triggerSwitch(); // the feed blinks: a fresh start
  }

  /** M12: a lesson completed: save its time and go back to the lesson list. */
  private finishLesson(l: Lesson): void {
    const r = recordLesson(this.progress, l.id, this.lessonClock);
    this.progress = r.progress;
    if (!saveProgress(browserStorage, this.progress)) {
      this.screens.setStorageHint(
        'This browser blocks saving: progress lasts until the page closes.',
      );
    }
    const course = LESSONS.every((x) => this.progress.best[x.id] !== undefined);
    this.screens.setTraining(true, this.progress, {
      id: l.id,
      seconds: this.lessonClock,
      first: r.first,
      best: r.best,
    });
    this.menuContext = { lesson: course && r.first ? 'course' : 'done' };
    this.deployed = false;
    this.go('complete');
    if (document.pointerLockElement) document.exitPointerLock();
  }

  private applySettings(s: Settings, save: boolean): void {
    this.settings = s;
    this.sensor.sensitivityScale = s.sensitivity;
    this.sensor.shakeScale = s.screenShake ? 1 : 0;
    this.renderer.setRenderScale(s.renderScale);
    this.audio.setVolumes(s);
    if (save && !saveSettings(browserStorage, s)) {
      this.screens.setStorageHint(
        'This browser blocks saving: settings last until the page closes.',
      );
    }
  }

  start(): void {
    const frame = (now: number) => {
      this.frame(now);
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  private frame(now: number): void {
    const cpuStart = performance.now();
    const elapsed = (now - this.lastFrame) / 1000;
    this.lastFrame = now;
    if (elapsed > 0) this.fps += (1 / elapsed - this.fps) * 0.05;

    if (this.flow.playing) this.handleInput();

    const steps = this.stepper.advance(elapsed * this.timeScale);
    for (let i = 0; i < steps; i++) this.update(CONFIG.loop.step);

    this.sensor.syncCamera();
    this.syncEffects();
    this.renderer.render(this.thermalFrame(now / 1000), this.killCamView());
    this.updateHud();
    this.audio.tuneEngine(engineTune(this.gunship.angle, now / 1000));
    // Missile warning: a fast beep while a missile is climbing at us.
    this.beepLeft -= elapsed;
    if (this.flow.playing && this.airDefense.inbound.length > 0 && this.beepLeft <= 0) {
      this.audio.beep(1250, 0.09);
      this.beepLeft = 0.3;
    }
    this.overlay?.render(this.sensor.camera, window.innerWidth, window.innerHeight);
    this.input.endFrame();
    this.cpuMs += (performance.now() - cpuStart - this.cpuMs) * 0.05;
  }

  /** One fixed simulation step (PLAN.md §6 update order). */
  private update(dt: number): void {
    // Paused (or in settings from the pause menu): the world holds still.
    const held = this.flow.state;
    if (this.deployed && (held === 'paused' || held === 'settings' || held === 'controls')) return;
    // Behind the title and end screens the orbit keeps drifting, but nobody fights.
    const playing = this.flow.playing;
    if (playing && this.pendingFault && this.host.mission.status !== 'complete')
      this.resetDrill(this.pendingFault);
    if (playing && this.lesson) this.lessonClock += dt;
    this.gunship.update(dt);
    this.sensor.update(dt);
    this.calloutCooldown = Math.max(0, this.calloutCooldown - dt);
    if (this.calloutMark && (this.calloutMark.left -= dt) <= 0) this.calloutMark = null;

    // Weapons: clicks gathered this frame count once (on the first step); hold counts every step.
    const shots = this.weapons.update(
      dt,
      this.sensor.weapon,
      playing && this.fireHeld,
      playing ? this.fireClicks : 0,
    );
    this.fireClicks = 0;
    for (let i = 0; i < shots; i++) this.fire(this.sensor.weapon);
    if (playing)
      for (const weapon of this.weapons.readied) this.bus.emit('weaponReady', { weapon });

    this.projectiles.update(dt, (s) =>
      this.explosions.detonate(s.to, WEAPONS[s.weapon], s.hitKind === 'ground'),
    );
    // Air strikes land on the ground under their marked point (PLAN.md §7.19).
    if (playing) {
      this.air.update(
        dt,
        (x, z, o) =>
          this.explosions.detonate(new Vector3(x, this.terrain.heightAt(x, z), z), o, true),
        // A falling bomb whistles down (heard wherever it lands, like the blast itself).
        (x, z, seconds) =>
          this.audio.playWhistle(
            seconds / this.timeScale,
            impactVolume(Math.hypot(x - this.sensor.aim.x, z - this.sensor.aim.z), 'bomb'),
          ),
      );
    }
    if (playing) {
      this.host.update(dt, this.sensor.aim);
      this.logPhase();
      this.units.update(dt);
      this.vehicles.update(dt);
      this.airDefense.update(dt, this.gunship, (from, to, n) => {
        this.units.burstFrom(from, { position: to }, n, 'enemy', true);
        const d = Math.hypot(from.x - this.sensor.aim.x, from.z - this.sensor.aim.z);
        this.audio.play('aaBurst', impactVolume(d));
      });
      this.followTeam();
      if (this.host.mission.status === 'complete') {
        // Let the last story line (the FCO's "wheels up") finish before the score screen.
        this.endHold += dt;
        if (!this.host.radio.storyPending || this.endHold >= CONFIG.radio.endHoldMax) {
          this.complete();
        }
      }
    }
    // The fuel depot: tanks that took enough damage go up in a fireball, then burn.
    this.depot.update(dt, (at) => this.explosions.detonate(at, TANK_BLAST, true));
    for (const { def, intensity } of this.depot.burning()) {
      // Flames across the whole tank top (a fire is ~2 m across; a tank ~9 m).
      for (const [ox, oz] of BURN_SPOTS) {
        this.burnAt.set(def.x + ox * def.radius, def.y + 3.5, def.z + oz * def.radius);
        this.effects.fire(this.burnAt, dt, 1.6 * intensity);
      }
    }
    if (playing) this.fogLeft = Math.max(0, this.fogLeft - dt);
    // The downed pilot's IR strobe (M8+ Phase F).
    const pilot = this.host.pilot;
    this.beaconLeft -= dt;
    if (pilot && pilot.state === 'down' && this.beaconLeft <= 0) {
      this.beaconLeft = 0.8;
      this.burnAt.set(pilot.x, this.terrain.heightAt(pilot.x, pilot.z) + 1, pilot.z);
      this.effects.beacon(this.burnAt);
    }
    // Missiles in flight leave a smoke trail; destroyed AA guns burn for a while.
    for (const m of this.airDefense.missiles)
      if (!m.done) this.effects.missileTrail(m.position, dt);
    for (const g of this.airDefense.guns) {
      if (!g.alive && g.deadFor < 40) this.effects.fire(g.position, dt, 1.5);
    }
    this.vehicleView.emitEffects(this.vehicles.vehicles, this.effects, dt);
    if (this.host.helicopter.state === 'destroyed')
      this.effects.fire(this.host.helicopter.position, dt);
    this.effects.update(dt);
    this.sensorFx.update(dt);
    this.dangerCloseLeft = Math.max(0, this.dangerCloseLeft - dt);
    if (playing) this.missionClock += dt;
  }

  /**
   * The orbit re-centers on Ridgeback once the team has walked away from the orbit center, or
   * glides over the zone the mission script asks for (`setOrbitFocus`).
   */
  private followTeam(): void {
    if (this.tourStop) return; // the F3 tour holds the orbit over a zone
    if (this.host.focus !== this.focus) {
      this.focus = this.host.focus;
      if (this.focus) {
        const [x, z] = MAP.zones[this.focus].center;
        this.gunship.setFocus(x, z);
      }
    }
    if (this.focus) return;
    const team = this.units.teamPosition;
    const c = this.gunship.targetCenter;
    if (Math.hypot(team.x - c.x, team.z - c.z) > CONFIG.ridgeback.followDistance) {
      this.gunship.setFocus(team.x, team.z);
    }
  }

  /** Aims every shell (shared with the headless gunner bot, M10). */
  private readonly shots = new ShotPlanner(this.w.collision);

  /** Fires one shell (PLAN.md §7.6): see `ShotPlanner` for the aiming and flight time. */
  private fire(id: WeaponId): void {
    const shot = this.shots.plan(
      id,
      this.gunship.position,
      this.gunship.center,
      this.sensor.aim,
      this.spreadRng,
    );
    if (!shot) return;
    this.projectiles.fire(id, shot.from, shot.to, shot.duration, shot.kind, shot.box);

    if (id === '105') this.sensor.addShake(CONFIG.sensor.recoilDeg); // the whole aircraft kicks
    this.bus.emit('shotFired', { weapon: id });
  }

  private readonly tracerHead = new Vector3();
  private readonly tracerDir = new Vector3();

  /** Per frame: soldiers, strobes and particle/tracer sprite buffers for the current view. */
  private syncEffects(): void {
    const heightPx = this.viewportHeight * this.renderer.webgl.getPixelRatio();
    this.infantryView.sync(this.units, heightPx, this.sensor.fovDeg);
    this.vehicleView.sync(this.vehicles.vehicles);
    this.heliView.sync(this.host.helicopter);
    this.airView.sync(
      this.air,
      (x, z) => this.terrain.heightAt(x, z),
      this.airDefense,
      this.gunship.position,
    );
    const g = CONFIG.groundFire;
    this.effects.sync(heightPx, this.sensor.fovDeg, this.gunship.position, (emit) => {
      this.projectiles.forEachActive((s) => {
        if (!WEAPONS[s.weapon].tracer) return;
        this.projectiles.positionOf(s, this.tracerHead);
        this.tracerDir.subVectors(s.to, s.from).normalize();
        emit(this.tracerHead, this.tracerDir);
      });
      // Air-support jets: a long hot streak crossing the feed.
      for (const j of this.air.jets) {
        if (!this.air.jetPosition(j, this.terrain.heightAt(j.x, j.z), this.tracerHead)) continue;
        this.tracerDir.set(Math.sin(j.heading), 0, Math.cos(j.heading));
        emit(
          this.tracerHead,
          this.tracerDir,
          CONFIG.airSupport.jetStreakLength,
          CONFIG.airSupport.jetStreakSize,
        );
      }
      // Small-arms tracers between the soldiers on the ground.
      for (const tr of this.units.tracers) {
        if (!tr.active || tr.age < 0) continue;
        this.tracerHead.lerpVectors(tr.from, tr.to, tr.age / tr.duration);
        this.tracerDir.subVectors(tr.to, tr.from).normalize();
        if (tr.heavy) emit(this.tracerHead, this.tracerDir, g.heavyTracerLength, g.heavyTracerSize);
        else emit(this.tracerHead, this.tracerDir, g.tracerLength, g.tracerSize);
      }
    });
  }

  private handleInput(): void {
    const { dx, dy: rawDy } = this.input.consumeMouse();
    const dy = this.settings.invertY ? -rawDy : rawDy;
    this.sensor.slew(dx, dy, this.viewportHeight);

    const clicks = this.input.consumeFireClicks();
    const wheel = this.input.consumeWheel();
    const weaponBefore = this.sensor.weapon;

    // T: aim a strike (gun run → bomb → back to the guns). While aiming, the trigger calls the
    // strike on the marked ground point and the wheel turns the gun run's direction.
    // C (M11 Phase C): ask the FCO for the biggest threat near Ridgeback.
    if (this.input.wasPressed('KeyC') && this.calloutCooldown <= 0) {
      this.callout();
      this.host.playerDid('callout');
    }
    // R (M11 Phase B): order Ridgeback to HOLD, or to MOVE on again.
    if (this.input.wasPressed('KeyR')) {
      const sq = this.units.squad;
      const o = toggleHold({ ordered: sq.ordered, scriptedHold: sq.arrived });
      sq.ordered = o.ordered;
      this.host.chatter.say(o.reply);
      this.host.playerDid(o.ordered ? 'order:hold' : 'order:move'); // training (M12)
    }
    if (this.input.wasPressed('KeyT')) {
      const before = this.air.mode;
      const mode = this.air.cycleMode();
      if (mode) this.host.playerDid(`aim:${mode}`);
      if (mode === 'gunrun' && before === null) {
        // Start with the run heading away from the aircraft (up the screen).
        const g = this.gunship.position;
        this.air.axis = Math.atan2(this.sensor.aim.x - g.x, this.sensor.aim.z - g.z);
      }
    }
    // The trigger belongs to the strike while aiming, and stays off the guns until released
    // after a strike is called (M8+ Phase A).
    const trigger = this.trigger.frame(this.air.mode !== null, this.input.isFireHeld, clicks);
    this.fireHeld = trigger.gunHeld;
    this.fireClicks += trigger.gunClicks;
    if (this.air.mode !== null) {
      if (wheel !== 0) {
        this.air.rotateAxis(Math.sign(wheel) * CONFIG.airSupport.axisStepRad);
        this.host.playerDid('turned');
      }
      if (trigger.strikeClicks > 0) {
        const { x, z } = this.sensor.aim;
        const axis = this.air.axis;
        // AA near the target (M8+ Phase E): enough of it and the pilot aborts; one gun may hit the jet.
        const threat = this.airDefense.strikeThreat(x, z);
        const aborted = threat >= CONFIG.airDefense.abortAt ? this.air.abort() : null;
        if (aborted) this.bus.emit('strikeAborted', { strike: aborted.id });
        const def = aborted ? null : this.air.call(x, z);
        if (def && threat > 0 && this.spreadRng() < CONFIG.airDefense.jetHitChance) {
          this.bus.emit('jetHit', { strike: def.id });
        }
        if (def) {
          const danger = this.units.friendlies.some(
            (f) =>
              f.alive &&
              footprintDistance(def, x, z, axis, f.position.x, f.position.z) < def.dangerClose,
          );
          this.bus.emit('strikeCalled', { strike: def.id, x, z, danger });
        }
      }
    } else if (wheel !== 0) {
      this.sensor.cycleWeapon(wheel > 0 ? 1 : -1);
      this.host.playerDid('cycled');
    }

    if (this.input.wasPressed('Digit1')) this.sensor.selectWeapon('25');
    if (this.input.wasPressed('Digit2')) this.sensor.selectWeapon('40');
    if (this.input.wasPressed('Digit3')) this.sensor.selectWeapon('105');
    if (this.input.wasPressed('KeyQ')) {
      this.sensor.cycleWeapon(1);
      this.host.playerDid('cycled');
    }
    // Calibration: "select the 40 mm" completes while the 40 mm is selected (the prompt clears
    // the flag, and the previous prompt left a different gun selected, so a key press is needed).
    this.host.playerDid(`weapon${this.sensor.weapon}`);
    if (this.sensor.weapon !== weaponBefore) {
      this.sensorFx.triggerSwitch();
      this.bus.emit('weaponSelected', { weapon: this.sensor.weapon });
      if (this.air.mode !== null) {
        this.air.mode = null; // picking a gun takes the trigger back from air support…
        this.fireHeld = false; // …but not this frame's press: wait for a release
        this.fireClicks = 0;
        this.trigger.frame(true, this.input.isFireHeld, 0);
      }
    }

    // F cycles WHT HOT → BLK HOT → NV; switching sensors flashes static like an optic switch.
    if (this.input.wasPressed('KeyF')) {
      this.sensorMode = nextSensorMode(this.sensorMode);
      this.sensorFx.triggerSwitch();
      this.host.playerDid('sensor');
      this.host.playerDid(`mode:${this.sensorMode}`);
    }
    // X: flares (M8+ Phase E) — decoy a missile in flight; wasted if nothing is inbound.
    if (this.input.wasPressed('KeyX')) this.airDefense.dropFlares(this.gunship);
    if (this.input.wasPressed('F1')) this.debug = !this.debug;
    if (this.input.wasPressed('KeyH')) {
      this.help = !this.help;
      this.host.playerDid('help');
    }
    if (this.overlay) {
      this.handleCheats();
      if (this.input.wasPressed('F2')) this.overlay.toggle();
      // F3: tour the orbit over each zone (for look tests), then back to following the team.
      if (this.input.wasPressed('F3')) {
        this.tourStop = nextTourStop(this.tourStop);
        if (this.tourStop) {
          const [x, z] = MAP.zones[this.tourStop].center;
          this.gunship.snapTo(x, z); // jump: the gimbal limit would clamp a far aim point
          this.sensor.aim.set(x, this.terrain.heightAt(x, z), z);
        }
      }
      // Placer: log the crosshair's ground point, ready to paste into MapData.
      if (this.input.wasPressed('KeyP')) {
        const a = this.sensor.aim;
        const text = formatPlacement(a.x, a.z);
        console.info('[placer]', text);
        navigator.clipboard?.writeText(text).catch(() => {});
        this.overlay.markPlaced(a.x, a.y, a.z, text);
        if (!this.overlay.visible) this.overlay.toggle();
      }
    }
    // With pointer lock the browser handles Esc (and we get a lock-change event); in drag mode we must.
    if (this.input.dragMode && this.input.wasPressed('Escape')) this.go('lockLost');
  }

  /** Dev cheats (PLAN.md §7.18); `overlay` exists exactly when cheats are allowed. */
  private handleCheats(): void {
    for (const [key, cheat] of Object.entries(CHEAT_KEYS)) {
      if (!this.input.wasPressed(key)) continue;
      switch (cheat) {
        case 'god':
          this.units.team.invulnerable = !this.units.team.invulnerable;
          this.host.helicopter.invulnerable = this.units.team.invulnerable;
          break;
        case 'skipPhase':
          this.host.skipPhase();
          this.lookAtTeam();
          break;
        case 'killAll':
          this.units.killAllEnemies();
          this.vehicles.destroyAll();
          break;
        case 'slower':
          this.timeScale = nextTimeScale(this.timeScale, -1);
          break;
        case 'faster':
          this.timeScale = nextTimeScale(this.timeScale, 1);
          break;
      }
    }
  }

  /** Jumps the orbit and the sensor to Ridgeback (phase skips, `?phase=`). */
  private lookAtTeam(): void {
    const t = this.units.teamPosition;
    this.gunship.snapTo(t.x, t.z); // jump: the gimbal limit would clamp a far aim point
    this.sensor.aim.set(t.x, this.terrain.heightAt(t.x, t.z), t.z);
  }

  /** Mission complete: Ridgeback is out. Freeze the fight and show the stats and rating. */
  private complete(): void {
    if (this.flow.ended) return;
    if (this.lesson) return this.finishLesson(this.lesson);
    const s = this.stats.summary(this.units.team.taken, this.missionClock, this.host.bonuses);
    const st = this.stats;
    const report = afterAction({
      summary: s,
      rating: gradeAfterRetries(rateMission(s), this.retries),
      retries: this.retries,
      breakdown: ratingBreakdown(s),
      killsBy: st.killsBy,
      shots: st.shots,
      strikes: st.strikes,
      teamLowest: this.teamLowest,
      hull: this.airDefense.hull / CONFIG.airDefense.hull,
    });
    const line = timeline(this.phaseLog, {
      at: this.missionClock,
      text: 'RIDGEBACK ABOARD · WHEELS UP',
      tone: 'go',
    });
    this.screens.setComplete(report, s.kills, line, this.events(), String(this.seed));
    this.menuContext = { grade: report.grade };
    this.go('complete');
    // The grade stamp lands (CSS animates it at the same delay).
    setTimeout(() => {
      if (this.flow.state === 'complete') this.audio.play('uiStamp');
    }, CONFIG.menuAudio.stampDelayMs);
    if (document.pointerLockElement) document.exitPointerLock();
  }

  private updateHud(): void {
    const s = this.sensor;
    this.hud.update({
      altitude: this.gunship.position.y,
      heading: this.gunship.headingDeg,
      range: s.slantRange,
      azimuth: s.relativeAzimuthDeg,
      depression: s.depressionDeg,
      aimX: s.aim.x,
      aimZ: s.aim.z,
      fov: s.fovDeg,
      weapon: s.weapon,
      guns: this.gunReadouts(),
      sensorMode: sensorModeLabel(this.sensorMode),
      clock: this.missionClock,
      arrows: this.friendlyArrows(),
      hull: hullLine(this.airDefense.hull, CONFIG.airDefense.hull, this.airDefense.engineLost),
      flares: flareLine(this.airDefense.flares, CONFIG.airDefense.flares),
      airAlert:
        this.airDefense.inbound.length > 0
          ? 'MISSILE LAUNCH · FLARES (X)'
          : this.airDefense.hull < CONFIG.airDefense.engineOutAt
            ? 'HULL CRITICAL'
            : '',
      help: this.help && this.flow.playing,
      kestrel: this.host.helicopter.alive
        ? kestrelLine(
            this.host.helicopter.hp,
            this.host.helicopter.maxHp,
            this.host.helicopter.underFire,
          )
        : '',
      team: this.units.team.value,
      teamMax: this.units.team.max,
      underFire: this.units.team.underFire,
      holding: this.units.squad.ordered,
      dangerClose: this.dangerCloseLeft > 0,
      air: this.airReadout(),
      objective: objectiveLine(this.host.mission.objective),
      subtitle:
        this.settings.subtitles && this.host.radio.current
          ? subtitleLine(this.host.radio.current.speaker, this.host.radio.current.text)
          : '',
      timers: this.host.mission.timers
        .filter((t) => t.left > 0)
        .map((t) => timerLine(t.label, t.left)),
      clinicMark: this.host.clinicMarkLeft > 0 ? this.clinicOutline() : null,
      calloutMark: this.calloutOutline(),
      killCam: this.killCam,
      debug: this.debug
        ? {
            fps: this.fps,
            cpuMs: this.cpuMs,
            gpuMs: this.renderer.gpuMs,
            calls: this.renderer.drawCalls,
            triangles: this.renderer.triangles,
            kills: this.stats.kills,
            enemies: this.units.aliveEnemies,
            vehicles: this.vehicles.alive,
            mission: this.host.mission.debugLine,
            cheats: `${this.units.team.invulnerable ? 'GOD ' : ''}${this.timeScale !== 1 ? `x${this.timeScale}` : ''}`,
          }
        : null,
    });
  }

  private readonly projected = new Vector3();
  private readonly burnAt = new Vector3();
  private readonly pilotAt = new Vector3();
  private readonly viewSpace = new Vector3();

  /** Edge arrows toward Ridgeback and Kestrel 6 while they are off-screen (M8). */
  private friendlyArrows(): FriendlyArrow[] {
    const out: FriendlyArrow[] = [];
    if (!this.flow.playing) return out;
    // While the kill cam is up (M11 Phase E), the arrows also keep out of its corner window.
    const k = CONFIG.killCam;
    const keepOut = this.killCam
      ? {
          ...CONFIG.hud.arrowKeepOut,
          bottomRight: [k.right + k.width + 8, k.bottom + k.height + 8] as const,
        }
      : CONFIG.hud.arrowKeepOut;
    const add = (p: Vector3, name: string) => {
      const cam = this.sensor.camera;
      const behind = this.viewSpace.copy(p).applyMatrix4(cam.matrixWorldInverse).z > 0;
      this.projected.copy(p).project(cam);
      const a = edgeArrow(
        this.projected.x,
        this.projected.y,
        behind,
        window.innerWidth,
        window.innerHeight,
        CONFIG.hud.arrowInsets,
        keepOut,
      );
      if (!a) return;
      const d = Math.hypot(p.x - this.sensor.aim.x, p.z - this.sensor.aim.z);
      out.push({ ...a, label: `${name} ${Math.round(d)} M` });
    };
    this.teamPoint.copy(this.units.teamPosition);
    this.teamPoint.y = this.terrain.heightAt(this.teamPoint.x, this.teamPoint.z) + 1;
    add(this.teamPoint, 'RIDGEBACK');
    if (this.host.helicopter.alive) add(this.host.helicopter.position, 'KESTREL 6');
    for (const m of this.airDefense.inbound.slice(0, 1)) add(m.position, 'MISSILE');
    if (this.calloutMark?.onAir) add(this.calloutMark.at, 'TARGET');
    const pilot = this.host.pilot;
    if (pilot && pilot.state === 'down') {
      this.pilotAt.set(pilot.x, this.terrain.heightAt(pilot.x, pilot.z) + 1, pilot.z);
      add(this.pilotAt, 'PILOT');
    }
    return out;
  }

  private readonly teamPoint = new Vector3();

  /** The protected clinic's outline in screen pixels (the "do not engage" marker). */
  private clinicOutline(): [number, number][] {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const out: [number, number][] = [];
    // The clinic itself (the biggest protected box), not its generator.
    const b = largestFootprint(this.world.protectedBoxes.map((i) => this.collision.boxes[i]))!;
    const c = Math.cos(b.rotY);
    const s = Math.sin(b.rotY);
    const pad = 3;
    for (const [sx, sz] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      const lx = sx * (b.half.x + pad);
      const lz = sz * (b.half.z + pad);
      // Local box frame → world (rotation about +y).
      const x = b.center.x + c * lx + s * lz;
      const z = b.center.z - s * lx + c * lz;
      this.projected.set(x, b.center.y + b.half.y, z).project(this.sensor.camera);
      out.push([((this.projected.x + 1) / 2) * w, ((1 - this.projected.y) / 2) * h]);
    }
    return out;
  }

  /** Strike lines, inbound callouts and the footprint preview (projected to screen pixels). */
  private airReadout() {
    const a = this.air;
    let preview: { points: [number, number][]; danger: boolean; civilians: boolean } | null = null;
    if (a.mode !== null && this.flow.playing) {
      const def = STRIKES[a.mode];
      const aim = this.sensor.aim;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const points: [number, number][] = [];
      for (const p of footprint(def, aim.x, aim.z, a.axis)) {
        this.projected
          .set(p.x, this.terrain.heightAt(p.x, p.z) + 0.5, p.z)
          .project(this.sensor.camera);
        points.push([((this.projected.x + 1) / 2) * w, ((1 - this.projected.y) / 2) * h]);
      }
      const danger = this.units.friendlies.some(
        (f) =>
          f.alive &&
          footprintDistance(def, aim.x, aim.z, a.axis, f.position.x, f.position.z) <
            def.dangerClose,
      );
      // M11 Phase D: villagers inside the blast (the strip or the circle) are flagged too.
      const reach = def.ordnance.blastRadius;
      const civilians = this.units.civilians.some(
        (c) =>
          c.alive &&
          footprintDistance(def, aim.x, aim.z, a.axis, c.position.x, c.position.z) < reach,
      );
      preview = { points, danger, civilians };
    }
    return {
      strikes: STRIKE_ORDER.map((id) => ({
        label: STRIKES[id].label,
        cooldownLeft: a.cooldownLeft(id),
        selected: a.mode === id,
      })),
      inbound: a.inbound().map((s) => ({ callsign: s.strike.callsign, eta: s.eta })),
      preview,
    };
  }

  private gunReadouts(): Record<WeaponId, GunReadout> {
    const out = {} as Record<WeaponId, GunReadout>;
    for (const id of WEAPON_ORDER) {
      const g = this.weapons.guns[id];
      out[id] = {
        label: g.def.label,
        fireMode: g.def.fireMode,
        status: g.status,
        rounds: g.rounds,
        capacity: g.def.capacity,
        heat: g.heat,
        reloadLeft: g.reloadLeft,
      };
    }
    return out;
  }

  /** Per-frame inputs to the sensor post-processing. `time` is real time (grain keeps moving when paused). */
  private thermalFrame(time: number) {
    const t = CONFIG.thermal;
    const nv = this.sensorMode === 'nv';
    const narrow = WEAPONS[WEAPON_ORDER[0]].fovDeg;
    const wide = WEAPONS[WEAPON_ORDER[WEAPON_ORDER.length - 1]].fovDeg;
    const grain = grainForFov(this.sensor.fovDeg, narrow, wide, t.grainNarrow, t.grainWide);
    return {
      time,
      mode: this.sensorMode,
      gamma: nv ? CONFIG.nightVision.gamma : t.gamma[this.sensor.weapon],
      grain: nv ? grain * CONFIG.nightVision.grainScale : grain,
      staticAmount: this.sensorFx.staticAmount,
      blurPx: this.sensorFx.blurPx,
      whiteout: this.sensorFx.whiteout,
      haze: CONFIG.twists.fogHaze * fogEnvelope(this.fogLeft, this.fogTotal, CONFIG.twists.fogFade),
    };
  }

  /** Mission failed (friendly fire, overrun, clinic, Kestrel 6): freeze the fight and show why. */
  private fail(reason: FailReason): void {
    if (this.flow.ended) return;
    const s = this.stats.summary(this.units.team.taken, this.missionClock, this.host.bonuses);
    const team = this.units.teamPosition;
    const last = this.comms[this.comms.length - 1];
    const report = incidentReport({
      reason,
      phase: this.host.mission.phase?.id,
      grid: gridRef(this.grid, team.x, team.z),
      seconds: this.missionClock,
      team: this.units.team.value / this.units.team.max,
      lastCall: last ? { speaker: last.speaker, text: last.text } : null,
    });
    const cp = this.checkpoint?.cp ?? null;
    this.screens.setFailed(
      report,
      recordRows(s),
      this.events(),
      String(this.seed),
      offersRetry(cp) ? cp.phase : null,
    );
    this.menuContext = { reason };
    this.go('fail');
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** The FCO's callout (M11 Phase C): pick, say it on the radio, and mark the target. */
  private callout(): void {
    const g = CONFIG.callout.groupRadius;
    const enemies = this.units.enemies.filter((e) => e.alive);
    const contacts: (CalloutContact & { at: Vector3 })[] = [];
    for (const e of enemies) {
      let cluster = 0;
      for (const o of enemies)
        if (Math.hypot(o.position.x - e.position.x, o.position.z - e.position.z) < g) cluster++;
      const { x, z } = e.position;
      contacts.push({
        kind: 'infantry',
        x,
        z,
        weight: UNIT_WEIGHT[e.def.type],
        cluster,
        at: e.position,
      });
    }
    for (const v of this.vehicles.vehicles) {
      if (!v.inUse || !v.alive || v.def.civilian) continue;
      const { x, z } = v.position;
      const noun = VEHICLE_NOUN[v.def.type] ?? 'Vehicle';
      contacts.push({
        kind: 'vehicle',
        x,
        z,
        weight: v.def.antiAir ? 3 : 2,
        cluster: 1,
        noun,
        at: v.position,
      });
    }
    for (const a of this.airDefense.guns) {
      if (!a.active || !a.alive) continue;
      const { x, z } = a.position;
      contacts.push({ kind: 'aa', x, z, weight: 3, cluster: 1, noun: 'AA gun', at: a.position });
    }
    const team = this.units.teamPosition;
    const c = pickCallout(contacts, team, CONFIG.callout.radius);
    const place = c ? describePlace(this.marks, c.x, c.z, team) : '';
    const text = calloutLine(c, team, this.units.squad.heading, place);
    // The blink waits for the line to go on air (see `newRun`'s `onLine`); a line that goes
    // stale in the queue never airs, and its mark runs out after the warning wait.
    this.calloutMark = c
      ? {
          at: c.at,
          left: CONFIG.callout.markSeconds + CONFIG.radio.warningMaxWait,
          text,
          onAir: false,
        }
      : null;
    this.host.radio.say('FCO', text, 2);
    this.calloutCooldown = CONFIG.callout.cooldown;
  }

  /** A diamond around the called target in screen pixels, or null (off screen: an edge arrow). */
  private calloutOutline(): [number, number][] | null {
    const m = this.calloutMark;
    if (!m?.onAir) return null;
    const cam = this.sensor.camera;
    if (this.viewSpace.copy(m.at).applyMatrix4(cam.matrixWorldInverse).z > 0) return null;
    this.projected.copy(m.at).project(cam);
    if (Math.abs(this.projected.x) > 1 || Math.abs(this.projected.y) > 1) return null;
    const x = ((this.projected.x + 1) / 2) * window.innerWidth;
    const y = ((1 - this.projected.y) / 2) * window.innerHeight;
    const r = CONFIG.hud.calloutMarkPx;
    return [
      [x, y - r],
      [x + r, y],
      [x, y + r],
      [x - r, y],
    ];
  }

  /** The kill cam (M11 Phase E): the jet's camera while one is in the air, `V` held swaps. */
  private killCamView() {
    const pose = this.flow.playing
      ? killCamPose(this.air, (x, z) => this.terrain.heightAt(x, z))
      : null;
    if (!pose) {
      this.killCam = null;
      return null;
    }
    const cam = this.jetCam;
    cam.position.copy(pose.position);
    cam.lookAt(pose.target);
    if (cam.fov !== pose.fovDeg) {
      cam.fov = pose.fovDeg;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
    const swap = this.input.isHeld('KeyV');
    if (swap) this.host.playerDid('killcam');
    this.killCam = { label: pose.label, swapped: swap };
    return { camera: cam, sensor: this.sensor.camera, swap };
  }

  /** Once the audio context exists (first click), decode every clip in the background. */
  private preloadVoices(): void {
    if (this.voicesPreloading || this.voices.size === 0) return;
    const decode = (d: ArrayBuffer) =>
      this.audio.decode(d) ?? Promise.reject(new Error('no audio'));
    if (!this.audio.ready) return;
    this.voicesPreloading = true;
    void this.voices.preloadAll(decode);
  }

  /**
   * A radio line keyed on or off (M11 Phase F): play its recorded clip if there is one (and the
   * setting is on), and keep the line on air until the clip ends. Lines without a clip, and
   * built ones (callouts), stay squelch and subtitle.
   */
  private radioVoice(on: boolean, speaker: Speaker, text: string): void {
    if (!on) {
      this.audio.stopVoice();
      this.voiceSpeaker = null;
      return;
    }
    if (!this.settings.voice) return;
    const key = voiceKey(speaker, text);
    if (!this.voices.has(key)) return;
    const radio = this.host.radio;
    const start = (b: AudioBuffer) => {
      if (radio.current?.text !== text || !this.flow.playing) return; // the line already ended
      const speech = this.audio.playVoice(b, OUTSIDE_NET.has(speaker));
      if (speech > 0) radio.holdFor(speech + CONFIG.voice.tail);
      this.voicedLine = radio.current;
      this.voiceSpeaker = speaker;
      const mic = this.micOf(speaker);
      if (mic) {
        const level = battleLevel(mic.underFire, this.enemiesNear(mic.x, mic.z));
        this.audio.radioGunfire(radioGunfire(this.battleRng, speech, level));
      }
    };
    const cached = this.voices.cached(key);
    if (cached) start(cached);
    else {
      const decode = (d: ArrayBuffer) =>
        this.audio.decode(d) ?? Promise.reject(new Error('no audio'));
      void this.voices.load(key, decode).then((b) => b && start(b));
    }
  }

  /** A menu screen's line (M11+): its clip on the crew intercom, if recorded and still on that screen. */
  private menuLine(line: VoiceLine, screen: string): void {
    if (!this.settings.voice || !this.audio.ready) return;
    const key = voiceKey(line.speaker, line.text);
    if (!this.voices.has(key)) return;
    const shown = performance.now();
    const start = (b: AudioBuffer) => {
      const wait = Math.max(0, CONFIG.menuAudio.voiceDelayMs - (performance.now() - shown));
      setTimeout(() => {
        if (this.flow.state === screen) this.audio.playVoice(b, OUTSIDE_NET.has(line.speaker));
      }, wait);
    };
    const cached = this.voices.cached(key);
    if (cached) start(cached);
    else {
      const decode = (d: ArrayBuffer) =>
        this.audio.decode(d) ?? Promise.reject(new Error('no audio'));
      void this.voices.load(key, decode).then((b) => b && start(b));
    }
  }

  /** Where a speaker's mic is on the ground (Ridgeback; Kestrel 6 at the LZ), or null. */
  private micOf(speaker: Speaker) {
    const t = this.units.teamPosition;
    const team = { x: t.x, z: t.z, underFire: this.units.team.underFire };
    return battleMic(speaker, team, this.host.helicopter);
  }

  /** Living enemies within `radioBattle.contactRadius` of (x, z). */
  private enemiesNear(x: number, z: number): number {
    const r = CONFIG.radioBattle.contactRadius;
    let n = 0;
    for (const e of this.units.enemies) {
      if (e.alive && Math.hypot(e.position.x - x, e.position.z - z) < r) n++;
    }
    return n;
  }

  /** A blast at (x, z): heard through the speaker's radio if they are on the ground and near it. */
  private radioBlast(x: number, z: number): void {
    if (!this.voiceSpeaker || !this.audio.voiceOnAir) return;
    const mic = this.micOf(this.voiceSpeaker);
    if (mic) this.audio.radioBlast(radioBlastGain(Math.hypot(x - mic.x, z - mic.z)));
  }

  private runParts(): RunParts {
    return {
      units: this.units,
      airDefense: this.airDefense,
      host: this.host,
      stats: this.stats,
      air: this.air,
      depot: this.depot,
    };
  }

  /**
   * M11 Phase A: rebuild the run on the same seed, start the checkpoint's phase, and put back
   * what the run had then (health, hull, engine, flares, downed AA, stats, clock, timeline).
   */
  private retryFromCheckpoint(saved: NonNullable<Game['checkpoint']>): void {
    const retries = this.retries + 1;
    this.newRun(false, saved.cp.phase);
    applyCheckpoint(saved.cp, this.runParts());
    if (saved.cp.engineOut) {
      this.gunship.speedScale = CONFIG.airDefense.engineOutSpeed;
      this.sensor.jitterScale = CONFIG.airDefense.engineOutJitter;
      this.audio.setEnginesRunning(3);
    }
    this.missionClock = saved.cp.clock;
    this.phaseLog = [...saved.phaseLog];
    this.teamLowest = saved.teamLowest;
    this.checkpoint = saved;
    this.retries = retries;
  }

  /** The run's events for the end screens (M8+ Phase F). */
  private events(): string[] {
    return describeRoll(this.roll).split(' · ');
  }

  /** Per step (M10+): note a new phase's start, and Ridgeback's lowest health. */
  private logPhase(): void {
    const id = this.host.mission.phase?.id;
    if (id && this.phaseLog[this.phaseLog.length - 1]?.id !== id) {
      this.phaseLog.push({ id, at: this.missionClock });
      // M11 Phase A: a phase start is a checkpoint (a lesson's drills reset on their own).
      const cp = this.lesson ? null : captureCheckpoint(this.runParts(), this.missionClock);
      if (cp && cp.phaseIndex > 0) {
        this.checkpoint = { cp, phaseLog: [...this.phaseLog], teamLowest: this.teamLowest };
      }
    }
    const team = this.units.team;
    this.teamLowest = Math.min(this.teamLowest, team.value / team.max);
  }

  /** The HOLD screen's status card, from the running game. */
  private holdSnapshot() {
    const gun = (id: WeaponId) => {
      const g = this.weapons.guns[id];
      return { status: g.status, heat: g.heat, rounds: g.rounds, capacity: g.def.capacity };
    };
    return holdStatus({
      objective: this.host.mission.objective,
      phase: this.lesson
        ? `LESSON ${this.lesson.number} · ${this.lesson.title}`
        : this.host.mission.phase?.id,
      seconds: this.lesson ? this.lessonClock : this.missionClock,
      team: this.units.team.value / this.units.team.max,
      hull: this.airDefense.hull / CONFIG.airDefense.hull,
      guns: { '25': gun('25'), '40': gun('40'), '105': gun('105') },
      flares: this.airDefense.flares,
      strikeCooldown: {
        gunrun: this.air.cooldownLeft('gunrun'),
        bomb: this.air.cooldownLeft('bomb'),
      },
    });
  }

  /** Feeds the screen state machine and shows whatever screen it lands on. */
  private go(action: ScreenAction): void {
    const before = this.flow.state;
    const state = this.flow.dispatch(action);
    const changed = state !== before;
    if (state === 'playing') this.deployed = true;
    // M10+: the screens carry their own status (HOLD card, reports), so the HUD shows only in flight.
    this.hud.show(state === 'playing');
    // A lesson shows its own clock (a drill reset restarts the run's, M12).
    const clock = this.lesson ? this.lessonClock : this.missionClock;
    this.screens.setMissionTime(this.deployed ? clock : null);
    if (state === 'paused') this.screens.setHold(this.holdSnapshot(), this.comms);
    this.screens.show(state);
    // The engine drone: far off on the title and briefing, full in the air, muffled behind menus.
    this.audio.setEngineMode(
      state === 'playing'
        ? 'on'
        : state === 'boot' || state === 'intro'
          ? 'off'
          : this.deployed && state !== 'title'
            ? 'muffled'
            : 'distant',
    );
    this.audio.radioAllowed = state === 'playing';
    this.audio.menuBed = state !== 'playing' && state !== 'boot' && state !== 'intro';
    // Menus cut the radio voice (the subtitle resumes); any screen change cuts a menu line.
    if (state !== 'playing' || changed) this.audio.stopVoice();
    // The mission's first line goes on air when the run is set up (behind the menus): voice it now.
    if (changed && state === 'playing') {
      const line = unvoicedLine(this.host.radio.current, this.voicedLine);
      if (line) this.radioVoice(true, line.speaker, line.text);
    }
    if (changed && state !== 'playing' && state !== 'boot') {
      this.audio.play('uiScreen');
      const line = this.menuVoice.lineFor(state, this.menuContext, performance.now() / 1000);
      if (line) this.menuLine(line, state);
    }
    this.input.consumeMouse(); // drop movement made while not aiming
    this.input.dropPresses(); // a screen's soft key (e.g. [1] RESUME) is not a flight key
    this.input.consumeFireClicks(); // the click that starts / resumes the game isn't a shot
    this.fireClicks = 0;
    this.fireHeld = false;
  }

  private resize(): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.viewportHeight = h;
    // A move to a screen with another pixel ratio changes the render ratio too.
    this.renderer.setRenderScale(this.settings.renderScale);
    this.renderer.setSize(w, h);
    this.sensor.setAspect(w / h);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
  }
}
