import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { prepareStartupCache, startupCacheName, withStartupCache } from '../e2e/firefox-startup-cache.ts';

/** Stands in for Firefox: records its launch and, like Firefox on close, writes the cache file it was given. */
function fakeFirefox({ writes = true, failOnLaunch = false, failOnPage = false, failOnClose = false } = {}) {
  const calls = { launches: [], pagesClosed: 0, browsersClosed: 0 };
  const launch = async options => {
    calls.launches.push(options);
    const file = options.env.MOZ_STARTUP_CACHE;
    // Like Firefox, the launch creates the profile's cache folder before it can fail.
    mkdirSync(path.dirname(file), { recursive: true });
    if (failOnLaunch) throw new Error('launch failed');
    return {
      newPage: async () => {
        if (failOnPage) throw new Error('page failed');
        return { close: async () => { calls.pagesClosed++; } };
      },
      close: async () => {
        calls.browsersClosed++;
        if (failOnClose) throw new Error(`close failed ${calls.browsersClosed}`);
        if (writes) writeFileSync(file, 'cache');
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

for (const [failure, message, browsersClosed] of [
  ['failOnLaunch', /launch failed/, 0],
  ['failOnPage', /page failed/, 1],
  ['failOnClose', /close failed 1/, 2],
]) {
  test(`a warm-up that fails (${failure}) leaves the test browser to start as before`, async () => {
    const firefox = fakeFirefox({ [failure]: true });
    const cache = await prepareStartupCache({}, firefox.launch);
    assert.equal(cache.file, undefined);
    // The first failure is the one reported, not the close attempted after it.
    assert.match(String(cache.error), message);
    assert.equal(firefox.calls.browsersClosed, browsersClosed);
    assert.equal(existsSync(path.dirname(firefox.calls.launches[0].env.MOZ_STARTUP_CACHE)), false);
    assert.doesNotThrow(cache.dispose);
  });
}

test('a successful warm-up reports no failure', async () => {
  const cache = await prepareStartupCache({}, fakeFirefox().launch);
  cache.dispose();
  assert.equal(cache.error, undefined);
});
