import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { BOOT_BARS, BOOT_LINES, bootLineText, bootState, bootTypedText } from './bootSequence';

const cfg = { bootLineSeconds: 0.2, bootHoldSeconds: 0.5, bootTypeShare: 0.5 };

describe('boot sequence (M10+)', () => {
  it('adds one line per step and is done after the last line plus the hold', () => {
    expect(bootState(0, cfg).lines).toBe(0);
    expect(bootState(0.45, cfg).lines).toBe(2);
    const last = BOOT_LINES.length * cfg.bootLineSeconds;
    expect(bootState(last, cfg).lines).toBe(BOOT_LINES.length);
    expect(bootState(last, cfg).done).toBe(false);
    expect(bootState(last + cfg.bootHoldSeconds, cfg).done).toBe(true);
    expect(bootState(1e6, cfg).lines).toBe(BOOT_LINES.length);
  });

  it('types each line out, then prints its status (user: typewriter sound while it writes)', () => {
    const len = bootTypedText(BOOT_LINES[0]).length;
    expect(bootState(0, cfg).typed).toBe(0);
    const half = bootState(0.05, cfg); // halfway through the typing share
    expect(half.lines).toBe(0);
    expect(half.typed).toBe(Math.floor(len / 2));
    expect(bootState(0.15, cfg).typed).toBe(len); // all typed, status not yet
    expect(bootState(0.15, cfg).lines).toBe(0);
    const next = bootState(0.2, cfg); // the status printed: line 1 complete, line 2 starts
    expect(next.lines).toBe(1);
    expect(next.typed).toBe(0);
    expect(next.typedTotal).toBe(len);
  });

  it('the typed count only grows (each step is a click), and ends at every character', () => {
    let prev = 0;
    for (let t = 0; t <= 3; t += 1 / 60) {
      const s = bootState(t, cfg);
      expect(s.typedTotal).toBeGreaterThanOrEqual(prev);
      prev = s.typedTotal;
    }
    expect(prev).toBe(BOOT_LINES.reduce((n, l) => n + bootTypedText(l).length, 0));
  });

  it('fills every bar by the end, each one monotonically', () => {
    let prev = BOOT_BARS.map(() => 0);
    for (let t = 0; t <= 3; t += 0.05) {
      const s = bootState(t, cfg);
      s.bars.forEach((b, i) => expect(b).toBeGreaterThanOrEqual(prev[i]));
      prev = [...s.bars];
    }
    expect(prev.every((b) => b === 1)).toBe(true);
  });

  it('is short: the whole start-up takes under 3 s with the shipped timings', () => {
    const total = BOOT_LINES.length * CONFIG.ui.bootLineSeconds + CONFIG.ui.bootHoldSeconds;
    expect(total).toBeLessThan(3);
  });

  it('reports the real flare count and pads labels with leader dots', () => {
    expect(BOOT_LINES.some((l) => l.label.includes(`×${CONFIG.airDefense.flares}`))).toBe(true);
    const t = bootLineText({ label: 'ABC', status: 'OK' }, 10);
    expect(t.label.length + t.dots.length).toBe(10);
    expect(bootLineText({ label: 'X'.repeat(50), status: 'OK' }, 10).dots).toBe('...');
  });
});
