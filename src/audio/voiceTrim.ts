/**
 * Where the speech in a clip starts and ends (M11 voice-over): ElevenLabs clips carry ~0.1 s of
 * silence before the words and ~0.3 s after, which made radio calls late and kept lines on air
 * too long. Seconds from the start; a little `pad` is kept on each side so no breath is clipped.
 */
export function speechBounds(
  samples: Float32Array,
  sampleRate: number,
  threshold = 0.02,
  pad = 0.02,
): { start: number; end: number } {
  let first = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]) > threshold) {
      first = i;
      break;
    }
  }
  if (first < 0) return { start: 0, end: samples.length / sampleRate };
  let last = first;
  for (let i = samples.length - 1; i > first; i--) {
    if (Math.abs(samples[i]) > threshold) {
      last = i;
      break;
    }
  }
  const total = samples.length / sampleRate;
  return {
    start: Math.max(0, first / sampleRate - pad),
    end: Math.min(total, last / sampleRate + pad),
  };
}
