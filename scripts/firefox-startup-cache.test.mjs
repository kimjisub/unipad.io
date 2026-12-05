import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { prepareStartupCache, startupCacheName, withStartupCache } from '../e2e/firefox-startup-cache.ts';

/** Stands in for Firefox: records its launch and, like Firefox on close, writes the cache file it was given. */
function fakeFirefox({ writes = true, failOnPage = false } = {}) {
  const calls = { launches: [], pagesClosed: 0, browsersClosed: 0 };
  const launch = async options => {
    calls.launches.push(options);
    const file = options.env.MOZ_STARTUP_CACHE;
    return {
      newPage: async () => {
        if (failOnPage) throw new Error('page failed');
        return { close: async () => { calls.pagesClosed++; } };
      },
      close: async () => {
        calls.browsersClosed++;
        if (writes) {
          mkdirSync(path.dirname(file), { recursive: true });
          writeFileSync(file, 'cache');
        }
      },
    };
  };
  return { calls, launch };
}

test('the test browser starts on the cache file and keeps its other environment', () => {
  const logged = { firefoxUserPrefs: { 'media.volume_scale': '0.0' }, env: { MOZ_LOG: 'IndexedDB:2', MOZ_LOG_FILE: '/logs/firefox' } };
  const cached = withStartupCache(logged, '/tmp/cache/startupCache');
  assert.equal(cached.env.MOZ_STARTUP_CACHE, '/tmp/cache/startupCache');
  assert.equal(cached.env.MOZ_LOG, 'IndexedDB:2');
  assert.equal(cached.env.MOZ_LOG_FILE, '/logs/firefox');
  assert.equal(cached.env.PATH, process.env.PATH);
  assert.deepEqual(cached.firefoxUserPrefs, logged.firefoxUserPrefs);
  assert.equal(logged.env.MOZ_STARTUP_CACHE, undefined);
});

test('the warm-up launches with the same options, opens a page and closes before the cache is used', async () => {
  const firefox = fakeFirefox();
  const options = { firefoxUserPrefs: { 'ui.prefersReducedMotion': 1 }, env: { MOZ_DISABLE_CONTENT_SANDBOX: '1' } };
  const cache = await prepareStartupCache(options, firefox.launch);
  try {
    assert.equal(firefox.calls.launches.length, 1);
    const [launched] = firefox.calls.launches;
    assert.deepEqual(launched.firefoxUserPrefs, options.firefoxUserPrefs);
    assert.equal(launched.env.MOZ_DISABLE_CONTENT_SANDBOX, '1');
    assert.equal(path.basename(launched.env.MOZ_STARTUP_CACHE), startupCacheName);
    assert.equal(cache.file, launched.env.MOZ_STARTUP_CACHE);
    assert.deepEqual({ pages: firefox.calls.pagesClosed, browsers: firefox.calls.browsersClosed }, { pages: 1, browsers: 1 });
  } finally {
    cache.dispose();
  }
  assert.equal(existsSync(path.dirname(cache.file)), false);
});

test('without a written cache the test browser starts as before', async () => {
  const cache = await prepareStartupCache({}, fakeFirefox({ writes: false }).launch);
  cache.dispose();
  assert.equal(cache.file, undefined);
});

test('a failed warm-up closes its browser and removes its folder', async () => {
  const firefox = fakeFirefox({ failOnPage: true });
  await assert.rejects(prepareStartupCache({}, firefox.launch), /page failed/);
  assert.equal(firefox.calls.browsersClosed, 1);
  assert.equal(existsSync(path.dirname(firefox.calls.launches[0].env.MOZ_STARTUP_CACHE)), false);
});
