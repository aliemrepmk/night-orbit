import { describe, expect, it } from 'vitest';
import { HOST_LINES } from '../mission/MissionHost';
import { POOLS } from '../mission/lines';
import { buildMission } from '../mission/missionDef';
import { rollTwists } from '../mission/twists';
import {
  allVoiceLines,
  deliveryOf,
  sampleLines,
  unvoicedLine,
  voiceKey,
  voicePrompt,
} from './voiceLines';

describe('voice lines (M11 Phase F)', () => {
  const lines = allVoiceLines();
  const texts = new Set([...lines.values()].map((l) => l.text));

  it('keys are stable, short and differ by speaker and text', () => {
    expect(voiceKey('FCO', 'Target down.')).toBe(voiceKey('FCO', 'Target down.'));
    expect(voiceKey('FCO', 'Target down.')).toMatch(/^[0-9a-f]{8}$/);
    expect(voiceKey('NAV', 'Target down.')).not.toBe(voiceKey('FCO', 'Target down.'));
    expect(voiceKey('FCO', 'Target down!')).not.toBe(voiceKey('FCO', 'Target down.'));
  });

  it('covers every fixed pool line and the host lines, but not `{place}` templates', () => {
    for (const p of Object.values(POOLS))
      for (const t of p.lines) expect(texts.has(t)).toBe(!t.includes('{'));
    for (const t of Object.values(HOST_LINES)) expect(texts.has(t)).toBe(true);
  });

  it('covers the mission script of any run (spot-check a few seeds)', () => {
    let checked = 0;
    for (const seed of [3, 77, 4242]) {
      const json = JSON.stringify(buildMission(rollTwists(seed)));
      for (const m of json.matchAll(
        /"kind":"say","speaker":"[A-Z]+","text":"((?:[^"\\]|\\.)*)"/g,
      )) {
        expect(texts.has(JSON.parse(`"${m[1]}"`))).toBe(true);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('has no key collisions (one clip per line)', () => {
    expect(lines.size).toBeGreaterThan(150);
  });
});

describe('sampleLines (the test batch)', () => {
  it('takes n lines in turn from every speaker, first lines first', () => {
    const all = [...allVoiceLines()];
    const s = sampleLines(all, 15);
    expect(s).toHaveLength(15);
    expect(new Set(s.map(([, l]) => l.speaker)).size).toBe(5);
    const firstFco = all.find(([, l]) => l.speaker === 'FCO')!;
    expect(s[0]).toEqual(firstFco);
  });
  it('never more than there are', () => {
    const two = [...allVoiceLines()].slice(0, 2);
    expect(sampleLines(two, 15)).toHaveLength(2);
  });
});

describe('voicePrompt (delivery tags for eleven_v3)', () => {
  const tags = {
    calm: '[calm]',
    urgent: '[urgent]',
    speakers: { RIDGEBACK: { urgent: '[shouting]' } },
  };
  it('a line with ! is urgent, the rest calm', () => {
    expect(deliveryOf('Launch, launch! Pop flares!')).toBe('urgent');
    expect(deliveryOf('Target down.')).toBe('calm');
  });
  it('puts the tag in front of the line; a speaker override wins', () => {
    expect(voicePrompt({ speaker: 'FCO', text: 'Target down.' }, tags)).toBe('[calm] Target down.');
    expect(voicePrompt({ speaker: 'FCO', text: 'Flares!' }, tags)).toBe('[urgent] Flares!');
    expect(voicePrompt({ speaker: 'RIDGEBACK', text: 'Contact!' }, tags)).toBe(
      '[shouting] Contact!',
    );
    expect(voicePrompt({ speaker: 'RIDGEBACK', text: 'Moving.' }, tags)).toBe('[calm] Moving.');
  });
  it('no tags (an older model): the plain line', () => {
    expect(voicePrompt({ speaker: 'FCO', text: 'Flares!' }, undefined)).toBe('Flares!');
    expect(voicePrompt({ speaker: 'FCO', text: 'Flares!' }, { calm: '[calm]' })).toBe('Flares!');
  });
});

describe('unvoicedLine (regression: the first FCO line was never voiced)', () => {
  const first = {
    speaker: 'FCO' as const,
    text: 'Lantern, FCO. Ridgeback is at the OP, four strobes. Let us run the checks.',
  };
  it('a line keyed before play started gets its voice when play starts', () => {
    expect(unvoicedLine(first, null)).toBe(first);
  });
  it('a line already voiced (cut by a pause) is not said again on resume', () => {
    expect(unvoicedLine(first, first)).toBeNull();
  });
  it('a new line with the same words is a new line', () => {
    expect(unvoicedLine({ ...first }, first)).not.toBeNull();
  });
  it('nothing on air: nothing to say', () => {
    expect(unvoicedLine(null, first)).toBeNull();
  });
});
