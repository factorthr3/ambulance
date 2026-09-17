import { log } from './logger.ts';

export interface RetryOptions {
  attempts?: number;
  baseDelayMs?: number;
  label?: string;
}

/**
 * Exponential backoff. Used around every network call — an unattended
 * pipeline that dies on one 429 is not unattended.
 */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = opts.attempts ?? 4;
  const base = opts.baseDelayMs ?? 2000;
  let lastError: unknown;

  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (i === attempts - 1) break;
      const delay = base * 2 ** i;
      log.warn(`${opts.label ?? 'call'} failed (attempt ${i + 1}/${attempts}), retrying in ${delay}ms: ${String(err)}`);
      await sleep(delay);
    }
  }
  throw lastError;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
