import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Request-scoped context (correlation id + platform/content id).
 *
 * Diagnostics for a failed yt-dlp call are written deep inside the process wrapper, which has no
 * access to the Express request. Threading a `requestId` parameter through every layer just to log
 * it invites it being forgotten, so the id travels in an AsyncLocalStorage instead: the middleware
 * installs it once and any log record — engine, FFmpeg, provider — can attach it.
 *
 * Absent context (CLI scripts, tests, the worker's own async chains started outside a request) is a
 * normal state: `currentRequestContext()` simply returns null.
 */
const storage = new AsyncLocalStorage();

/**
 * Runs `fn` with the given context. Used by the HTTP middleware and worth using in scripts.
 * @template T
 * @param {{ requestId?: string, platform?: string, contentId?: string, route?: string }} context
 * @param {() => T} fn
 * @returns {T}
 */
export function runWithRequestContext(context, fn) {
  return storage.run({ ...context }, fn);
}

/** @returns {{ requestId?: string, platform?: string, contentId?: string, route?: string } | null} */
export function currentRequestContext() {
  return storage.getStore() ?? null;
}
