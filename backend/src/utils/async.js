import { TimeoutError } from './errors.js';

/**
 * Races a promise against a timeout. The timer is always cleared so the process can exit.
 * The underlying operation is expected to react to `signal` where possible.
 */
export async function withTimeout(promise, ms, { message = 'The operation timed out.', code = 'TIMEOUT', details } = {}) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new TimeoutError(message, { code, details })), ms);
        timer.unref?.();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function delay(ms, { signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error('Aborted'));
    };
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/** Small concurrency-limited map used by the worker when several jobs are queued. */
export async function mapLimit(items, limit, mapper) {
  const results = [];
  const queue = [...items.entries()];
  const workers = Array.from({ length: Math.min(limit, queue.length) }, async () => {
    for (;;) {
      const next = queue.shift();
      if (!next) return;
      const [index, item] = next;
      results[index] = await mapper(item, index);
    }
  });
  await Promise.all(workers);
  return results;
}

export function clampPercent(value) {
  if (!Number.isFinite(value)) return null;
  return Math.max(0, Math.min(100, Math.round(value * 10) / 10));
}
