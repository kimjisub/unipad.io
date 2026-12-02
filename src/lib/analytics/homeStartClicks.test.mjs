// Run with: node --import tsx --test src/lib/analytics/homeStartClicks.test.mjs
// The sink is a recorder, so no event reaches Firebase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { HomeStartEvent, recordHomeStartClicks } from './homeStartClicks.ts';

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
