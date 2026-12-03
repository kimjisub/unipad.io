// Run with: node --import tsx --test src/lib/analytics/homeStartClicks.test.mjs
// The sink is a recorder, so no event reaches Firebase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { HELD_PRESS_KEY, HomeStartEvent, holdPress, recordHomeStartClicks, sendHeldPress, tabStorage, takeHeldPress } from './homeStartClicks.ts';

function page() {
  // Fragment links: jsdom cannot open another document.
  const dom = new JSDOM(`<!doctype html><body>
    <section id="hero">
      <a href="#play" data-start-link="web"><svg></svg><span>Play on Web</span></a>
      <a href="#google-play" data-start-link="google_play"><span>Google Play</span></a>
      <a href="#app-store" data-start-link="app_store">App Store</a>
      <a href="#guide">Guide</a>
      <a href="#unknown" data-start-link="toString">Unknown</a>
    </section>
    <section id="cta"><a href="#cta-app-store" data-start-link="app_store">App Store</a></section>
  </body>`, { url: 'https://unipad-ci.invalid' });
  const { document, MouseEvent } = dom.window;
  const hero = document.getElementById('hero');
  const press = (selector, init = {}, type = 'click') => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...init });
    document.querySelector(selector).dispatchEvent(event);
    return event;
  };
  return { document, hero, press };
}

test('uses the three home start event names', () => {
  assert.deepEqual(Object.values(HomeStartEvent), ['home_web_click', 'home_google_play_click', 'home_app_store_click']);
});

test('each press of a start button is recorded once, by the button pressed', () => {
  const { hero, press } = page();
  const events = [];
  recordHomeStartClicks(hero, (name) => events.push(name));
  press('#hero [data-start-link="web"] span');
  press('#hero [data-start-link="google_play"]');
  press('#hero [data-start-link="google_play"] span');
  press('#hero [data-start-link="app_store"]');
  assert.deepEqual(events, ['home_web_click', 'home_google_play_click', 'home_google_play_click', 'home_app_store_click']);
});

test('a middle click that opens a new tab counts; other buttons and other links do not', () => {
  const { hero, press } = page();
  const events = [];
  recordHomeStartClicks(hero, (name) => events.push(name));
  press('#hero [data-start-link="app_store"]', { button: 1 }, 'auxclick');
  press('#hero [data-start-link="app_store"]', { button: 2 }, 'auxclick');
  press('#hero a[href="#guide"]');
  press('#hero [data-start-link="toString"]');
  press('#cta a');
  assert.deepEqual(events, ['home_app_store_click']);
});

test('a record that throws neither escapes nor stops the link from being followed', () => {
  const { hero, press } = page();
  recordHomeStartClicks(hero, () => { throw new Error('analytics blocked'); });
  for (const link of ['web', 'google_play', 'app_store']) {
    const event = press(`#hero [data-start-link="${link}"]`);
    assert.equal(event.defaultPrevented, false, link);
  }
});

test('the record never cancels or stops the press', () => {
  const { document, hero, press } = page();
  const reached = [];
  document.addEventListener('click', (event) => reached.push(event.defaultPrevented));
  recordHomeStartClicks(hero, () => {});
  press('#hero [data-start-link="web"]');
  assert.deepEqual(reached, [false]);
});

test('stopping removes the listeners', () => {
  const { hero, press } = page();
  const events = [];
  const stop = recordHomeStartClicks(hero, (name) => events.push(name));
  stop();
  press('#hero [data-start-link="web"]');
  press('#hero [data-start-link="web"]', { button: 1 }, 'auxclick');
  assert.deepEqual(events, []);
});

/** A Map-backed session storage; `fail` names the methods that throw, `keep` makes removal do nothing. */
function storage({ fail = [], keep = false } = {}) {
  const items = new Map();
  const guard = (method) => { if (fail.includes(method)) throw new DOMException('denied', 'SecurityError'); };
  return {
    items,
    getItem: (key) => { guard('getItem'); return items.has(key) ? items.get(key) : null; },
    setItem: (key, value) => { guard('setItem'); items.set(key, String(value)); },
    removeItem: (key) => { guard('removeItem'); if (!keep) items.delete(key); },
  };
}

test('a plain press of the web button is held for the next page, not sent; other presses are sent at once', () => {
  const { hero, press } = page();
  const sent = [];
  const held = [];
  recordHomeStartClicks(hero, (name) => sent.push(name), (name) => { held.push(name); return true; });
  press('#hero [data-start-link="web"] span');
  press('#hero [data-start-link="google_play"]');
  press('#hero [data-start-link="app_store"]');
  assert.deepEqual(held, ['home_web_click']);
  assert.deepEqual(sent, ['home_google_play_click', 'home_app_store_click']);
});

test('a web press that leaves the home page open is sent at once', () => {
  const { document, hero, press } = page();
  const sent = [];
  const held = [];
  recordHomeStartClicks(hero, (name) => sent.push(name), (name) => { held.push(name); return true; });
  for (const key of ['ctrlKey', 'metaKey', 'shiftKey', 'altKey']) press('#hero [data-start-link="web"]', { [key]: true });
  press('#hero [data-start-link="web"]', { button: 1 }, 'auxclick');
  document.querySelector('#hero [data-start-link="web"]').setAttribute('target', '_blank');
  press('#hero [data-start-link="web"]');
  assert.deepEqual(held, []);
  assert.equal(sent.length, 6);
  assert.ok(sent.every((name) => name === 'home_web_click'));
});

test('a web press is sent at once when it cannot be held, and still followed', () => {
  for (const hold of [() => false, () => { throw new Error('storage denied'); }]) {
    const { hero, press } = page();
    const sent = [];
    recordHomeStartClicks(hero, (name) => sent.push(name), hold);
    const event = press('#hero [data-start-link="web"]');
    assert.deepEqual(sent, ['home_web_click']);
    assert.equal(event.defaultPrevented, false);
  }
});

test('a held press keeps only the event name, and is sent once', () => {
  const tab = storage();
  assert.equal(holdPress(tab, 'home_web_click'), true);
  assert.deepEqual([...tab.items], [[HELD_PRESS_KEY, 'home_web_click']]);
  const sent = [];
  sendHeldPress(tab, (name) => sent.push(name));
  sendHeldPress(tab, (name) => sent.push(name));
  assert.deepEqual(sent, ['home_web_click']);
  assert.equal(tab.items.size, 0);
});

test('denied or broken storage holds nothing and sends nothing twice', () => {
  assert.equal(holdPress(null, 'home_web_click'), false);
  assert.equal(holdPress(storage({ fail: ['setItem'] }), 'home_web_click'), false);
  assert.equal(takeHeldPress(null), null);
  assert.equal(takeHeldPress(storage({ fail: ['getItem'] })), null);
  // A press that cannot be removed would be sent again on every visit to /play.
  for (const broken of [storage({ fail: ['removeItem'] }), storage({ keep: true })]) {
    broken.items.set(HELD_PRESS_KEY, 'home_web_click');
    assert.equal(takeHeldPress(broken), null);
  }
  assert.equal(tabStorage({ get sessionStorage() { throw new DOMException('denied', 'SecurityError'); } }), null);
});

test('an unknown held value is removed and not sent', () => {
  const tab = storage();
  tab.items.set(HELD_PRESS_KEY, 'home_google_play_click');
  const sent = [];
  sendHeldPress(tab, (name) => sent.push(name));
  assert.deepEqual(sent, []);
  assert.equal(tab.items.size, 0);
});
