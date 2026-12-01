import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { InspectionCache, MemoryTtlStore } from '../../src/services/media/inspection-cache.js';

const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function inspection(overrides = {}) {
  return {
    platform: 'youtube',
    contentId: 'abc12345678',
    title: 'Cached video',
    formats: [{ id: 'video:137', label: '1080p' }],
    audioOptions: [],
    limitations: [],
    discovery: { status: 'ok', category: null, retryable: false, retryAfterSec: null },
    ...overrides,
  };
}

describe('InspectionCache', () => {
  it('serves a fresh entry and reports its age', async () => {
    let now = 1_000;
    const cache = new InspectionCache({ ttlMs: 1_000, now: () => now });
    await cache.set('youtube', 'abc12345678', inspection());

    now += 250;
    const hit = await cache.get('youtube', 'abc12345678');
    assert.ok(hit);
    assert.equal(hit.ageMs, 250);
    assert.equal(hit.value.title, 'Cached video');
    assert.equal(cache.stats().hits, 1);
  });

  it('expires entries after the TTL', async () => {
    let now = 0;
    const cache = new InspectionCache({ ttlMs: 1_000, now: () => now });
    await cache.set('youtube', 'abc12345678', inspection());

    now += 1_001;
    assert.equal(await cache.get('youtube', 'abc12345678'), null);
    assert.equal(cache.stats().misses, 1);
  });

  it('never caches a failed discovery', async () => {
    const cache = new InspectionCache({ ttlMs: 60_000 });
    await cache.set('youtube', 'abc12345678', inspection({
      formats: [],
      audioOptions: [],
      discovery: { status: 'failed', category: 'RATE_LIMITED', retryable: true, retryAfterSec: 60 },
    }));
    assert.equal(await cache.get('youtube', 'abc12345678'), null, 'a 429 must not be frozen in place');
    assert.equal(cache.stats().skipped, 1);
  });

  it('keeps platforms and content ids apart', async () => {
    const cache = new InspectionCache({ ttlMs: 60_000 });
    await cache.set('youtube', 'sameid00001', inspection({ title: 'youtube one' }));
    await cache.set('instagram', 'sameid00001', inspection({ platform: 'instagram', title: 'instagram one' }));

    assert.equal((await cache.get('youtube', 'sameid00001')).value.title, 'youtube one');
    assert.equal((await cache.get('instagram', 'sameid00001')).value.title, 'instagram one');
    assert.equal(InspectionCache.keyFor('youtube', 'sameid00001'), 'youtube:sameid00001');
    assert.equal(await cache.get('youtube', 'otherid0001'), null, 'no cross-content leakage');
  });

  it('is disabled cleanly when the TTL is zero', async () => {
    const cache = new InspectionCache({ ttlMs: 0 });
    assert.equal(cache.enabled, false);
    await cache.set('youtube', 'abc12345678', inspection());
    assert.equal(await cache.get('youtube', 'abc12345678'), null);
  });

  it('bounds its memory and can be cleared', async () => {
    const cache = new InspectionCache({ ttlMs: 60_000, maxEntries: 2 });
    for (const id of ['one00000001', 'two00000002', 'three0000003']) {
      await cache.set('youtube', id, inspection({ contentId: id }));
    }
    assert.equal(cache.stats().size, 2, 'oldest entry evicted');
    assert.equal(await cache.get('youtube', 'one00000001'), null);
    await cache.clear();
    assert.equal(cache.stats().size, 0);
  });

  it('serializes concurrent work for one key and lets other keys run in parallel', async () => {
    const cache = new InspectionCache({ ttlMs: 60_000 });
    const order = [];
    let active = 0;
    let maxActiveSameKey = 0;

    const job = (key, id) => cache.runExclusive(key, async () => {
      active += 1;
      maxActiveSameKey = Math.max(maxActiveSameKey, active);
      order.push(`start:${id}`);
      await tick(15);
      order.push(`end:${id}`);
      active -= 1;
      return id;
    });

    const results = await Promise.all([job('youtube:a', 1), job('youtube:a', 2), job('youtube:b', 3)]);
    assert.deepEqual(results, [1, 2, 3]);
    assert.equal(maxActiveSameKey, 2, 'different keys overlap, so unrelated work is not serialized');
    // Same-key work never overlaps: entry 2 starts only after entry 1 finished.
    assert.deepEqual(order.slice(0, 3), ['start:1', 'start:3', 'end:1']);
  });

  it('releases a key when the work throws, so a later attempt is not blocked', async () => {
    const cache = new InspectionCache({ ttlMs: 60_000 });
    await assert.rejects(() => cache.runExclusive('k', async () => {
      throw new Error('boom');
    }), /boom/);
    assert.equal(await cache.runExclusive('k', async () => 'recovered'), 'recovered');
  });

  it('accepts an injectable store so a Redis adapter can replace memory later', async () => {
    const calls = [];
    const store = {
      async get(key) { calls.push(['get', key]); return null; },
      async set(key) { calls.push(['set', key]); },
      async delete(key) { calls.push(['delete', key]); },
      async clear() { calls.push(['clear']); },
      size() { return 0; },
    };
    const cache = new InspectionCache({ store });
    await cache.set('youtube', 'abc12345678', inspection());
    await cache.get('youtube', 'abc12345678');
    await cache.delete('youtube', 'abc12345678');
    assert.deepEqual(calls.map(([op]) => op), ['set', 'get', 'delete']);
  });

  it('MemoryTtlStore refreshes an entry when it is written again', async () => {
    let now = 0;
    const store = new MemoryTtlStore({ ttlMs: 100, now: () => now });
    await store.set('k', 1);
    now += 60;
    await store.set('k', 2);
    now += 60;
    assert.deepEqual(await store.get('k'), { value: 2, ageMs: 60 });
  });
});
