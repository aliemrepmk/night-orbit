import { describe, expect, it } from 'vitest';
import { VoiceBank, type Fetch } from './VoiceBank';

const clip = { duration: 1.5 } as AudioBuffer;

function fakeFetch(files: Record<string, unknown>, log: string[] = []): Fetch {
  return async (url) => {
    log.push(url);
    const body = files[url];
    return {
      ok: body !== undefined,
      json: async () => body,
      arrayBuffer: async () => new ArrayBuffer(4),
    };
  };
}

describe('VoiceBank (M11 Phase F)', () => {
  it('no manifest (no clips recorded yet): nothing to play, no error', async () => {
    const bank = new VoiceBank('voice/', fakeFetch({}));
    expect(await bank.loadManifest()).toBe(0);
    expect(bank.has('0123abcd')).toBe(false);
    expect(await bank.load('0123abcd', async () => clip)).toBeNull();
  });

  it('keeps only well-formed keys from the manifest', async () => {
    const bank = new VoiceBank(
      'voice/',
      fakeFetch({ 'voice/manifest.json': { keys: ['0123abcd', '../evil', 42, 'ffffffff'] } }),
    );
    expect(await bank.loadManifest()).toBe(2);
    expect(bank.has('ffffffff')).toBe(true);
    expect(bank.has('../evil')).toBe(false);
  });

  it('fetches and decodes a clip once, then serves it from the cache', async () => {
    const log: string[] = [];
    const files = { 'voice/manifest.json': { keys: ['0123abcd'] }, 'voice/0123abcd.mp3': 1 };
    const bank = new VoiceBank('voice/', fakeFetch(files, log));
    await bank.loadManifest();
    let decoded = 0;
    const decode = async () => {
      decoded++;
      return clip;
    };
    const [a, b] = await Promise.all([
      bank.load('0123abcd', decode),
      bank.load('0123abcd', decode),
    ]);
    expect(a).toBe(clip);
    expect(b).toBe(clip);
    expect(decoded).toBe(1);
    expect(bank.cached('0123abcd')).toBe(clip);
    expect(log.filter((u) => u.endsWith('.mp3'))).toEqual(['voice/0123abcd.mp3']);
  });

  it('a clip that fails to load or decode is null (the line stays text only)', async () => {
    const files = { 'voice/manifest.json': { keys: ['0123abcd', 'deadbeef'] } };
    const bank = new VoiceBank('voice/', fakeFetch(files));
    await bank.loadManifest();
    expect(await bank.load('0123abcd', async () => clip)).toBeNull(); // 404
    await bank.preloadAll(async () => {
      throw new Error('bad mp3');
    });
    expect(bank.cached('deadbeef')).toBeUndefined();
  });
});
