import { describe, expect, it } from 'vitest';
import { createRng } from '../core/rng';
import { AirSupport } from '../gunship/AirSupport';
import { STRIKES } from '../gunship/airSupportDefs';
import { killCamPose } from './killCam';

const flat = () => 10;
const tick = (a: AirSupport, s: number) => {
  for (let t = 0; t < s; t += 1 / 60)
    a.update(
      1 / 60,
      () => {},
      () => {},
    );
};

describe('killCamPose (M11 Phase E)', () => {
  it('nothing in the air: no kill cam', () => {
    expect(killCamPose(new AirSupport(createRng(1)), flat)).toBeNull();
  });

  it('a gun run: on while the jet is drawn, tracking the aim point, then off', () => {
    const a = new AirSupport(createRng(1));
    a.mode = 'gunrun';
    a.call(100, -50);
    let first = -1;
    let last = -1;
    for (let k = 0; k < 60 * 30; k++) {
      tick(a, 1 / 60);
      const p = killCamPose(a, flat);
      if (!p) continue;
      if (first < 0) first = a.time;
      last = a.time;
      expect(p.target.x).toBeCloseTo(100);
      expect(p.target.z).toBeCloseTo(-50);
      expect(p.position.y).toBeGreaterThan(p.target.y + 100); // high above the strip
      expect(p.label).toBe('HAMMER 1-1 · GUN CAM');
    }
    // Drawn from 5 s before passing over the target to 4 s after (≈ 9 s on screen).
    expect(last - first).toBeGreaterThan(8.5);
    expect(last - first).toBeLessThan(9.5);
    expect(first).toBeGreaterThan(0); // not before the jet shows up
  });

  it('the bomb: the narrower targeting pod', () => {
    const a = new AirSupport(createRng(1));
    a.mode = 'bomb';
    a.call(0, 0);
    tick(a, STRIKES.bomb.delay);
    const p = killCamPose(a, flat)!;
    expect(p.label).toBe('SABRE 2-2 · POD');
    expect(p.fovDeg).toBeLessThan(killCamPose(gunRunNow(), flat)!.fovDeg);
  });
});

function gunRunNow(): AirSupport {
  const a = new AirSupport(createRng(1));
  a.mode = 'gunrun';
  a.call(0, 0);
  tick(a, STRIKES.gunrun.delay);
  return a;
}
