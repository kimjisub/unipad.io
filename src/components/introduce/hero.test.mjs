import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, test } from 'node:test';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unipad-ci.invalid', pretendToBeVisual: true });
for (const name of ['window', 'document', 'HTMLElement', 'Element', 'SVGElement']) {
  globalThis[name] = dom.window[name];
}
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let reducedMotion = false;
window.matchMedia = (query) => ({
  matches: query.includes('prefers-reduced-motion') ? reducedMotion : true,
  addEventListener() {},
  removeEventListener() {},
});

// Frames are driven by the test. The canvas only counts how often it is repainted.
let now = 0;
let frames = new Map();
let nextFrame = 1;
globalThis.requestAnimationFrame = (callback) => {
  frames.set(nextFrame, callback);
  return nextFrame++;
};
globalThis.cancelAnimationFrame = (id) => frames.delete(id);
let paints = 0;
const context = new Proxy({}, {
  get: (_, name) => (name === 'clearRect' ? () => { paints++; } : () => {}),
  set: () => true,
});
window.HTMLCanvasElement.prototype.getContext = () => context;
for (const side of ['offsetWidth', 'offsetHeight']) Object.defineProperty(window.HTMLCanvasElement.prototype, side, { value: 400 });
globalThis.ResizeObserver = class { observe() {} disconnect() {} };
const observers = [];
globalThis.IntersectionObserver = class {
  constructor(callback) { this.callback = callback; }
  // Links watch for coming into view too; only the pads matter here.
  observe(target) { if (target.localName === 'canvas') observers.push(this); }
  unobserve() {}
  disconnect() {}
};

const React = await import('react');
const { render, cleanup, fireEvent, act } = await import('@testing-library/react');
const { NextIntlClientProvider } = createRequire(import.meta.url)('next-intl');
const { HeroSection } = await import('./HeroSection.tsx');
const { CtaSection } = await import('./CtaSection.tsx');
const { setAutoPlaying } = await import('./padAutoPlay.ts');

const messages = (locale) => JSON.parse(readFileSync(new URL(`../../i18n/messages/${locale}.json`, import.meta.url)));
const show = (Section, locale = 'ko') => render(
  React.createElement(NextIntlClientProvider, { locale, messages: messages(locale) }, React.createElement(Section)),
);
const onScreen = (visible) => act(() => observers.forEach((observer) => observer.callback([{ isIntersecting: visible }])));

/** Runs the frames asked for during the next `ms`, 16 ms apart, and returns how often the pads were repainted. */
function run(ms) {
  const before = paints;
  act(() => {
    for (const end = now + ms; now < end;) {
      now += 16;
      const due = [...frames.values()];
      frames = new Map();
      for (const callback of due) callback(now);
    }
  });
  return paints - before;
}

beforeEach(() => {
  now = 0;
  frames = new Map();
  observers.length = 0;
  reducedMotion = false;
  setAutoPlaying(null);
});

afterEach(() => cleanup());

const PLAY = 'https://play.google.com/store/apps/details?id=com.kimjisub.launchpad';
const APPLE = 'https://apps.apple.com/app/id6760479102';

for (const locale of ['ko', 'en']) {
  for (const [name, Section] of Object.entries({ HeroSection, CtaSection })) {
    test(`${locale} ${name} has the three start links for a computer, a tablet, an Android phone and an iPhone, each in screen order`, () => {
      const { stores } = messages(locale);
      const view = show(Section, locale);
      const links = (selector) => [...view.container.querySelectorAll(`${selector} a`)]
        .map((a) => [a.getAttribute('data-start-link'), a.textContent, a.getAttribute('href'), a.getAttribute('target')]);
      assert.deepEqual(links('.stores-web'), [
        ['web', stores.web, '/play', null],
        ['google_play', stores.googlePlay, PLAY, '_blank'],
        ['app_store', stores.appStore, APPLE, '_blank'],
      ]);
      assert.deepEqual(links('.stores-both'), [
        ['google_play', stores.googlePlay, PLAY, '_blank'],
        ['app_store', stores.appStore, APPLE, '_blank'],
        ['web', stores.webWithoutInstall, '/play', null],
      ]);
      assert.deepEqual(links('.stores-own-google_play'), [
        ['google_play', stores.getOnGooglePlay, PLAY, '_blank'],
        ['web', stores.web, '/play', null],
        ['app_store', stores.appStore, APPLE, '_blank'],
      ]);
      assert.deepEqual(links('.stores-own-app_store'), [
        ['app_store', stores.getOnAppStore, APPLE, '_blank'],
        ['web', stores.web, '/play', null],
        ['google_play', stores.googlePlay, PLAY, '_blank'],
      ]);
      assert.equal(view.container.querySelectorAll('a').length, 12);
    });
  }

  test(`${locale} hero shows the title, the introduction and the playing screen with a description`, () => {
    const { hero } = messages(locale);
    const view = show(HeroSection, locale);
    assert.equal(view.getByRole('heading', { level: 1 }).innerHTML, `${hero.headline1}<br>${hero.headline2}`);
    assert.ok(view.getByText(hero.description));
    const picture = view.getByAltText(hero.screenAlt);
    assert.deepEqual(['width', 'height', 'loading'].map((name) => picture.getAttribute(name)), ['2622', '1206', 'eager']);
    assert.equal(view.container.querySelector('canvas').getAttribute('aria-hidden'), 'true');
  });
}

test('the pads keep moving past five seconds while on screen and stop asking for frames off screen', () => {
  show(HeroSection);
  assert.equal(frames.size, 0, 'nothing moves before the pads are seen');
  onScreen(true);
  run(6_000);
  assert.ok(run(1_000) > 0);
  onScreen(false);
  assert.equal(frames.size, 0);
  assert.equal(run(1_000), 0);
  onScreen(true);
  assert.ok(run(1_000) > 0);
});

test('the pads stop while the tab is hidden', () => {
  show(HeroSection);
  onScreen(true);
  run(100);
  const hide = (hidden) => {
    Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
    act(() => { document.dispatchEvent(new window.Event('visibilitychange')); });
  };
  hide(true);
  assert.equal(frames.size, 0);
  hide(false);
  assert.equal(frames.size, 1);
});

test('the button stops the lights, restarts them, and says which it will do', () => {
  const { lights } = messages('ko');
  const view = show(HeroSection);
  onScreen(true);
  run(100);
  fireEvent.click(view.getByRole('button', { name: lights.pause }));
  assert.equal(frames.size, 0);
  fireEvent.click(view.getByRole('button', { name: lights.play }));
  assert.ok(run(1_000) > 0);
  assert.ok(view.getByRole('button', { name: lights.pause }));
});

test('stopping the lights on the first screen also stops them at the end of the page', () => {
  const { lights } = messages('ko');
  const hero = show(HeroSection);
  const end = show(CtaSection);
  onScreen(true);
  assert.equal(frames.size, 2);
  fireEvent.click(hero.getAllByRole('button', { name: lights.pause })[0]);
  assert.equal(frames.size, 0);
  assert.equal(end.getAllByRole('button', { name: lights.play }).length, 2);
});

test('with reduced motion one still picture shows; a press lights the pads once', () => {
  reducedMotion = true;
  const { lights } = messages('ko');
  const view = show(HeroSection);
  onScreen(true);
  assert.equal(frames.size, 0);
  assert.equal(run(2_000), 0);
  assert.ok(view.getByRole('button', { name: lights.play }), 'the lights can still be started');

  fireEvent.pointerDown(view.container.querySelector('canvas'), { button: 0, clientX: 175, clientY: 175 });
  assert.ok(run(500) > 0);
  run(1_000);
  assert.equal(frames.size, 0);
  assert.equal(run(2_000), 0);
});

test('leaving the page stops the lights', () => {
  const view = show(HeroSection);
  onScreen(true);
  assert.equal(frames.size, 1);
  view.unmount();
  assert.equal(frames.size, 0);
});
