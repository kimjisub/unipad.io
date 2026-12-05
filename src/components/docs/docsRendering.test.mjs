import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { compileMDX } from 'next-mdx-remote/rsc';
import { renderToStaticMarkup } from 'react-dom/server';
import remarkGfm from 'remark-gfm';

const require = createRequire(import.meta.url);
const { mdxComponents } = require('./mdx-components.tsx');

const CONTENT_DIR = fileURLToPath(new URL('../../../content/docs', import.meta.url));

function mdxFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return mdxFiles(path);
    return entry.name.endsWith('.mdx') ? [path] : [];
  });
}

/** Renders a page the way `MdxContent` does and returns the text a reader sees outside code. */
async function visibleProse(source) {
  const { content } = await compileMDX({
    source,
    options: { mdxOptions: { remarkPlugins: [remarkGfm] } },
    components: mdxComponents,
  });
  return renderToStaticMarkup(content)
    .replace(/<(pre|code)\b[^>]*>[\s\S]*?<\/\1>/g, ' ')
    .replace(/<[^>]+>/g, ' ');
}

// Bold that ends in a symbol and is followed directly by a letter (`**×**를`) is not closed by
// Markdown, so the asterisks reach the page. Write `<strong>×</strong>` in that position instead.
for (const file of mdxFiles(CONTENT_DIR)) {
  test(`${relative(CONTENT_DIR, file)} shows no bold markers as text`, async () => {
    const prose = await visibleProse(readFileSync(file, 'utf8'));
    const leftovers = [...prose.matchAll(/.{0,30}\*\*.{0,30}/g)].map(match => match[0].trim());
    assert.deepEqual(leftovers, []);
  });
}

for (const locale of ['ko', 'en']) {
  test(`${locale} usage notice gives pack creators one matching email link`, async () => {
    const source = readFileSync(join(CONTENT_DIR, locale, 'terms/usage.mdx'), 'utf8');
    const { content } = await compileMDX({ source, components: mdxComponents });
    const html = renderToStaticMarkup(content);
    const { JSDOM } = await import('jsdom');
    const document = new JSDOM(html).window.document;
    const contact = document.querySelector('section[aria-labelledby="creator-contact-heading"]');
    assert.ok(contact, 'the usage examples are followed by creator contact information');
    assert.equal(contact.previousElementSibling.tagName, 'UL');
    const links = [...contact.querySelectorAll('a')];
    assert.equal(links.length, 1);
    assert.equal(links[0].textContent, 'support@unipad.io');
    assert.equal(links[0].getAttribute('href'), 'mailto:support@unipad.io');
    assert.equal(contact.querySelector('h2').textContent, locale === 'ko'
      ? '스토어에 실린 팩의 제작자이신가요?'
      : 'Is your pack listed in the UniPad Store?');
    assert.equal(contact.querySelector('p').textContent, locale === 'ko'
      ? '제작자 표기 수정이나 팩 내리기는 support@unipad.io로 요청해 주세요. 팩 이름과 요청 내용을 적어 주세요.'
      : 'To request a creator credit correction or pack removal, email support@unipad.io. Include the pack name and details of your request.');
  });
}
