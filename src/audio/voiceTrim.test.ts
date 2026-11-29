import { describe, expect, it } from 'vitest';
import { speechBounds } from './voiceTrim';

describe('speechBounds (M11)', () => {
  const rate = 1000;
  const clip = (lead: number, speech: number, tail: number) => {
    const a = new Float32Array((lead + speech + tail) * rate);
    for (let i = lead * rate; i < (lead + speech) * rate; i++) a[i] = Math.sin(i) * 0.5;
    return a;
  };
  it('finds the speech between leading and trailing silence, with a small pad', () => {
    const b = speechBounds(clip(0.1, 1, 0.33), rate);
    expect(b.start).toBeCloseTo(0.08, 2);
    expect(b.end).toBeCloseTo(1.12, 1);
  });
  it('silence only: the whole clip', () => {
    expect(speechBounds(new Float32Array(500), rate)).toEqual({ start: 0, end: 0.5 });
  });
});
