import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EngineJsonCache } from '../../src/services/media/engine-json-cache.js';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

describe('EngineJsonCache', () => {
  it('serves metadata and format discovery from a single engine call', async () => {
    const cache = new EngineJsonCache();
    let calls = 0;
    const load = async () => {
      calls += 1;
      await tick(10);
      return { title: 'once' };
    };

    // This is exactly what one inspection does: getAvailableFormats + getMetadata.
    const [first, second] = await Promise.all([cache.get('k', load), cache.get('k', load)]);
    assert.equal(calls, 1, 'concurrent lookups share one dump instead of running yt-dlp twice');
    assert.deepEqual(first, second);

    const third = await cache.get('k', load);
    assert.equal(calls, 1, 'the resolved value stays cached for its TTL');
    assert.equal(third.title, 'once');
  });

  it('remembers a failure briefly so a retry does not hammer the platform', async () => {
    const cache = new EngineJsonCache({ failureTtlMs: 40 });
    let calls = 0;
    const failure = Object.assign(new Error('engine exploded'), { code: 'PROVIDER_NO_FORMATS' });
    const load = async () => {
      calls += 1;
      throw failure;
    };

    await assert.rejects(() => cache.get('k', load), /engine exploded/);
    await assert.rejects(() => cache.get('k', load), (error) => error.code === 'PROVIDER_NO_FORMATS');
    assert.equal(calls, 1, 'the second call inside the failure TTL is not retried');

    await tick(60);
    await assert.rejects(() => cache.get('k', load), /engine exploded/);
    assert.equal(calls, 2, 'once the failure TTL expires a genuine retry is allowed');
  });

  it('never caches a cancelled lookup', async () => {
    const cache = new EngineJsonCache({ failureTtlMs: 5_000 });
    let calls = 0;
    const abort = new Error('Cancelled');
    abort.name = 'AbortError';
    const load = async () => {
      calls += 1;
      throw abort;
    };

    await assert.rejects(() => cache.get('k', load), (error) => error.name === 'AbortError');
    await assert.rejects(() => cache.get('k', load), (error) => error.name === 'AbortError');
    assert.equal(calls, 2, 'a cancellation says nothing about the media, so it must not be cached');
  });

  it('refuses to start work for an already-aborted caller', async () => {
    const cache = new EngineJsonCache();
    const controller = new AbortController();
    controller.abort(new Error('client went away'));
    let calls = 0;
    await assert.rejects(
      () => cache.get('k', async () => { calls += 1; return {}; }, { signal: controller.signal }),
      /client went away/,
    );
    assert.equal(calls, 0);
  });

  it('never starts a second platform call for a caller with its own AbortSignal', async () => {
    const cache = new EngineJsonCache();
    let calls = 0;
    const load = async () => {
      calls += 1;
      await tick(10);
      return { ok: true };
    };
    // Caller A has a signal, caller B does not. B must not race A into a second engine dump: it
    // waits for A's flight and reuses the result — while still being able to cancel its own wait.
    const controller = new AbortController();
    const [first, second] = await Promise.all([
      cache.get('k', load, { signal: controller.signal }),
      cache.get('k', load),
    ]);
    assert.equal(calls, 1, 'two concurrent callers, one platform call');
    assert.deepEqual(first, second);
  });

  it('lets a waiting caller cancel its own wait without cancelling the leader', async () => {
    const cache = new EngineJsonCache();
    let calls = 0;
    let releaseLeader;
    const leaderGate = new Promise((resolve) => {
      releaseLeader = resolve;
    });
    const leader = cache.get('k', async () => {
      calls += 1;
      await leaderGate;
      return { ok: true };
    });

    const controller = new AbortController();
    const waiter = cache.get('k', async () => {
      calls += 1;
      return { ok: 'second' };
    }, { signal: controller.signal });
    controller.abort(Object.assign(new Error('client went away'), { name: 'AbortError' }));
    await assert.rejects(() => waiter, /client went away/);

    releaseLeader();
    assert.deepEqual(await leader, { ok: true });
    assert.equal(calls, 1, 'the aborting waiter never caused a second dump');
  });

  it('bounds its memory and can be cleared', async () => {
    const cache = new EngineJsonCache({ maxEntries: 2 });
    for (const key of ['a', 'b', 'c']) {
      await cache.get(key, async () => ({ key }));
    }
    assert.equal(cache.stats().entries, 2);
    cache.clear();
    assert.equal(cache.stats().entries, 0);
  });
});
