import { CONFIG } from '../config';
import type { FailReason } from '../core/events';
import type { Vec2 } from '../world/mapTypes';
import { walkTimeout } from './missionDef';
import type { Action, MissionDef, Phase, Speaker, Step } from './missionTypes';
import {
  activateAA,
  anyOf,
  allOf,
  clearFlag,
  completeMission,
  enemiesBelow,
  flag,
  launchMissile,
  markClinic,
  moveTeam,
  nextPhase,
  say,
  setObjective,
  spawnConvoy,
  spawnWave,
  teamReached,
  timeInPhase,
  timeInStep,
  vehiclesDestroyed,
} from './script';

/**
 * The training course (M12, PLAN.md §10): nine lessons, each a small `MissionDef` played on the
 * real map by the same runner as the mission. A lesson's phases are its **drills**: a mistake
 * (hitting Ridgeback, a villager, the clinic, losing the gunship) never fails the lesson, the
 * game rebuilds the run at the start of the drill instead and the FCO says why (`FAULT_LINES`).
 *
 * Every step waits for the player (a game-raised flag, or the targets being dead) and repeats
 * its hint until they do it, so nothing can soft-lock. Flags the game raises: `located`
 * (crosshair on Ridgeback), `weapon25|40|105` (that gun selected), `cycled` (Q / wheel),
 * `mode:white|black|nv` (F), `help` (H), `order:hold|move` (R), `callout` (C), `aim:gunrun|bomb`
 * (T), `turned` (wheel while aiming a run), `killcam` (V while a jet is up), `onClinic`,
 * plus the host's `fired:<gun>`, `kill:<gun>`, `strike:<id>`, `decoyed`, `dangerClose`.
 */
export interface Lesson {
  /** `lesson1` … `lesson9` (saved progress, `?lesson=`). */
  readonly id: string;
  readonly number: number;
  readonly title: string;
  /** One line for the lesson list. */
  readonly summary: string;
  /** The keys it teaches, as key caps. */
  readonly keys: readonly string[];
  readonly def: MissionDef;
  /** The sensor starts this far from Ridgeback ([x, z] m); default: on them. */
  readonly lookAway?: Vec2;
}

/**
 * `teamFires`: Ridgeback shoots back as in the mission. Only the lessons about working with
 * them; everywhere else they hold fire, or they kill the player's targets before the player
 * has tried the weapon (play test, 2026-12-02).
 */
interface LessonOptions {
  readonly lookAway?: Vec2;
  readonly teamFires?: boolean;
}

/** A hint the FCO repeats while the step waits. */
const hint = (text: string, speaker: Speaker = 'FCO') => ({
  every: CONFIG.training.remindSeconds,
  actions: [say(speaker, text)] as Action[],
});

/** A drill (one phase) with Ridgeback at `at`. */
const drill = (
  id: string,
  objective: string,
  at: Vec2,
  onEnter: Action[],
  steps: Step[],
): Phase => ({ id, objective, teamStart: at, onEnter, steps });

const lesson = (
  n: number,
  title: string,
  summary: string,
  keys: string[],
  phases: Phase[],
  { lookAway, teamFires = false }: LessonOptions = {},
): Lesson => ({
  id: `lesson${n}`,
  number: n,
  title,
  summary,
  keys,
  def: { id: `training${n}`, phases, teamHoldsFire: !teamFires },
  ...(lookAway ? { lookAway } : {}),
});

// Where the drills happen (map coordinates, MapData.ts).
const OP: Vec2 = [-660, 170];
const FARM: Vec2 = [-470, 139]; // end of the OP → fields walk, the farmhouse just north
const CROSSROADS: Vec2 = [312, 28];
const SQUARE: Vec2 = [-12, 32];

export const LESSONS: readonly Lesson[] = [
  lesson(
    1,
    'SENSOR',
    'Aim the sensor, find Ridgeback’s strobes, switch the three sensor modes.',
    ['MOUSE', 'F', 'H', 'ESC'],
    [
      drill(
        'sensor',
        'Find Ridgeback: crosshair on the strobes',
        OP,
        [
          say(
            'FCO',
            'Lantern, FCO. Training run, lesson one: the sensor. The mouse moves it. The picture is heat: warm things glow.',
          ),
        ],
        [
          {
            note: 'find',
            when: timeInPhase(3),
            do: [
              clearFlag('located'),
              say(
                'FCO',
                'Find Ridgeback. Four blinking strobes at the observation post. Put the crosshair on them.',
              ),
            ],
          },
          {
            note: 'black',
            when: flag('located'),
            remind: hint('Still looking? Four blinking strobes. Slew onto them.'),
            do: [
              clearFlag('mode:black'),
              setObjective('Switch to black-hot (F)'),
              say(
                'FCO',
                'Good eyes. Strobes mean friendly: never fire near them. Now press F for black-hot. Warm things turn dark.',
              ),
            ],
          },
          {
            note: 'nv',
            when: flag('mode:black'),
            remind: hint('Press F to switch the sensor mode.'),
            do: [
              clearFlag('mode:nv'),
              setObjective('Switch to night vision (F)'),
              say(
                'FCO',
                'F again: night vision. It shows light, not heat. Fires and lamps stand out.',
              ),
            ],
          },
          {
            note: 'white',
            when: flag('mode:nv'),
            remind: hint('F again for night vision.'),
            do: [
              clearFlag('mode:white'),
              setObjective('Back to white-hot (F)'),
              say('FCO', 'Once more, back to white-hot. Use whichever mode reads best.'),
            ],
          },
          {
            note: 'help',
            when: flag('mode:white'),
            remind: hint('F once more, back to white-hot.'),
            do: [
              clearFlag('help'),
              setObjective('Show the controls (H)'),
              say('FCO', 'Press H. It shows every control over the feed. H again hides it.'),
            ],
          },
          {
            note: 'done',
            when: flag('help'),
            remind: hint('Press H for the controls.'),
            do: [
              say(
                'FCO',
                'If the browser will not hold the mouse, hold the right button and drag to aim. Escape pauses. Lesson complete.',
              ),
              completeMission(),
            ],
          },
        ],
      ),
    ],
    { lookAway: CONFIG.mission.calibrationLookAway },
  ),

  lesson(
    2,
    '25 MM',
    'Hold the trigger on the two-five: troops in cover, then a walking group.',
    ['1', 'LMB'],
    [
      drill(
        'standing',
        'Select the 25 mm (1)',
        FARM,
        [
          say(
            'FCO',
            'Lesson two: the two-five. Fast, precise, a small blast. The safest gun near friendlies.',
          ),
        ],
        [
          { note: 'select', when: timeInPhase(2), do: [clearFlag('weapon25')] },
          {
            note: 'troops',
            when: flag('weapon25'),
            remind: hint('Key 1 for the two-five.'),
            do: [
              spawnWave('fields:8', 4),
              setObjective('Kill the troops at the farmhouse'),
              say(
                'FCO',
                'Troops by the farmhouse, just north of Ridgeback. Hold the left button for a burst and walk it onto them.',
              ),
            ],
          },
          {
            note: 'cleared',
            when: enemiesBelow(1),
            remind: hint('Farmhouse, north of the strobes. Hold the trigger.'),
            do: [say('FCO', 'Good hits.'), nextPhase()],
          },
        ],
      ),
      drill(
        'moving',
        'Kill the group in the tree line',
        FARM,
        [
          spawnWave('fields_treeline', 5),
          say(
            'FCO',
            'Now movers. A group is walking down the tree line from the north. Aim a little ahead of them.',
          ),
        ],
        [
          {
            note: 'cleared',
            when: enemiesBelow(1),
            remind: hint('Tree line, north. They are walking south.'),
            do: [
              say(
                'FCO',
                'Watch the gun panel: long bursts overheat the two-five. Short bursts keep it firing. Lesson complete.',
              ),
              completeMission(),
            ],
          },
        ],
      ),
    ],
  ),

  lesson(
    3,
    '40 MM & LEAD',
    'The forty’s shells take time to fall: hit runners by aiming ahead.',
    ['2', 'LMB'],
    [
      drill(
        'runners',
        'Select the 40 mm (2)',
        FARM,
        [
          say(
            'FCO',
            'Lesson three: the forty. One round at a time, a bigger blast, five rounds to a clip.',
          ),
        ],
        [
          { note: 'select', when: timeInPhase(2), do: [clearFlag('weapon40')] },
          {
            note: 'spawn',
            when: flag('weapon40'),
            remind: hint('Key 2 for the forty.'),
            do: [
              spawnWave('fields_hedge', 5),
              setObjective('Kill the group on the hedge line'),
              say(
                'FCO',
                'From up here a shell takes seconds to land. A group is moving along the hedge south of Ridgeback. Aim where they will be.',
              ),
            ],
          },
          {
            note: 'cleared',
            when: enemiesBelow(1),
            remind: hint('South of the strobes, along the hedge. Lead them.'),
            do: [
              say(
                'FCO',
                'Good shooting. After five rounds the forty reloads: the gun panel shows the count. Lesson complete.',
              ),
              completeMission(),
            ],
          },
        ],
      ),
    ],
  ),

  lesson(
    4,
    '105 MM & VEHICLES',
    'The big gun against a technical and an APC; cycle the guns with Q or the wheel.',
    ['3', 'Q', 'WHEEL'],
    [
      drill(
        'technical',
        'Select the 105 mm (3)',
        CROSSROADS,
        [
          say(
            'FCO',
            'Lesson four: the one-oh-five. It kills armor and whole groups, but the blast is wide and the reload is long. Never near Ridgeback.',
          ),
        ],
        [
          { note: 'select', when: timeInPhase(2), do: [clearFlag('weapon105')] },
          {
            note: 'spawn',
            when: flag('weapon105'),
            remind: hint('Key 3 for the one-oh-five.'),
            do: [
              spawnConvoy('east_convoy', ['technical'], 'tech'),
              setObjective('Destroy the technical on the east road'),
              say(
                'FCO',
                'A technical is coming west on the east road toward the crossroads. One good hit stops it.',
              ),
            ],
          },
          {
            note: 'cycle',
            when: vehiclesDestroyed('tech'),
            remind: hint('East road, coming west. Lead it.'),
            do: [
              clearFlag('cycled'),
              setObjective('Cycle the guns (Q or the mouse wheel)'),
              say('FCO', 'Good kill. Q or the mouse wheel steps through the guns. Try it.'),
            ],
          },
          {
            note: 'cycled',
            when: flag('cycled'),
            remind: hint('Q or the mouse wheel changes the gun.'),
            do: [nextPhase()],
          },
        ],
      ),
      drill(
        'apc',
        'Destroy the APC on the north road',
        CROSSROADS,
        [
          spawnConvoy('north_convoy', ['apc'], 'apc'),
          say(
            'FCO',
            'An APC on the north road. Armor shrugs off the two-five. Use the one-oh-five, or many forty hits.',
          ),
        ],
        [
          {
            note: 'destroyed',
            when: allOf(vehiclesDestroyed('apc'), enemiesBelow(1)),
            remind: hint('North road, coming south. Finish anyone who gets out.'),
            do: [say('FCO', 'That is how armor dies. Lesson complete.'), completeMission()],
          },
        ],
      ),
    ],
  ),

  lesson(
    5,
    'FRIEND, FOE, CIVILIAN',
    'Strobes, villagers and the protected clinic: fight in the village without hurting them.',
    ['1'],
    [
      drill(
        'village',
        'Find Ridgeback on the square',
        SQUARE,
        [
          say(
            'FCO',
            'Lesson five: who is who. Ridgeback wears strobes. Villagers glow cooler and carry no rifle. Hitting either is the worst thing we can do.',
          ),
        ],
        [
          { note: 'find', when: timeInPhase(2), do: [clearFlag('located')] },
          {
            note: 'clinic',
            when: flag('located'),
            remind: hint('Ridgeback is on the village square. Find the strobes.'),
            do: [
              markClinic(10),
              clearFlag('onClinic'),
              setObjective('Look at the marked clinic'),
              say(
                'FCO',
                'The marked building is the clinic. It is protected. Never fire on it or close to it.',
              ),
            ],
          },
          {
            note: 'villagers',
            when: flag('onClinic'),
            remind: hint('The clinic is the marked building on the square.'),
            do: [
              setObjective('Watch the streets'),
              say(
                'FCO',
                'People walk these streets. No rifle and a softer glow: a villager. Let them go. When shooting starts they run for doors.',
              ),
            ],
          },
          {
            note: 'enemy',
            when: timeInStep(10),
            do: [
              spawnWave('village_west', 4),
              setObjective('Kill the enemy on the west street, spare the villagers'),
              say(
                'FCO',
                'Enemy coming in on the west street. Use the two-five near the square: its blast is small. A round close to Ridgeback flashes DANGER CLOSE.',
              ),
            ],
          },
          {
            note: 'cleared',
            when: enemiesBelow(1),
            remind: hint('West street, coming toward the square. Check your target.'),
            do: [
              say('FCO', 'Clean work. When in doubt, hold fire. Lesson complete.'),
              completeMission(),
            ],
          },
        ],
      ),
    ],
  ),

  lesson(
    6,
    'WORKING WITH RIDGEBACK',
    'Order Ridgeback to hold and move with R; ask the FCO for the biggest threat with C.',
    ['R', 'C'],
    [
      drill(
        'orders',
        'Order Ridgeback to hold (R)',
        OP,
        [
          moveTeam('route_op_fields'),
          say(
            'FCO',
            'Lesson six: working with Ridgeback. They are moving. Press R and they hold where they are.',
          ),
        ],
        [
          { note: 'hold', when: timeInPhase(2), do: [clearFlag('order:hold')] },
          {
            note: 'move',
            when: flag('order:hold'),
            remind: hint('Press R: Ridgeback halts.'),
            do: [
              clearFlag('order:move'),
              setObjective('Send Ridgeback on (R)'),
              say('FCO', 'They hold and fight from there. Press R again to send them on.'),
            ],
          },
          {
            note: 'contacts',
            when: flag('order:move'),
            remind: hint('R again: Ridgeback moves on.'),
            do: [
              spawnWave('fields_treeline', 4),
              spawnWave('fields:10', 3),
              setObjective('Wait for contacts'),
              say('NAV', 'Movement north and south of Ridgeback.'),
            ],
          },
          {
            note: 'callout',
            when: timeInStep(8),
            do: [
              clearFlag('callout'),
              setObjective('Ask the FCO for the biggest threat (C)'),
              say(
                'FCO',
                'Lost track? Press C. I call the biggest threat near Ridgeback and mark it in the feed.',
              ),
            ],
          },
          {
            note: 'kill',
            when: flag('callout'),
            remind: hint('Press C for a target call.'),
            do: [
              setObjective('Kill every contact'),
              say(
                'FCO',
                'The diamond marks the target. Off screen, an arrow at the edge points to it.',
              ),
            ],
          },
          {
            note: 'cleared',
            when: enemiesBelow(1),
            remind: hint('Contacts left. C for a call.'),
            do: [
              say('FCO', 'Good. Press C whenever you lose the picture. Lesson complete.'),
              completeMission(),
            ],
          },
        ],
      ),
    ],
    { teamFires: true },
  ),

  lesson(
    7,
    'AIR SUPPORT',
    'Aim and turn a gun run, call it, watch the kill cam; then drop a bomb.',
    ['T', 'WHEEL', 'LMB', 'V'],
    [
      drill(
        'gunrun',
        'Aim the gun run (T)',
        FARM,
        [
          spawnWave('fields:1', 6),
          say(
            'FCO',
            'Lesson seven: air support. Hammer flies a gun run, Sabre drops a bomb. Press T to aim the gun run.',
          ),
        ],
        [
          { note: 'aim', when: timeInPhase(2), do: [clearFlag('aim:gunrun')] },
          {
            note: 'turn',
            when: flag('aim:gunrun'),
            remind: hint('Press T to aim the gun run.'),
            do: [
              clearFlag('turned'),
              setObjective('Turn the run (mouse wheel)'),
              say(
                'FCO',
                'The strip on the ground is where the rounds land. Turn it with the mouse wheel.',
              ),
            ],
          },
          {
            note: 'call',
            when: flag('turned'),
            remind: hint('Mouse wheel turns the run.'),
            do: [
              clearFlag('strike:gunrun'),
              setObjective('Call the run on the troops north of Ridgeback (click)'),
              say(
                'FCO',
                'Lay it on the troops north of Ridgeback and click to call it. If the strip turns red, Ridgeback is too close.',
              ),
            ],
          },
          {
            note: 'killcam',
            when: flag('strike:gunrun'),
            remind: hint('T for the run, then click on the troops.'),
            do: [
              clearFlag('killcam'),
              setObjective('Hold V for the kill cam'),
              say(
                'FCO',
                'Hammer is in. The corner window is his gun camera. Hold V to see it full screen.',
              ),
            ],
          },
          // The jet is only up for a few seconds: move on either way.
          { note: 'pass', when: anyOf(flag('killcam'), timeInStep(14)), do: [nextPhase()] },
        ],
      ),
      drill(
        'bomb',
        'Call the bomb (T, T, click)',
        FARM,
        [
          spawnWave('fields:6', 5),
          say(
            'FCO',
            'Now the bomb. Press T until the circle shows, put it on the group by the tree line, and click.',
          ),
        ],
        [
          { note: 'aim', when: timeInPhase(1), do: [clearFlag('strike:bomb')] },
          {
            note: 'falling',
            when: flag('strike:bomb'),
            remind: hint('T until the circle shows, then click on the group.'),
            do: [
              setObjective('Finish the rest with the guns'),
              say('FCO', 'Bomb away. It takes a few seconds to fall. Finish what is left.'),
            ],
          },
          {
            note: 'cleared',
            when: enemiesBelow(1),
            remind: hint('Enemy left north of Ridgeback.'),
            do: [
              say(
                'FCO',
                'Strikes need a long time to come back. The panel shows when each one is ready. Lesson complete.',
              ),
              completeMission(),
            ],
          },
        ],
      ),
    ],
  ),

  lesson(
    8,
    'THREATS TO THE GUNSHIP',
    'Flare a missile with X, then kill the AA gun that is wearing down the hull.',
    ['X', '3'],
    [
      drill(
        'missile',
        'Flare the missile (X)',
        FARM,
        [
          say(
            'FCO',
            'Lesson eight: threats to us. A missile climbs fast. You hear a warning tone and see MISSILE LAUNCH. That is when you press X for flares.',
          ),
        ],
        [
          {
            note: 'launch',
            when: timeInPhase(11), // after the FCO's explanation (a launch call would cut it)
            do: [clearFlag('decoyed'), launchMissile([-520, -116])],
          },
          {
            note: 'decoyed',
            when: flag('decoyed'),
            remind: {
              every: CONFIG.training.remindSeconds,
              actions: [
                say('FCO', 'Another one. X for flares when you hear the tone.'),
                launchMissile([-380, -104]),
              ],
            },
            do: [
              say(
                'FCO',
                'Flares took it. You carry only a few: the count is in the panel on the left.',
              ),
              nextPhase(),
            ],
          },
        ],
      ),
      drill(
        'aa',
        'Destroy the AA gun north of the fields',
        FARM,
        [
          activateAA('aa_ridge'),
          say(
            'FCO',
            'Triple-A on the ridge north of the fields. Every burst that hits wears down the hull. Kill it with the one-oh-five.',
          ),
        ],
        [
          {
            note: 'destroyed',
            when: flag('aaDown:aa_ridge'),
            remind: hint('The AA gun is on the ridge north of the fields. Look for its tracers.'),
            do: [
              say(
                'FCO',
                'Gun down. Hull damage never repairs, and an engine lost slows our orbit. Lesson complete.',
              ),
              completeMission(),
            ],
          },
        ],
      ),
    ],
  ),

  lesson(
    9,
    'FINAL EXERCISE',
    'Cover Ridgeback across the fields to the bridge with everything you have learned.',
    ['ALL'],
    [
      drill(
        'final',
        'Cover Ridgeback to the bridge',
        OP,
        [
          moveTeam('route_op_fields'),
          spawnWave('fields_treeline', 5),
          say(
            'FCO',
            'Final exercise. Ridgeback crosses the fields to the bridge. Keep them covered. Everything you learned is in play.',
          ),
        ],
        [
          {
            note: 'hedge',
            when: timeInPhase(15),
            do: [spawnWave('fields_hedge', 4), say('NAV', 'Movement on the hedge line, south.')],
          },
          {
            note: 'farm',
            when: teamReached('route_op_fields'),
            timeout: walkTimeout('route_op_fields'),
            do: [
              moveTeam('route_fields_bridge'),
              spawnWave('fields:2', 5),
              spawnWave('fields:7', 4),
              launchMissile([-320, -108]),
            ],
          },
          {
            note: 'bridge',
            when: allOf(teamReached('route_fields_bridge'), enemiesBelow(1)),
            timeout: walkTimeout('route_fields_bridge') + 120,
            remind: hint('Enemy still near Ridgeback. C for a target call.'),
            do: [
              say(
                'FCO',
                'Ridgeback is at the bridge. That is the course, Lantern. You are ready for Varesh Valley.',
              ),
              completeMission(),
            ],
          },
        ],
      ),
    ],
    { teamFires: true },
  ),
];

/** Every flag the game raises for the player's actions (a headless bot raises them all). */
export const TRAINING_FLAGS = [
  'located',
  'weapon25',
  'weapon40',
  'weapon105',
  'cycled',
  'mode:white',
  'mode:black',
  'mode:nv',
  'help',
  'order:hold',
  'order:move',
  'callout',
  'aim:gunrun',
  'aim:bomb',
  'turned',
  'killcam',
  'onClinic',
  'strike:gunrun',
  'strike:bomb',
  'decoyed',
] as const;

/** A lesson by id, or undefined. */
export function lessonById(id: string): Lesson | undefined {
  return LESSONS.find((l) => l.id === id);
}

/**
 * What the FCO says when a mistake resets the drill (M12: training never fails). Voiced like
 * every other line.
 */
export const FAULT_LINES: Readonly<Record<FailReason, string>> = {
  friendly_fire: 'Check fire! That was Ridgeback. The strobes are friendly. Resetting the drill.',
  civilian_casualties:
    'Check fire. That was a villager: no rifle, a cooler glow. Resetting the drill.',
  civilian_hit: 'Check fire. That was a civilian vehicle. Resetting the drill.',
  clinic_hit: 'Check fire. The clinic is protected: never fire on it. Resetting the drill.',
  gunship_lost:
    'We took too many hits. In a real fight we would be going down. Resetting the drill.',
  helicopter_friendly_fire: 'Check fire. That was a friendly aircraft. Resetting the drill.',
  helicopter_lost: 'We lost the helicopter. Resetting the drill.',
  team_overrun: 'Ridgeback was overrun. Resetting the drill.',
};

/** Every fixed training line (the lessons' and the drill resets'), for the voice-over. */
export function trainingScripts(): unknown[] {
  return [LESSONS.map((l) => l.def), Object.values(FAULT_LINES).map((text) => say('FCO', text, 4))];
}
