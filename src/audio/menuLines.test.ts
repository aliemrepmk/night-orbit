import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { allMenuLines, MENU_LINES, MenuVoice } from './menuLines';
import { allVoiceLines, voiceKey } from './voiceLines';

describe('menu voice lines (M11+)', () => {
  it('every grade has a verdict line', () => {
    for (const g of CONFIG.rating.grades) expect(MENU_LINES.complete[g.grade]).toBeDefined();
  });

  it('are recorded with the rest (the generator sees them)', () => {
    const all = allVoiceLines();
    for (const l of allMenuLines()) expect(all.has(voiceKey(l.speaker, l.text))).toBe(true);
  });
});

describe('MenuVoice', () => {
  it('says the title once per session, the briefing every time', () => {
    const v = new MenuVoice();
    expect(v.lineFor('title', {}, 0)).toBe(MENU_LINES.title);
    expect(v.lineFor('title', {}, 100)).toBeNull();
    expect(v.lineFor('briefing', {}, 1)).toBe(MENU_LINES.briefing);
    expect(v.lineFor('briefing', {}, 2)).toBe(MENU_LINES.briefing);
  });

  it('acknowledges HOLD at most every pauseEvery seconds, taking turns', () => {
    const v = new MenuVoice(45);
    expect(v.lineFor('paused', {}, 10)).toBe(MENU_LINES.paused[0]);
    expect(v.lineFor('paused', {}, 30)).toBeNull();
    expect(v.lineFor('paused', {}, 56)).toBe(MENU_LINES.paused[1]);
  });

  it('end screens: the grade verdict, or the failure', () => {
    const v = new MenuVoice();
    expect(v.lineFor('complete', { grade: 'B' }, 0)).toBe(MENU_LINES.complete.B);
    expect(v.lineFor('failed', { reason: 'clinic_hit' }, 0)).toBe(MENU_LINES.failed.clinic_hit);
    expect(v.lineFor('complete', {}, 0)).toBeNull();
  });

  it('nothing on the other screens', () => {
    const v = new MenuVoice();
    for (const s of ['boot', 'settings', 'controls', 'playing'] as const)
      expect(v.lineFor(s, {}, 0)).toBeNull();
  });

  it('the lesson list (M12): opened once per session, then each lesson finished, and the course', () => {
    const v = new MenuVoice();
    expect(v.lineFor('lessons', {}, 0)).toBe(MENU_LINES.lessons.open);
    expect(v.lineFor('lessons', {}, 1)).toBeNull();
    expect(v.lineFor('lessons', { lesson: 'done' }, 2)).toBe(MENU_LINES.lessons.done);
    expect(v.lineFor('lessons', { lesson: 'course' }, 3)).toBe(MENU_LINES.lessons.course);
  });
});
