import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { afterEach, test } from 'node:test';
import { JSDOM } from 'jsdom';

// Every home section and the footer render in both languages without asking for a message that is not there.
// A missing message does not fail the build: next-intl prints MISSING_MESSAGE and shows the key ("cta.free") as text.

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://unipad-ci.invalid' });
for (const name of ['window', 'document', 'HTMLElement', 'Element', 'SVGElement']) {
  globalThis[name] = dom.window[name];
}
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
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
  StatsSection: (await import('./StatsSection.tsx')).StatsSection,
  FeaturesSection: (await import('./FeaturesSection.tsx')).FeaturesSection,
  HowItWorksSection: (await import('./HowItWorksSection.tsx')).HowItWorksSection,
  CommunitySection: (await import('./CommunitySection.tsx')).CommunitySection,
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
