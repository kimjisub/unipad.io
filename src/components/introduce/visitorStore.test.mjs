import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';

import { VISITOR_STORE_ATTRIBUTE, VISITOR_STORE_SCRIPT, visitorStore } from './visitorStore.ts';

const webkit = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
const visitors = {
  'Android phone': ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/140.0.0.0 Mobile Safari/537.36', 5, 'google_play'],
  'Android Firefox': ['Mozilla/5.0 (Android 15; Mobile; rv:140.0) Gecko/140.0 Firefox/140.0', 5, 'google_play'],
  iPhone: [`Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) ${webkit} Version/18.5 Mobile/15E148 Safari/604.1`, 5, 'app_store'],
  'iPad asking for desktop pages': [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${webkit} Version/18.5 Safari/605.1.15`, 5, 'app_store'],
  Mac: [`Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${webkit} Version/18.5 Safari/605.1.15`, 0, null],
  'Windows touch screen': ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36', 10, null],
  Linux: ['Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0', 0, null],
  'no name at all': ['', 0, null],
};

for (const [name, [userAgent, maxTouchPoints, store]] of Object.entries(visitors)) {
  test(`${name}: the page script and the component both find ${store ?? 'no store'}`, () => {
    assert.equal(visitorStore({ userAgent, maxTouchPoints }), store);
    const { window } = new JSDOM(`<div id="home"><script>${VISITOR_STORE_SCRIPT}</script></div>`, {
      runScripts: 'dangerously',
      beforeParse(page) {
        Object.defineProperty(page.navigator, 'userAgent', { value: userAgent });
        Object.defineProperty(page.navigator, 'maxTouchPoints', { value: maxTouchPoints });
      },
    });
    assert.equal(window.document.getElementById('home').getAttribute(VISITOR_STORE_ATTRIBUTE), store);
  });
}
