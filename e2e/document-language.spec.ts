import { test, expect } from './browser';
import { expectDocumentLanguage as checkLanguage } from './document-language';
test('language lookup honours its existing deadline while native execution is paused', async ({ page, context }, info) => {
  test.setTimeout(30000);
  await page.goto('/docs/guide#web');
  await checkLanguage(page, 'en');
  const cdp = await context.newCDPSession(page);
  await cdp.send('Debugger.enable');
  const paused = new Promise<void>(resolve => cdp.once('Debugger.paused', () => resolve()));
  await cdp.send('Debugger.pause');
  await paused;
  let completed = false;
  const started = Date.now();
  const assertion = checkLanguage(page, 'en').then(() => { completed = true; return 'passed'; }, () => { completed = true; return 'failed'; });
  let beforeResume;
  let outcome;
  try {
    await new Promise(resolve => setTimeout(resolve, 6000));
    beforeResume = { completed, elapsedMs: Date.now() - started };
  } finally {
    await cdp.send('Debugger.resume');
    outcome = await assertion;
    await cdp.detach();
  }
  await info.attach('native-language-deadline', {body: JSON.stringify({ beforeResume, outcome }), contentType:'application/json'});
  expect(beforeResume.completed).toBe(true);
  expect(outcome).toBe('failed');
  await checkLanguage(page, 'en');
  await expect(checkLanguage(page, 'ko')).rejects.toThrow();
});
