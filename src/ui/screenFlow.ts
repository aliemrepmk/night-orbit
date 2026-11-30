/**
 * Every full-screen state of the game (PLAN.md §6: Title → Briefing → Playing ⇄ Paused → Failed |
 * Complete; M10+ adds the start-up `boot` before the title and a `controls` page).
 */
export type Screen =
  /** The power-on page: one click or key, so the browser lets the game make sound. */
  | 'intro'
  | 'boot'
  | 'title'
  | 'briefing'
  | 'playing'
  | 'paused'
  | 'settings'
  | 'controls'
  /** The training course's lesson list (M12), from the title. */
  | 'lessons'
  | 'failed'
  | 'complete';

export type ScreenAction =
  /** Intro: the player clicked or pressed a key; the self test starts (with sound). */
  | 'powerOn'
  /** Boot: the self test finished, or the player skipped it. */
  | 'continue'
  /** Title: the player clicked to begin. */
  | 'begin'
  /** Pointer lock (or drag-mode aiming) started / stopped. */
  | 'lockGained'
  | 'lockLost'
  | 'openSettings'
  | 'closeSettings'
  /** The controls page (M10+), from the title, the briefing or the pause screen. */
  | 'openControls'
  | 'closeControls'
  /** Title ⇄ the lesson list (M12): training mode on / off. */
  | 'openTraining'
  | 'closeTraining'
  /** Back to the title from the briefing, pause or end screens (the run is thrown away). */
  | 'quit'
  /** A fresh run was set up (pause / fail / complete screens); it waits paused until aiming starts. */
  | 'restart'
  | 'fail'
  | 'complete';

/**
 * The screen state machine (M8), pure. Aiming is what starts play: the briefing's DEPLOY,
 * RESUME and RETRY all request pointer lock, and `lockGained` moves to `playing`. Losing the
 * lock (Esc) pauses. A restart lands on `paused` so a refused lock still leaves a RESUME button.
 *
 * Training (M12): the lesson list starts a lesson the same way (aiming starts play); while in
 * training, quitting and finishing a lesson go back to the lesson list instead of the title.
 * A lesson never fails (the game resets the drill instead).
 */
export class ScreenFlow {
  /** Where `closeSettings` goes back to. */
  private settingsFrom: Screen = 'title';
  /** Where `closeControls` goes back to. */
  private controlsFrom: Screen = 'title';
  /** True from the lesson list until back on the title. */
  training = false;

  /** `intro` for the game's first screen (then `boot`); the tests start on the title. */
  constructor(public state: Screen = 'title') {}

  dispatch(action: ScreenAction): Screen {
    const s = this.state;
    switch (action) {
      case 'powerOn':
        if (s === 'intro') this.state = 'boot';
        break;
      case 'continue':
        if (s === 'boot') this.state = 'title';
        break;
      case 'begin':
        if (s === 'title') this.state = 'briefing';
        break;
      case 'lockGained':
        if (s === 'briefing' || s === 'paused' || s === 'lessons') this.state = 'playing';
        break;
      case 'lockLost':
        if (s === 'playing') this.state = 'paused';
        break;
      case 'openSettings':
        if (s === 'title' || s === 'paused') {
          this.settingsFrom = s;
          this.state = 'settings';
        }
        break;
      case 'closeSettings':
        if (s === 'settings') this.state = this.settingsFrom;
        break;
      case 'openControls':
        if (s === 'title' || s === 'briefing' || s === 'paused' || s === 'lessons') {
          this.controlsFrom = s;
          this.state = 'controls';
        }
        break;
      case 'closeControls':
        if (s === 'controls') this.state = this.controlsFrom;
        break;
      case 'openTraining':
        if (s === 'title') {
          this.training = true;
          this.state = 'lessons';
        }
        break;
      case 'closeTraining':
        if (s === 'lessons') {
          this.training = false;
          this.state = 'title';
        }
        break;
      case 'quit':
        if (s === 'briefing' || s === 'paused' || s === 'failed' || s === 'complete')
          this.state = this.training ? 'lessons' : 'title';
        break;
      case 'restart':
        if (s === 'paused' || s === 'failed' || s === 'complete') this.state = 'paused';
        break;
      case 'fail':
        if ((s === 'playing' || s === 'paused') && !this.training) this.state = 'failed';
        break;
      case 'complete':
        if (s === 'playing') this.state = this.training ? 'lessons' : 'complete';
        break;
    }
    return this.state;
  }

  /** True while the mission clock runs and the player can act. */
  get playing(): boolean {
    return this.state === 'playing';
  }

  /** True once the mission has ended (the world keeps drifting behind the end screen). */
  get ended(): boolean {
    return this.state === 'failed' || this.state === 'complete';
  }
}
