/**
 * Inspection cache: remembers a *successful* inspection per platform + content id.
 *
 * Why: one user action can otherwise cost several platform requests (metadata lookup, stream
 * discovery, another discovery when the job is created, and again on every retry). On a shared
 * datacenter IP that is exactly how a soft rate limit turns into a hard one.
 *
 * What is stored: the presentation result — title, author, duration, thumbnails and the *format
 * catalogue*. The catalogue carries format ids/selectors, never signed media URLs, so an expired
 * entry cannot hand a stale stream URL to a download: yt-dlp resolves the actual URL when it runs,
 * and job creation re-resolves the catalogue through this cache before the worker starts.
 *
 * What is never stored: failures (a transient 429 must not be cached as a success, and a permanent
 * error must not be cached as a fact), anything user-specific, and anything from another origin.
 *
 * The store is an interface (`get/set/delete/clear/size`) with a process-memory implementation, so
 * a Redis adapter can replace it without touching call sites.
 */

/** @typedef {{ get(key: string): Promise<{ value: any, ageMs: number } | null>, set(key: string, value: any): Promise<void>, delete(key: string): Promise<void>, clear(): Promise<void>, size(): number }} CacheStore */

export class MemoryTtlStore {
  #entries = new Map();
  #ttlMs;
  #maxEntries;
  #now;

  constructor({ ttlMs = 120_000, maxEntries = 200, now = Date.now } = {}) {
    this.#ttlMs = ttlMs;
    this.#maxEntries = maxEntries;
    this.#now = now;
  }

  async get(key) {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    const ageMs = this.#now() - entry.at;
    if (ageMs >= this.#ttlMs) {
      this.#entries.delete(key);
      return null;
    }
    return { value: entry.value, ageMs };
  }

  async set(key, value) {
    if (this.#maxEntries > 0 && this.#entries.size >= this.#maxEntries) {
      // Oldest first: Map preserves insertion order, and re-setting refreshes an entry's position.
      const oldest = this.#entries.keys().next().value;
      if (oldest !== undefined) this.#entries.delete(oldest);
    }
    this.#entries.delete(key);
    this.#entries.set(key, { value, at: this.#now() });
  }

  async delete(key) {
    this.#entries.delete(key);
  }

  async clear() {
    this.#entries.clear();
  }

  size() {
    return this.#entries.size;
  }
}

export class InspectionCache {
  #store;
  #locks = new Map();
  #stats = { hits: 0, misses: 0, stores: 0, skipped: 0 };

  /**
   * @param {{ store?: CacheStore, ttlMs?: number, maxEntries?: number, now?: () => number, enabled?: boolean }} [options]
   */
  constructor({ store = null, ttlMs = 120_000, maxEntries = 200, now = Date.now, enabled = true } = {}) {
    this.enabled = enabled && ttlMs > 0;
    this.#store = store ?? new MemoryTtlStore({ ttlMs, maxEntries, now });
  }

  /** Builds the key from platform + canonical content id — never from a raw URL. */
  static keyFor(platform, contentId) {
    return `${platform}:${contentId}`;
  }

  /** @returns {Promise<{ value: any, ageMs: number } | null>} */
  async get(platform, contentId) {
    if (!this.enabled) return null;
    const key = InspectionCache.keyFor(platform, contentId);
    const hit = await this.#store.get(key);
    if (hit) this.#stats.hits += 1;
    else this.#stats.misses += 1;
    return hit;
  }

  async set(platform, contentId, value) {
    if (!this.enabled) return;
    if (!isCacheable(value)) {
      this.#stats.skipped += 1;
      return;
    }
    await this.#store.set(InspectionCache.keyFor(platform, contentId), value);
    this.#stats.stores += 1;
  }

  async delete(platform, contentId) {
    await this.#store.delete(InspectionCache.keyFor(platform, contentId));
  }

  async clear() {
    await this.#store.clear();
    this.#locks.clear();
  }

  stats() {
    return { ...this.#stats, size: this.#store.size(), enabled: this.enabled };
  }

  /**
   * Serializes work per content id so two concurrent inspections of the same video share one
   * platform call instead of racing each other into it.
   *
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async runExclusive(key, fn) {
    const prior = this.#locks.get(key) ?? Promise.resolve();
    let release;
    const mine = new Promise((resolve) => {
      release = resolve;
    });
    const chained = prior.then(() => mine, () => mine);
    this.#locks.set(key, chained);
    await prior.catch(() => {});
    try {
      return await fn();
    } finally {
      release();
      if (this.#locks.get(key) === chained) this.#locks.delete(key);
    }
  }
}

/**
 * Only a genuine, usable result is worth remembering. A failed discovery leaves the catalogue empty
 * and a limitation behind; caching that would pin a transient platform problem in place for minutes.
 */
function isCacheable(value) {
  if (!value || typeof value !== 'object') return false;
  if (value.discovery?.status === 'failed') return false;
  return Array.isArray(value.formats) && Array.isArray(value.audioOptions);
}
