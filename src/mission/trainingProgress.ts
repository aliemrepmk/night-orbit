import { CONFIG } from '../config';
import type { StorageGetter } from '../ui/settings';

/**
 * The lesson list's memory (M12): which training lessons are done, and each one's best time.
 * Pure apart from the storage handed in; never throws (blocked or corrupt storage: no progress).
 */
export interface TrainingProgress {
  /** Lesson id → best time in seconds. A lesson is done once it has a time. */
  readonly best: Readonly<Record<string, number>>;
}

export const NO_PROGRESS: TrainingProgress = { best: {} };

/** Keeps only sane entries: `lessonN` ids with a positive, finite time. */
function sanitize(raw: unknown): TrainingProgress {
  const best: Record<string, number> = {};
  const b = (raw as { best?: unknown } | null)?.best;
  if (b && typeof b === 'object') {
    for (const [id, t] of Object.entries(b as Record<string, unknown>)) {
      if (/^lesson\d+$/.test(id) && typeof t === 'number' && Number.isFinite(t) && t > 0)
        best[id] = t;
    }
  }
  return { best };
}

export function loadProgress(
  storage: StorageGetter,
  key: string = CONFIG.training.storageKey,
): TrainingProgress {
  try {
    const text = storage()?.getItem(key);
    return text ? sanitize(JSON.parse(text)) : NO_PROGRESS;
  } catch {
    return NO_PROGRESS;
  }
}

/** Saves; false when storage is unavailable (progress then lasts until the page closes). */
export function saveProgress(
  storage: StorageGetter,
  p: TrainingProgress,
  key: string = CONFIG.training.storageKey,
): boolean {
  try {
    const st = storage();
    if (!st) return false;
    st.setItem(key, JSON.stringify(p));
    return true;
  } catch {
    return false;
  }
}

/** A lesson finished in `seconds`: the new progress, and whether it was a first or a best. */
export function recordLesson(
  p: TrainingProgress,
  id: string,
  seconds: number,
): { progress: TrainingProgress; first: boolean; best: boolean } {
  const old = p.best[id];
  const first = old === undefined;
  const best = first || seconds < old;
  return {
    progress: best ? { best: { ...p.best, [id]: seconds } } : p,
    first,
    best,
  };
}

/** The first lesson (in order) not done yet, or null when the course is complete. */
export function nextLesson(p: TrainingProgress, ids: readonly string[]): string | null {
  return ids.find((id) => p.best[id] === undefined) ?? null;
}

/** "1:07" for a best time. */
export function lessonTime(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
