import { CONFIG } from '../config';
import type { FailReason } from '../core/events';
import type { Speaker } from '../mission/missionTypes';
import type { Screen } from '../ui/screenFlow';
import type { VoiceLine } from './voiceLines';

/**
 * The crew on the menu screens (M11+, user: "voice effects on the menus"): a call when the
 * title comes up, the NAV's word on the briefing, a short acknowledgement on HOLD, and the
 * FCO's verdict on the end screens (by grade, or by what went wrong). Recorded like every other
 * line (`allVoiceLines` includes them) and played on the crew intercom.
 */
const L = (speaker: Speaker, text: string): VoiceLine => ({ speaker, text });

export const MENU_LINES = {
  title: L('NAV', 'Lantern 2-1, mission systems up. Standing by.'),
  briefing: L(
    'NAV',
    'Lantern, NAV. Ridgeback goes into Varesh Valley tonight. Read the order, then deploy when ready.',
  ),
  /** The training lesson list (M12): opened, a lesson done, the whole course done. */
  lessons: {
    open: L('FCO', 'Training range is open, Lantern. Pick a lesson.'),
    done: L('FCO', 'Lesson complete. Pick the next one when you are ready.'),
    course: L('FCO', 'That is the whole course. You are ready for the real thing.'),
  },
  paused: [
    L('FCO', 'Copy, holding.'),
    L('PILOT', 'Holding the orbit.'),
    L('FCO', 'Holding. Say when.'),
  ],
  complete: {
    S: L('FCO', 'Flawless, Lantern. Not a scratch on them.'),
    A: L('FCO', 'Outstanding work tonight, Lantern.'),
    B: L('FCO', 'Solid work. Ridgeback owes you one.'),
    C: L('FCO', 'They made it. That is what counts.'),
    D: L('FCO', 'They made it, barely. We do better next time.'),
  } as Readonly<Record<string, VoiceLine>>,
  failed: {
    friendly_fire: L('FCO', 'Cease fire. We hit Ridgeback. Mission is over.'),
    team_overrun: L('NAV', 'We lost Ridgeback. Nothing left to cover.'),
    clinic_hit: L('FCO', 'We hit the clinic. Command is calling it.'),
    helicopter_friendly_fire: L('FCO', 'We shot down Kestrel. Cease fire.'),
    helicopter_lost: L('NAV', 'Kestrel 6 is down. Ridgeback has no way out.'),
    gunship_lost: L('PILOT', 'We are going down! Everybody out!'),
    civilian_hit: L('FCO', 'We hit the bus. Cease fire, it is over.'),
    civilian_casualties: L('FCO', 'Too many civilians dead. Command is pulling us off.'),
  } satisfies Record<FailReason, VoiceLine>,
} as const;

/** Every menu line, for the voice-over generator. */
export function allMenuLines(): VoiceLine[] {
  const m = MENU_LINES;
  return [
    m.title,
    m.briefing,
    ...Object.values(m.lessons),
    ...m.paused,
    ...Object.values(m.complete),
    ...Object.values(m.failed),
  ];
}

/** What the end screen is about: the grade (complete) or the reason (failed). */
export interface MenuContext {
  readonly grade?: string;
  readonly reason?: FailReason;
  /** The lesson list (M12): a lesson was just finished, or the last one of the course. */
  readonly lesson?: 'done' | 'course';
}

/**
 * Picks the line for a screen that just came up, or null (pure state, no audio). The title is
 * said once per session, the briefing each time it opens, HOLD at most every `pauseEvery`
 * seconds (pausing often would make it nag), and the end screens every time.
 */
export class MenuVoice {
  private titleSaid = false;
  private lessonsSaid = false;
  private lastPause = -Infinity;
  private pauseTurn = 0;

  constructor(private readonly pauseEvery: number = CONFIG.menuAudio.pauseVoiceEvery) {}

  lineFor(screen: Screen, ctx: MenuContext, now: number): VoiceLine | null {
    const m = MENU_LINES;
    switch (screen) {
      case 'title':
        if (this.titleSaid) return null;
        this.titleSaid = true;
        return m.title;
      case 'briefing':
        return m.briefing;
      case 'lessons':
        if (ctx.lesson) return m.lessons[ctx.lesson];
        if (this.lessonsSaid) return null;
        this.lessonsSaid = true;
        return m.lessons.open;
      case 'paused':
        if (now - this.lastPause < this.pauseEvery) return null;
        this.lastPause = now;
        return m.paused[this.pauseTurn++ % m.paused.length];
      case 'complete':
        return (ctx.grade && m.complete[ctx.grade]) || null;
      case 'failed':
        return ctx.reason ? m.failed[ctx.reason] : null;
      default:
        return null;
    }
  }
}
