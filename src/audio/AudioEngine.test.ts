import { describe, expect, it } from 'vitest';
import { CONFIG } from '../config';
import { AudioEngine } from './AudioEngine';
import { STRIKES } from '../gunship/airSupportDefs';
import { WEAPONS } from '../gunship/weaponDefs';
import { SOUNDS, STRIKE_MIN_VOLUME, WHISTLE, dataBlipHz, impactVolume } from './sounds';

describe('sounds', () => {
  it('defines valid envelopes and sweeps for every sound', () => {
    for (const [id, d] of Object.entries(SOUNDS)) {
      expect(d.duration, id).toBeGreaterThan(0);
      expect(
        d.noiseGain + d.thumpGain + (d.tones?.length ?? 0) + (d.click?.gain ?? 0),
        id,
      ).toBeGreaterThan(0);
      expect(d.noiseGain, id).toBeLessThanOrEqual(1);
      expect(d.thumpGain, id).toBeLessThanOrEqual(1);
      if (d.noiseGain > 0) expect(d.cutoffEnd, id).toBeGreaterThan(0); // exponential ramps need > 0
      if (d.thumpGain > 0) expect(d.thumpEnd, id).toBeGreaterThan(0);
    }
  });

  it('makes heavier guns louder and longer', () => {
    expect(SOUNDS.fire105.duration).toBeGreaterThan(SOUNDS.fire40.duration);
    expect(SOUNDS.fire40.duration).toBeGreaterThan(SOUNDS.fire25.duration);
    expect(SOUNDS.fire105.thumpGain).toBeGreaterThan(SOUNDS.fire25.thumpGain);
  });

  it('makes air strikes louder than the guns: a gun-run hit above a 25 mm hit, the bomb the loudest', () => {
    const loud = (d: (typeof SOUNDS)[keyof typeof SOUNDS]) => d.noiseGain + d.thumpGain;
    // (Compared with the 40 mm hit: the 25 mm hit is band-passed since M9, so its gain number
    // reads high for its level; in a Chrome render a gun-run hit peaks at about 2× a 25 mm hit.)
    expect(loud(SOUNDS.impactgunrun)).toBeGreaterThan(loud(SOUNDS.impact40));
    expect(loud(SOUNDS.impactbomb)).toBeGreaterThan(loud(SOUNDS.impact105));
    expect(SOUNDS.impactbomb.duration).toBeGreaterThan(SOUNDS.impact105.duration);
  });

  it('the bomb whistle slides down in pitch and gets louder toward impact', () => {
    expect(WHISTLE.startHz).toBeGreaterThan(WHISTLE.endHz);
    expect(WHISTLE.endHz).toBeGreaterThan(0); // exponential ramps need > 0
    expect(WHISTLE.endGain).toBeGreaterThan(WHISTLE.startGain);
    expect(WHISTLE.startGain).toBeGreaterThan(0);
    const a = new AudioEngine();
    expect(() => a.playWhistle(3)).not.toThrow(); // silent no-op without WebAudio
  });

  it('the whistle is a quick sweep (0.5 s, M8+ play tests) and mostly air, not a pure tone', () => {
    expect(STRIKES.bomb.whistleSeconds).toBeCloseTo(0.5);
    expect(WHISTLE.endGain).toBeLessThan(SOUNDS.impactbomb.noiseGain / 4); // quiet next to the blast
    expect(WHISTLE.rushGain).toBeGreaterThan(WHISTLE.toneGain * 3);
    expect(WHISTLE.startHz / WHISTLE.endHz).toBeGreaterThanOrEqual(3); // a real sweep
  });

  it('the bomb is a bigger 105 mm blast: louder, brighter at the start, far longer (M8+ play tests)', () => {
    const b = SOUNDS.impactbomb;
    const g = SOUNDS.impact105;
    expect(b.noiseGain).toBeGreaterThan(g.noiseGain);
    expect(b.thumpGain).toBeGreaterThan(g.thumpGain);
    expect(b.duration).toBeGreaterThanOrEqual(g.duration * 5);
    // The same falling sweeps as the 105 mm, starting brighter so it carries on small speakers.
    expect(b.cutoffStart).toBeGreaterThan(g.cutoffStart);
    expect(b.cutoffStart).toBeGreaterThan(b.cutoffEnd);
    expect(b.thumpStart).toBeGreaterThan(b.thumpEnd);
  });

  it('the bomb rumbles far longer than anything else', () => {
    for (const [id, d] of Object.entries(SOUNDS)) {
      if (id !== 'impactbomb')
        expect(SOUNDS.impactbomb.duration, id).toBeGreaterThan(d.duration * 2);
    }
  });

  it('keeps air strikes loud wherever they land (regression: they faded with distance)', () => {
    expect(impactVolume(2000, 'bomb')).toBe(STRIKE_MIN_VOLUME);
    expect(impactVolume(2000, 'gunrun')).toBe(STRIKE_MIN_VOLUME);
    expect(impactVolume(0, 'bomb')).toBe(1);
    expect(impactVolume(2000, '105')).toBe(0.25); // the guns still fade
  });

  it('quiets impacts far from the aim point, but never silences them', () => {
    expect(impactVolume(0)).toBe(1);
    expect(impactVolume(300)).toBeLessThan(1);
    expect(impactVolume(5000)).toBe(0.25);
  });
});

describe('gun voices (M9: "with eyes closed, you can tell which weapon is firing")', () => {
  it('the 25 mm is a short, bright, band-passed crack (fast enough to buzz at 10 shots/s)', () => {
    const d = SOUNDS.fire25;
    expect(d.filter).toBe('bandpass');
    expect(d.cutoffEnd).toBeGreaterThan(1000);
    expect(d.duration).toBeLessThan(WEAPONS['25'].interval);
    expect(d.noiseGain).toBeGreaterThan(d.thumpGain * 3); // a crack, not a thump
  });

  it('the 40 mm is a thump that drops about 120 → 40 Hz, with a click on top', () => {
    const d = SOUNDS.fire40;
    expect(d.thumpGain).toBeGreaterThan(d.noiseGain);
    expect(d.thumpStart).toBeGreaterThanOrEqual(100);
    expect(d.thumpEnd).toBeLessThanOrEqual(45);
    expect(d.click?.gain).toBeGreaterThan(0);
  });

  it('only the 105 mm rattles the cabin, and it has the deepest, longest boom', () => {
    expect(SOUNDS.fire105.rattle?.gain).toBeGreaterThan(0);
    expect(SOUNDS.fire40.rattle).toBeUndefined();
    expect(SOUNDS.fire25.rattle).toBeUndefined();
    expect(SOUNDS.fire105.thumpEnd).toBeLessThan(SOUNDS.fire40.thumpEnd);
    expect(SOUNDS.fire105.duration).toBeGreaterThan(SOUNDS.fire40.duration * 2);
  });

  it('every impact is loud enough to hear land (a 25 mm hit used to be nearly silent)', () => {
    const loud = (d: (typeof SOUNDS)[keyof typeof SOUNDS]) => d.noiseGain + d.thumpGain;
    expect(loud(SOUNDS.impact25)).toBeGreaterThanOrEqual(0.12);
    expect(loud(SOUNDS.impact40)).toBeGreaterThan(loud(SOUNDS.impact25));
    expect(loud(SOUNDS.impact105)).toBeGreaterThan(loud(SOUNDS.impact40));
    // …but quieter than firing the gun (you hear them through the airframe).
    for (const w of ['25', '40', '105'] as const)
      expect(loud(SOUNDS[`impact${w}`]), w).toBeLessThan(loud(SOUNDS[`fire${w}`]));
  });

  it('band-passed sounds carry enough gain to be heard (regression: Chrome render, a 25 mm hit peaked at 0.007)', () => {
    // A band-pass keeps only a slice of white noise: about a third of the level of a low-pass.
    for (const [id, d] of Object.entries(SOUNDS)) {
      if (d.filter === 'bandpass' && d.noiseGain > 0)
        expect(d.noiseGain + d.thumpGain, id).toBeGreaterThanOrEqual(0.4);
    }
  });

  it('layers are valid: clicks are short ticks, rattles fit inside their sound, tones are audible', () => {
    for (const [id, d] of Object.entries(SOUNDS)) {
      if (d.click) expect(d.click.hz, id).toBeGreaterThan(200);
      if (d.rattle) {
        expect(d.rattle.delay + d.rattle.seconds, id).toBeLessThanOrEqual(d.duration);
        expect(d.rattle.rateHz, id).toBeGreaterThan(5);
      }
      for (const t of d.tones ?? []) {
        expect(t.seconds, id).toBeGreaterThan(0.01); // longer than its two 5 ms fades
        expect(t.at + t.seconds, id).toBeLessThanOrEqual(d.duration + 1e-9);
        expect(t.hz, id).toBeGreaterThan(100);
      }
    }
  });
});

describe('AudioEngine', () => {
  it('is a silent no-op without WebAudio (tests, old browsers) or before unlocking', () => {
    const a = new AudioEngine();
    expect(() => a.play('fire105')).not.toThrow();
    a.unlock(); // Node has no AudioContext
    expect(a.enabled).toBe(false);
    expect(() => a.play('impact40', 0.5)).not.toThrow();
  });
});

describe('AudioEngine engine drone (M8+ Phase B)', () => {
  it('accepts mode, tune and volume changes before audio exists (no-op, keeps the mode)', () => {
    const a = new AudioEngine();
    expect(a.engineState).toBe('off');
    a.setEngineMode('on');
    a.tuneEngine({ pitch: 1.01, pan: 0.1 });
    a.setVolumes({ volume: 2, sfxVolume: 1, radioVolume: 1, engineVolume: 2 }); // clamped
    expect(a.engineState).toBe('on');
    a.setEngineMode('muffled');
    expect(a.engineState).toBe('muffled');
  });
});

/** A minimal fake WebAudio context: records every node; params and connects are no-ops. */
function installFakeAudio() {
  const sources: { loop: boolean; kind: string }[] = [];
  const param = () => ({
    value: 0,
    setValueAtTime: () => {},
    exponentialRampToValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    setTargetAtTime: () => {},
  });
  const node = (kind: string) => {
    const n: Record<string, unknown> = {
      kind,
      loop: false,
      buffer: null,
      type: '',
      connect: (to: unknown) => to,
      start: () => {},
      stop: () => {},
    };
    for (const p of [
      'gain',
      'frequency',
      'Q',
      'playbackRate',
      'pan',
      'threshold',
      'knee',
      'ratio',
      'attack',
      'release',
    ])
      n[p] = param();
    return n;
  };
  class FakeCtx {
    state = 'running';
    currentTime = 0;
    sampleRate = 8000;
    destination = node('destination');
    createGain = () => node('gain');
    createBiquadFilter = () => node('filter');
    createOscillator = () => node('osc');
    createDynamicsCompressor = () => node('compressor');
    createStereoPanner = () => node('panner');
    createWaveShaper = () => node('shaper');
    createBufferSource = () => {
      const s = node('source');
      sources.push(s as unknown as { loop: boolean; kind: string });
      return s;
    };
    createBuffer = (_c: number, n: number) => ({ getChannelData: () => new Float32Array(n) });
    resume = async () => {};
  }
  const g = globalThis as { AudioContext?: unknown };
  const before = g.AudioContext;
  g.AudioContext = FakeCtx;
  return { sources, restore: () => (g.AudioContext = before) };
}

describe('AudioEngine noise (regression)', () => {
  it('loops the 1 s noise buffer, so a long sound (the bomb) keeps its noise to the end', () => {
    const fake = installFakeAudio();
    try {
      const a = new AudioEngine();
      a.unlock();
      expect(a.enabled).toBe(true);
      const before = fake.sources.length; // the engine drone's airflow source
      a.play('impactbomb');
      const shot = fake.sources.slice(before);
      expect(shot).toHaveLength(1);
      expect(shot[0].loop).toBe(true);
    } finally {
      fake.restore();
    }
  });
});

describe('AudioEngine mixer (M9)', () => {
  it('builds the buses on unlock and applies the volumes set before it', () => {
    const fake = installFakeAudio();
    try {
      const a = new AudioEngine();
      expect(a.mixGains).toBeNull();
      a.setVolumes({ volume: 0.5, sfxVolume: 0.25, radioVolume: 1, engineVolume: 0 });
      a.unlock();
      const g = a.mixGains!;
      expect(g.master).toBeCloseTo(CONFIG.mix.master * 0.5);
      expect(g.sfx).toBeCloseTo(CONFIG.mix.sfx * 0.25);
      expect(g.radio).toBeCloseTo(CONFIG.mix.radio);
      expect(g.ambience).toBe(0);
      a.setVolumes({ volume: 1, sfxVolume: 1, radioVolume: 0, engineVolume: 1 });
      expect(a.mixGains!.radio).toBe(0);
      expect(a.mixGains!.master).toBeCloseTo(CONFIG.mix.master);
    } finally {
      fake.restore();
    }
  });
});

describe('AudioEngine radio static (M9)', () => {
  it('plays only while a line on the outside net is on air and the game is flying', () => {
    const fake = installFakeAudio();
    try {
      const a = new AudioEngine();
      a.unlock();
      a.radioHiss(true);
      expect(a.hissOn).toBe(false); // not flying yet (title)
      a.radioAllowed = true;
      expect(a.hissOn).toBe(true);
      a.radioAllowed = false; // paused: silent, but the line is still on air
      expect(a.hissOn).toBe(false);
      a.radioAllowed = true;
      expect(a.hissOn).toBe(true);
      a.radioHiss(false);
      expect(a.hissOn).toBe(false);
    } finally {
      fake.restore();
    }
  });

  it('menus get a faint static bed, far under a radio line (M11+)', () => {
    const a = new AudioEngine();
    expect(a.hissLevel).toBe(0);
    a.menuBed = true;
    expect(a.hissLevel).toBeGreaterThan(0);
    a.radioHiss(true);
    a.radioAllowed = true;
    expect(a.hissLevel).toBeGreaterThan(CONFIG.menuAudio.hissGain * 2); // a line's static is louder
    a.radioHiss(false);
    a.menuBed = false;
    expect(a.hissLevel).toBe(0);
  });

  it('plays every sound through the fake context without throwing (all layers)', () => {
    const fake = installFakeAudio();
    try {
      const a = new AudioEngine();
      a.unlock();
      for (const id of Object.keys(SOUNDS) as (keyof typeof SOUNDS)[])
        expect(() => a.play(id), id).not.toThrow();
    } finally {
      fake.restore();
    }
  });
});

describe('AudioEngine radio battle sounds (user idea, 2026-11-29)', () => {
  it('gunfire and blasts join only a line on air, and stop with it', () => {
    const fake = installFakeAudio();
    try {
      const a = new AudioEngine();
      a.unlock();
      const before = fake.sources.length;
      a.radioGunfire([{ at: 0, gain: 0.5 }]);
      a.radioBlast(1);
      expect(fake.sources.length).toBe(before); // nothing on air: nothing to hear it through
      const speech = new Float32Array(8000).fill(0.5);
      const clip = { sampleRate: 8000, duration: 1, getChannelData: () => speech };
      expect(a.playVoice(clip as unknown as AudioBuffer, true)).toBeGreaterThan(0);
      expect(a.voiceOnAir).toBe(true);
      const voiced = fake.sources.length;
      a.radioGunfire([
        { at: 0.1, gain: 0.4 },
        { at: 0.2, gain: 0.4 },
        { at: 0.3, gain: 0.6 },
      ]);
      a.radioBlast(0.8);
      a.radioBlast(0); // too far: silent
      expect(fake.sources.length).toBe(voiced + 4);
      a.stopVoice();
      expect(a.voiceOnAir).toBe(false);
      a.radioGunfire([{ at: 0, gain: 0.5 }]);
      expect(fake.sources.length).toBe(voiced + 4);
    } finally {
      fake.restore();
    }
  });
});

describe('self-test warble (user: "more military style": radio teletype)', () => {
  it('keys between the mark and space tones only, 170 Hz apart, using both', () => {
    const [mark, space] = CONFIG.menuAudio.rttyHz;
    expect(space - mark).toBe(170);
    const seen = new Set<number>();
    for (let i = 0; i < 60; i++) {
      expect([mark, space]).toContain(dataBlipHz(i));
      seen.add(dataBlipHz(i));
    }
    expect(seen.size).toBe(2);
  });
  it('the status call is two equal 1 kHz beeps', () => {
    const t = SOUNDS.uiBootOk.tones ?? [];
    expect(t.map((x) => x.hz)).toEqual([1000, 1000]);
  });
});
