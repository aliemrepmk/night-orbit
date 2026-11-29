import { HOST_LINES, HOST_SPEAKERS } from '../mission/MissionHost';
import { POOLS } from '../mission/lines';
import { buildMission } from '../mission/missionDef';
import type { Speaker } from '../mission/missionTypes';
import { EXTRACTIONS, rollTwists, SIDE_ORDER } from '../mission/twists';

/** One recordable radio line (M11 Phase F). */
export interface VoiceLine {
  readonly speaker: Speaker;
  readonly text: string;
}

/**
 * The clip name for a line: FNV-1a (32-bit) of `speaker|text`, in hex. A changed line gets a new
 * name, so `npm run voice` regenerates exactly the lines that changed.
 */
export function voiceKey(speaker: Speaker, text: string): string {
  let h = 0x811c9dc5;
  const s = `${speaker}|${text}`;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Every `say` action anywhere inside a mission definition (steps, timeouts, reminders, twists). */
function scriptLines(node: unknown, out: Map<string, VoiceLine>): void {
  if (Array.isArray(node)) {
    for (const n of node) scriptLines(n, out);
    return;
  }
  if (typeof node !== 'object' || node === null) return;
  const o = node as Record<string, unknown>;
  if (o.kind === 'say' && typeof o.text === 'string' && typeof o.speaker === 'string') {
    add(out, o.speaker as Speaker, o.text);
  }
  for (const v of Object.values(o)) scriptLines(v, out);
}

function add(out: Map<string, VoiceLine>, speaker: Speaker, text: string): void {
  out.set(voiceKey(speaker, text), { speaker, text });
}

/**
 * Every fixed radio line the game can say: the mission script under every twist, every
 * reactive pool, and the host's own lines. Lines built on the fly (a `{place}` landmark call,
 * the FCO's target callout with its numbers) are not here: they stay text with the radio blip.
 */
export function allVoiceLines(): Map<string, VoiceLine> {
  const out = new Map<string, VoiceLine>();
  for (const e of EXTRACTIONS) {
    for (const s of SIDE_ORDER) scriptLines(buildMission(rollTwists(1, [e, s])), out);
  }
  for (const p of Object.values(POOLS)) {
    for (const text of p.lines) if (!text.includes('{')) add(out, p.speaker, text);
  }
  for (const k of Object.keys(HOST_LINES) as (keyof typeof HOST_LINES)[]) {
    add(out, HOST_SPEAKERS[k], HOST_LINES[k]);
  }
  return out;
}

/**
 * A small test batch (`npm run voice:sample`): `n` lines taken in turn from each speaker, in
 * mission order, so every voice is heard and the first ones play in the opening minutes.
 */
export function sampleLines<T extends { speaker: Speaker }>(
  lines: readonly (readonly [string, T])[],
  n: number,
): [string, T][] {
  const bySpeaker = new Map<Speaker, (readonly [string, T])[]>();
  for (const l of lines) {
    const list = bySpeaker.get(l[1].speaker) ?? [];
    list.push(l);
    bySpeaker.set(l[1].speaker, list);
  }
  const out: [string, T][] = [];
  for (let i = 0; out.length < n; i++) {
    let any = false;
    for (const list of bySpeaker.values()) {
      if (i < list.length && out.length < n) {
        out.push([list[i][0], list[i][1]]);
        any = true;
      }
    }
    if (!any) break;
  }
  return out;
}
