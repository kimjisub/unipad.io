import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { JSDOM } from 'jsdom';

// Every home section and the footer render in both languages without asking for a message that is not there.
// A missing message does not fail the build: next-intl prints MISSING_MESSAGE and shows the key ("cta.title") as text.

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unipad-ci.invalid' });
for (const name of ['window', 'document', 'HTMLElement', 'Element', 'SVGElement']) {
  globalThis[name] = dom.window[name];
}
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
window.HTMLCanvasElement.prototype.getContext = () => null;
globalThis.IntersectionObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const React = await import('react');
const { render, cleanup } = await import('@testing-library/react');
const { NextIntlClientProvider } = createRequire(import.meta.url)('next-intl');
const sections = {
  HeroSection: (await import('./HeroSection.tsx')).HeroSection,
  ChooseSection: (await import('./ScreenSections.tsx')).ChooseSection,
  PracticeSection: (await import('./ScreenSections.tsx')).PracticeSection,
  MakeSection: (await import('./MakeSection.tsx')).MakeSection,
  FaqSection: (await import('./FaqSection.tsx')).FaqSection,
  CtaSection: (await import('./CtaSection.tsx')).CtaSection,
  Footer: (await import('../Footer.tsx')).default,
};

const messages = (locale) => JSON.parse(readFileSync(new URL(`../../i18n/messages/${locale}.json`, import.meta.url)));

afterEach(() => cleanup());

for (const locale of ['ko', 'en']) {
  for (const [name, Section] of Object.entries(sections)) {
    test(`${locale} ${name} finds every message it shows`, () => {
      const missing = [];
      const view = render(
        React.createElement(
          NextIntlClientProvider,
          {
            locale,
            messages: messages(locale),
            onError: (error) => missing.push(error.message),
            getMessageFallback: ({ namespace, key }) => `[missing ${[namespace, key].filter(Boolean).join('.')}]`,
          },
          React.createElement(Section),
        ),
      );
      assert.deepEqual(missing, []);
      assert.doesNotMatch(view.container.textContent, /\[missing /);
    });
  }
}

/** Every message under `section`, as dotted keys. */
const keys = (section, prefix) => Object.entries(section).flatMap(([key, value]) =>
  typeof value === 'string' ? [`${prefix}.${key}`] : keys(value, `${prefix}.${key}`));

test('the home messages have the same keys in both languages and call no pad by a product name', () => {
  const names = ['hero', 'stores', 'lights', 'choose', 'practice', 'make', 'faq', 'cta'];
  const home = (locale) => names.map((name) => [name, messages(locale)[name]]);
  const all = (locale) => home(locale).flatMap(([name, section]) => keys(section, name)).sort();
  assert.deepEqual(all('ko'), all('en'));
  for (const locale of ['ko', 'en']) {
    for (const [name, section] of home(locale)) {
      // The answer about physical controllers names the models UniPad has settings for.
      const text = JSON.stringify(section, (key, value) => (name === 'faq' && key === 'a' ? '' : value));
      assert.doesNotMatch(text, /launchpad|런치패드/i, `${locale} ${name}`);
    }
  }
});
