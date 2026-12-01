/**
 * Single-flight cache for `yt-dlp --dump-single-json` results.
 *
 * Two properties matter for a deployment where the engine is slow or the platform is throttling:
 *
 *  1. **Single flight.** One inspection asks the provider for metadata *and* for the format
 *     catalogue. Both need the same engine dump; without sharing, a failing dump is executed
 *     twice per request, which doubles latency and doubles pressure on a rate-limited IP.
 *  2. **Negative caching.** A dump that just failed will fail again within seconds. Remembering the
 *     failure briefly keeps a retry storm from hammering the platform, while still letting a genuine
 *     retry succeed a few seconds later.
 *
 * Aborted calls are never cached, and an in-flight call is only shared with callers that carry the
 * identical abort signal — one request always shares (its metadata and format stages pass the same
 * signal), while an unrelated request never inherits another client's cancellation.
 */
export class EngineJsonCache {
  #entries = new Map();
  #inflight = new Map();
  #ttlMs;
  #failureTtlMs;
  #maxEntries;

  /**
   * @param {{ ttlMs?: number, failureTtlMs?: number, maxEntries?: number }} [options]
   */
  constructor({ ttlMs = 60_000, failureTtlMs = 15_000, maxEntries = 50 } = {}) {
    this.#ttlMs = ttlMs;
    this.#failureTtlMs = failureTtlMs;
    this.#maxEntries = maxEntries;
  }

  /**
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} load
   * @param {{ signal?: AbortSignal }} [options]
   * @returns {Promise<T>}
   */
  async get(key, load, { signal } = {}, attempt = 0) {
    const hit = this.#entries.get(key);
    if (hit) {
      if (Date.now() - hit.at < hit.ttl) {
        if (hit.failed) throw hit.error;
        return hit.value;
      }
      this.#entries.delete(key);
    }

    if (signal?.aborted) throw signal.reason ?? abortError();

    // Only join a flight that is bound to the *same* abort signal (or to none at all): otherwise one
    // client disconnecting would cancel the lookup another client is waiting for.
    const inflight = this.#inflight.get(key);
    if (inflight && inflight.signal === (signal ?? null)) return inflight.promise;

    // A caller with a different signal still must not start a second platform call: wait for the
    // leader to settle, then re-read the cache (its result, or its negative entry) instead.
    if (inflight && attempt < 1) {
      // Wait for the leader, but stay cancellable: a client that goes away must not keep a
      // promise (and its request slot) alive until someone else's platform call finishes.
      await raceAbort(inflight.promise.catch(() => {}), signal);
      if (signal?.aborted) throw signal.reason ?? abortError();
      return this.get(key, load, { signal }, attempt + 1);
    }

    const promise = (async () => {
      try {
        const value = await load();
        this.#store(key, { value, ttl: this.#ttlMs });
        return value;
      } catch (error) {
        if (!isAbort(error)) this.#store(key, { error, failed: true, ttl: this.#failureTtlMs });
        throw error;
      } finally {
        if (this.#inflight.get(key)?.promise === promise) this.#inflight.delete(key);
      }
    })();

    this.#inflight.set(key, { promise, signal: signal ?? null });
    return promise;
  }

  /** Drops every cached value; used by tests and by explicit cache invalidation. */
  clear() {
    this.#entries.clear();
    this.#inflight.clear();
  }

  /** @returns {{ entries: number, inflight: number }} */
  stats() {
    return { entries: this.#entries.size, inflight: this.#inflight.size };
  }

  #store(key, entry) {
    if (this.#entries.size >= this.#maxEntries) {
      // Oldest insertion first: Map preserves insertion order.
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.set(key, { at: Date.now(), ...entry });
  }
}

/** Resolves with `promise`, or rejects with the signal's reason as soon as it aborts. */
function raceAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason ?? abortError());
  let onAbort;
  const aborted = new Promise((_resolve, reject) => {
    onAbort = () => reject(signal.reason ?? abortError());
    signal.addEventListener('abort', onAbort, { once: true });
  });
  // The loser of the race must never surface as an unhandled rejection.
  aborted.catch(() => {});
  return Promise.race([
    promise.finally(() => signal.removeEventListener?.('abort', onAbort)),
    aborted,
  ]);
}

function isAbort(error) {
  return error?.name === 'AbortError';
}

function abortError() {
  const error = new Error('Cancelled');
  error.name = 'AbortError';
  return error;
}
