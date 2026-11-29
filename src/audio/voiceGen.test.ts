import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { Speaker } from '../mission/missionTypes';
import { allVoiceLines, sampleLines } from './voiceLines';

/**
 * The voice-over generator (M11 Phase F). Not part of `npm run check`: run
 *   npm run voice:dry   → how many lines and characters (the ElevenLabs cost), no network
 *   npm run voice:list   → the voices on your ElevenLabs account, with the ids to copy
 *   npm run voice:sample → records only 15 lines, spread over the five speakers (a test batch)
 *   npm run voice       → records every line that has no clip yet into public/voice/
 *   VOICE_REDO=FCO npm run voice → re-records one speaker after changing their voice id
 * Voices, model and settings are in `voice.config.json` (one ElevenLabs voice id per speaker).
 * The API key is read from ELEVENLABS_API_KEY or `.env.local` (git-ignored); it never ships.
 * Clips are named by `voiceKey`, so edited lines get new clips; `VOICE_PRUNE=1` deletes clips
 * no line uses any more. `public/voice/manifest.json` lists the clips the game may play.
 */
const MODE = process.env.VOICE;
const OUT = join(process.cwd(), 'public', 'voice');

interface VoiceConfig {
  model: string;
  format: string;
  voices: Record<Speaker, string>;
  settings: Record<string, number>;
}

function apiKey(): string {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY;
  const env = join(process.cwd(), '.env.local');
  if (existsSync(env)) {
    const m = /^ELEVENLABS_API_KEY=(.+)$/m.exec(readFileSync(env, 'utf8'));
    if (m) return m[1].trim();
  }
  throw new Error('No ELEVENLABS_API_KEY in the environment or .env.local');
}

async function record(cfg: VoiceConfig, key: string, speaker: Speaker, text: string) {
  const voice = cfg.voices[speaker];
  if (!voice) throw new Error(`voice.config.json has no voice id for ${speaker}`);
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=${cfg.format}`;
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'xi-api-key': key, 'Content-Type': 'application/json', Accept: 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: cfg.model, voice_settings: cfg.settings }),
    });
    if (res.ok) return Buffer.from(await res.arrayBuffer());
    // Rate limited or busy: wait and try again a few times; anything else is a real error.
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      continue;
    }
    throw new Error(`ElevenLabs ${res.status} for ${speaker} "${text}": ${await res.text()}`);
  }
}

interface VoiceInfo {
  voice_id: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
}

describe.skipIf(MODE !== 'list')('voice list', () => {
  it('prints the voices on the account (ids for voice.config.json)', async () => {
    const res = await fetch('https://api.elevenlabs.io/v1/voices', {
      headers: { 'xi-api-key': apiKey() },
    });
    if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${await res.text()}`);
    const { voices } = (await res.json()) as { voices: VoiceInfo[] };
    for (const v of voices) {
      const l = v.labels ?? {};
      const about = [l.gender, l.age, l.accent, l.description ?? l.descriptive, l.use_case]
        .filter(Boolean)
        .join(', ');
      console.log(`${v.voice_id}  ${v.name.padEnd(24)} ${about}`);
    }
    console.log(`${voices.length} voices. Put one id per speaker in voice.config.json.`);
  });
});

describe.skipIf(!MODE || MODE === 'list')('voice-over generator', () => {
  it('records missing clips and writes the manifest', { timeout: 60 * 60 * 1000 }, async () => {
    const lines = allVoiceLines();
    mkdirSync(OUT, { recursive: true });
    // VOICE_REDO=FCO,NAV: a speaker was recast, so drop their clips and record them again.
    const redo = new Set((process.env.VOICE_REDO ?? '').split(',').filter(Boolean));
    if (redo.size > 0 && MODE !== 'dry') {
      for (const [k, l] of lines) {
        const f = join(OUT, `${k}.mp3`);
        if (redo.has(l.speaker) && existsSync(f)) unlinkSync(f);
      }
    }
    const have = new Set(
      readdirSync(OUT)
        .filter((f) => f.endsWith('.mp3'))
        .map((f) => f.slice(0, -4)),
    );
    const limit = Number(process.env.VOICE_LIMIT ?? 0);
    const all = [...lines].filter(([k]) => !have.has(k));
    // VOICE_LIMIT (npm run voice:sample): a small batch spread over every speaker, to test first.
    const missing = limit > 0 ? sampleLines(all, limit) : all;
    const chars = (l: [string, { text: string }][]) => l.reduce((n, [, v]) => n + v.text.length, 0);
    const bySpeaker: Record<string, number> = {};
    for (const [, l] of lines) bySpeaker[l.speaker] = (bySpeaker[l.speaker] ?? 0) + 1;
    console.log(`${lines.size} lines (${chars([...lines])} characters):`, bySpeaker);
    console.log(`${missing.length} to record (${chars(missing)} characters)`);
    if (limit > 0) for (const [, l] of missing) console.log(`  ${l.speaker}: ${l.text}`);
    if (MODE === 'dry') return;

    const cfg = JSON.parse(
      readFileSync(join(process.cwd(), 'voice.config.json'), 'utf8'),
    ) as VoiceConfig;
    // Every speaker in this batch needs a voice id, checked before anything is recorded.
    const unset = [...new Set(missing.map(([, l]) => l.speaker))].filter((s) => !cfg.voices[s]);
    if (unset.length > 0) {
      throw new Error(
        `voice.config.json has no voice id for ${unset.join(', ')}. Run \`npm run voice:list\` to see your voices.`,
      );
    }
    const key = apiKey();
    let n = 0;
    for (const [k, l] of missing) {
      writeFileSync(join(OUT, `${k}.mp3`), await record(cfg, key, l.speaker, l.text));
      console.log(`[${++n}/${missing.length}] ${l.speaker}: ${l.text}`);
    }
    if (process.env.VOICE_PRUNE) {
      for (const k of have) if (!lines.has(k)) unlinkSync(join(OUT, `${k}.mp3`));
    }
    const keys = [...lines.keys()].filter((k) => existsSync(join(OUT, `${k}.mp3`))).sort();
    writeFileSync(join(OUT, 'manifest.json'), `${JSON.stringify({ keys })}\n`);
    console.log(`manifest: ${keys.length} clips`);
  });
});
