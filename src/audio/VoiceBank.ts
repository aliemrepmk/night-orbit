/**
 * The recorded radio voices (M11 Phase F): which clips exist (`voice/manifest.json`, written by
 * `npm run voice`), fetching and decoding them, and keeping the decoded ones. A missing manifest
 * or clip is not an error: that line just plays as squelch and subtitle, as before.
 */
export type Fetch = (
  url: string,
) => Promise<{ ok: boolean; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;
export type Decode = (data: ArrayBuffer) => Promise<AudioBuffer>;

export class VoiceBank {
  private readonly keys = new Set<string>();
  private readonly buffers = new Map<string, AudioBuffer>();
  private readonly loading = new Map<string, Promise<AudioBuffer | null>>();

  constructor(
    /** Where the clips are served, ending in `/` (relative to the page: `voice/`). */
    private readonly base: string,
    private readonly fetchFn: Fetch = (u) => fetch(u),
  ) {}

  /** Reads the manifest; anything wrong with it means "no clips". */
  async loadManifest(): Promise<number> {
    try {
      const res = await this.fetchFn(`${this.base}manifest.json`);
      if (!res.ok) return 0;
      const data = (await res.json()) as { keys?: unknown };
      if (Array.isArray(data.keys)) {
        for (const k of data.keys)
          if (typeof k === 'string' && /^[0-9a-f]{8}$/.test(k)) this.keys.add(k);
      }
    } catch {
      // No manifest (no clips recorded yet): text-only radio.
    }
    return this.keys.size;
  }

  get size(): number {
    return this.keys.size;
  }

  has(key: string): boolean {
    return this.keys.has(key);
  }

  /** The decoded clip, if it is loaded already. */
  cached(key: string): AudioBuffer | undefined {
    return this.buffers.get(key);
  }

  /** Fetches and decodes a clip once (later calls share the same promise); null on failure. */
  load(key: string, decode: Decode): Promise<AudioBuffer | null> {
    if (!this.keys.has(key)) return Promise.resolve(null);
    const done = this.buffers.get(key);
    if (done) return Promise.resolve(done);
    let p = this.loading.get(key);
    if (!p) {
      p = this.fetchFn(`${this.base}${key}.mp3`)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('missing'))))
        .then(decode)
        .then((b) => {
          this.buffers.set(key, b);
          return b;
        })
        .catch(() => null);
      this.loading.set(key, p);
    }
    return p;
  }

  /** Loads every clip in the background, a few at a time (≈ 230 small files). */
  async preloadAll(decode: Decode, parallel = 4): Promise<void> {
    const queue = [...this.keys];
    const worker = async () => {
      for (let k = queue.pop(); k !== undefined; k = queue.pop()) await this.load(k, decode);
    };
    await Promise.all(Array.from({ length: parallel }, worker));
  }
}
