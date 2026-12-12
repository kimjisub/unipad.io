import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const javascript = ts.transpileModule(readFileSync(new URL('./firebase.ts', import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

for (const outcome of ['activated', 'rejected']) {
  test(`database services are ready while Remote Config is pending (${outcome})`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let resolve, reject;
    const fetch = new Promise((yes, no) => { resolve = yes; reject = no; });
    const calls = [];
    const app = {};
    const database = {};
    const remoteConfig = {};
    const exports = {};
    const modules = {
      'firebase/app': { getApps: () => [], initializeApp: () => app },
      'firebase/analytics': { isSupported: async () => false },
      'firebase/performance': { getPerformance: () => ({}) },
      'firebase/remote-config': {
        getRemoteConfig: () => remoteConfig,
        fetchAndActivate: () => { calls.push('config-fetch'); return fetch; },
      },
      'firebase/database': { getDatabase: () => { calls.push('database'); return database; } },
      'firebase/messaging': { isSupported: async () => false },
      './firebaseSocket': { dropSocketFailureRecordedWhileLeaving: () => {} },
      './analytics/collectionPolicy': { rememberAnalyticsOptOut: () => {} },
    };
    vm.runInNewContext(javascript, {
      exports, window: {},
      process: { env: { NEXT_PUBLIC_FIREBASE_API_KEY: 'fake', NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: 'fake.invalid',
        NEXT_PUBLIC_FIREBASE_PROJECT_ID: 'fake', NEXT_PUBLIC_FIREBASE_APP_ID: 'fake' } },
      require(name) { assert.ok(modules[name], name); return modules[name]; },
    });
    const initializing = exports.initFirebaseServices();
    assert.equal(exports.initFirebaseServices(), initializing, 'concurrent callers share initialization');
    const timedOut = Symbol('store deadline');
    const beforeDeadline = Promise.race([
      initializing, new Promise(done => setTimeout(() => done(timedOut), 5000)),
    ]);
    // Initialization waits on promises only, never on a timer: one macrotask lets every resolved step finish.
    const settled = () => new Promise(done => setImmediate(done));
    await settled();
    t.mock.timers.tick(5000);
    const services = await beforeDeadline;
    // Settle both paths even on the failing baseline; do not leave a rejected promise behind.
    const settle = () => (outcome === 'activated' ? resolve(true) : reject(new Error('Remote Config unavailable')));
    if (services === timedOut) settle();
    assert.notEqual(services, timedOut, 'Remote Config must not consume the store lookup deadline');
    assert.equal(services.database, database);
    assert.equal(services.remoteConfig, remoteConfig);
    assert.deepEqual(calls, ['config-fetch', 'database']);
    // Analytics page views still wait for activation: it stays pending until the fetch settles.
    const pending = Symbol('pending');
    assert.equal(await Promise.race([services.remoteConfigActivation, settled().then(() => pending)]), pending);
    settle();
    assert.equal(await services.remoteConfigActivation, outcome === 'activated');
    assert.equal(remoteConfig.settings.fetchTimeoutMillis, 10000);
  });
}
