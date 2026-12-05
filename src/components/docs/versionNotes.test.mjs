import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { JSDOM } from 'jsdom';
import { compileMDX } from 'next-mdx-remote/rsc';
import { renderToStaticMarkup } from 'react-dom/server';
import remarkGfm from 'remark-gfm';

const require = createRequire(import.meta.url);
const { mdxComponents } = require('./mdx-components.tsx');
const pages = { guide: 5, theme: 8, 'unipack/sounds': 5, 'unipack/info': 5, 'unipack/key-led': 2,
  'unipack/auto-play': 2, 'unipack/key-sound': 2, 'unipack/playback': 1 };

for (const locale of ['ko', 'en']) {
  for (const [page, count] of Object.entries(pages)) {
    test(`${locale}/${page} server-renders every version note with valid inline markup`, async () => {
      const source = readFileSync(new URL(`../../../content/docs/${locale}/${page}.mdx`, import.meta.url), 'utf8');
      const { content } = await compileMDX({ source, components: mdxComponents,
        options: { mdxOptions: { remarkPlugins: [remarkGfm] } } });
      const html = renderToStaticMarkup(content);
      const document = new JSDOM(html).window.document;
      const sourceNotes = [...source.matchAll(/<VersionNote label="([^"]+)">([\s\S]*?)<\/VersionNote>/g)];
      assert.equal(sourceNotes.length, count);
      const buttons = [...document.querySelectorAll('button[popovertarget]')];
      assert.equal(buttons.length, count);
      assert.equal(new Set(buttons.map(button => button.getAttribute('aria-label'))).size, count);
      for (const button of buttons) {
        assert.ok(button.getAttribute('aria-label').includes(locale === 'ko' ? '안내' : 'note'));
        const note = document.getElementById(button.getAttribute('popovertarget'));
        assert.equal(note?.tagName, 'SPAN');
        assert.equal(note.getAttribute('popover'), 'auto');
        assert.equal(note.getAttribute('role'), 'note');
        const original = sourceNotes.find(([, label]) => label === button.getAttribute('aria-label'));
        assert.ok(original, 'every button must correspond to copy in MDX');
        const expected = await compileMDX({ source: original[2] });
        const expectedText = new JSDOM(renderToStaticMarkup(expected.content)).window.document.body.textContent;
        const normalize = text => text.trim().replace(/\s+/g, ' ');
        assert.equal(normalize(note.textContent), normalize(expectedText), 'all note copy must be in server HTML');
        assert.equal(note.querySelector('div, p, ul, pre'), null, 'no block markup inside an inline note');
        assert.equal(button.parentElement, note.parentElement, 'HTML parser must not split the paragraph');
      }
      if (page === 'theme') assert.ok(html.includes('4.3.0') && html.includes('4.4.1'));
      if (page === 'guide') assert.ok(html.includes('4.2.2') && html.includes('4.4.0'));
      if (page === 'unipack/sounds') assert.ok(html.includes('4.4.0'));
    });
  }
}
