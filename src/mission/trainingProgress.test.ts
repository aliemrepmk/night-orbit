import { describe, expect, it } from 'vitest';
import {
  lessonTime,
  loadProgress,
  nextLesson,
  NO_PROGRESS,
  recordLesson,
  saveProgress,
} from './trainingProgress';

function memory() {
  const data = new Map<string, string>();
  const st = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  } as unknown as Storage;
  return { data, get: () => st };
}

describe('training progress (M12: the lesson list remembers)', () => {
  it('a first finish is recorded; a slower one keeps the best; a faster one replaces it', () => {
    let r = recordLesson(NO_PROGRESS, 'lesson2', 90);
    expect(r).toMatchObject({ first: true, best: true });
    expect(r.progress.best.lesson2).toBe(90);
    r = recordLesson(r.progress, 'lesson2', 120);
    expect(r).toMatchObject({ first: false, best: false });
    expect(r.progress.best.lesson2).toBe(90);
    r = recordLesson(r.progress, 'lesson2', 70);
    expect(r.best).toBe(true);
    expect(r.progress.best.lesson2).toBe(70);
  });

  it('saves and loads', () => {
    const m = memory();
    const p = recordLesson(NO_PROGRESS, 'lesson1', 64).progress;
    expect(saveProgress(m.get, p, 'k')).toBe(true);
    expect(loadProgress(m.get, 'k')).toEqual(p);
  });

  it('blocked, missing or corrupt storage means no progress, never a crash', () => {
    expect(loadProgress(() => null, 'k')).toEqual(NO_PROGRESS);
    expect(saveProgress(() => null, NO_PROGRESS, 'k')).toBe(false);
    const throwing = () => {
      throw new Error('blocked');
    };
    expect(loadProgress(throwing, 'k')).toEqual(NO_PROGRESS);
    expect(saveProgress(throwing, NO_PROGRESS, 'k')).toBe(false);
    const m = memory();
    m.data.set('k', '{not json');
    expect(loadProgress(m.get, 'k')).toEqual(NO_PROGRESS);
    m.data.set('k', JSON.stringify({ best: { lesson3: -1, lesson4: 'x', hack: 5, lesson5: 40 } }));
    expect(loadProgress(m.get, 'k')).toEqual({ best: { lesson5: 40 } });
  });

  it('suggests the first lesson not done yet, or null when all are', () => {
    const ids = ['lesson1', 'lesson2', 'lesson3'];
    expect(nextLesson(NO_PROGRESS, ids)).toBe('lesson1');
    expect(nextLesson({ best: { lesson1: 5, lesson3: 9 } }, ids)).toBe('lesson2');
    expect(nextLesson({ best: { lesson1: 5, lesson2: 6, lesson3: 9 } }, ids)).toBeNull();
  });

  it('shows times as m:ss', () => {
    expect(lessonTime(67.4)).toBe('1:07');
    expect(lessonTime(5)).toBe('0:05');
  });
});
