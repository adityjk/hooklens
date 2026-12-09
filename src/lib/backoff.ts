export const MAX_ATTEMPTS = 5;

const BASE_DELAYS_MS = [5_000, 30_000, 120_000, 600_000, 3_600_000];

export function baseDelayMs(attempt: number): number {
  const index = Math.min(Math.max(attempt, 1), BASE_DELAYS_MS.length) - 1;
  return BASE_DELAYS_MS[index];
}

/** Exponential backoff with +/-20% jitter so retries do not stampede. */
export function nextDelayMs(attempt: number, rng: () => number = Math.random): number {
  const base = baseDelayMs(attempt);
  const jitter = 0.8 + rng() * 0.4;
  return Math.round(base * jitter);
}
