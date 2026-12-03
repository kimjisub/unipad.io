import type { Locator } from '@playwright/test';
import { test, expect } from './browser';

test.use({ locale: 'ko-KR' });

/**
 * For every element in the region whose own text has at least two different
 * Hangul syllables, draws two of them in that element's computed font and
 * checks they come out as distinct glyphs. When the font has no Hangul, every
 * syllable becomes the same missing-glyph box, so the text is present in the
 * page but unreadable. Returns the text of the checked elements and of those
 * drawn as boxes.
 */
function hangulGlyphs(region: Locator) {
  return region.evaluate(root => {
    const draw = (font: string, text: string) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 64;
      const context = canvas.getContext('2d')!;
      context.font = font;
      context.fillText(text, 4, 52);
      return canvas.toDataURL();
    };
    const checked: string[] = [];
    const boxes: string[] = [];
    for (const element of [root, ...root.querySelectorAll('*')]) {
      const ownText = [...element.childNodes]
        .filter(node => node.nodeType === Node.TEXT_NODE)
        .map(node => node.textContent)
        .join('')
        .trim();
      const syllables = [...new Set(ownText.match(/[가-힣]/g) ?? [])].slice(0, 2);
      if (syllables.length < 2) continue;
      const font = getComputedStyle(element).font.replace(/\d+(\.\d+)?px/, '48px');
      const blank = draw(font, '');
      const [first, second] = syllables.map(syllable => draw(font, syllable));
      checked.push(ownText);
      if (first === blank || second === blank || first === second) boxes.push(ownText);
    }
    return { checked, boxes };
  });
}

test('the app guide link opens a readable Korean get-started page', async ({ page }) => {
  await page.goto('/docs/get-started');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ko');
  const intro = 'UniPad를 설치하고 첫 유니팩을 연주해 보세요.';
  await expect(page.getByRole('heading', { level: 1, name: '시작하기' })).toBeVisible();
  await expect(page.getByText(intro)).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'UniPad 받기' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: '첫 팩 연주하기' })).toBeVisible();

  const main = page.locator('main');
  expect(await main.innerText(), 'replacement characters in the page text').not.toContain('�');
  const { checked, boxes } = await hangulGlyphs(main);
  expect(checked, 'the title, intro and guide text are checked').toEqual(
    expect.arrayContaining(['시작하기', intro, 'UniPad 받기', '첫 팩 연주하기']),
  );
  expect(boxes, 'Korean text drawn as missing-glyph boxes').toEqual([]);
});

for (const locale of ['ko', 'en']) {
  for (const width of [390, 320]) {
    for (const textScale of [1, 2]) {
      test(`${locale} creator contact fits ${width}px with text at ${textScale * 100}%`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        await page.goto(`/${locale}/docs/terms/usage`);
        const title = locale === 'ko'
          ? '스토어에 실린 팩의 제작자이신가요?'
          : 'Is your pack listed in the UniPad Store?';
        const contact = page.getByRole('region', { name: title });
        await expect(contact).toBeVisible();
        await expect(contact).toHaveCSS('background-color', 'rgb(30, 39, 54)');
        await expect(contact).toHaveCSS('border-top-width', '1px');
        await expect(contact.getByRole('heading', { name: title })).toHaveCSS('font-weight', '700');
        await expect(contact.getByRole('heading', { name: title })).toBeVisible();
        const link = contact.getByRole('link', { name: 'support@unipad.io' });
        await expect(link).toHaveAttribute('href', 'mailto:support@unipad.io');
        await expect(link).toHaveCSS('color', 'rgb(255, 143, 0)');
        await expect(contact.getByRole('link')).toHaveCount(1);
        await link.focus();
        await expect(link).toBeFocused();
        await expect(link).toHaveCSS('outline-color', 'rgb(255, 143, 0)');
        if (textScale === 2) {
          // Text-only enlargement: freeze computed sizes before changing any ancestor.
          // This preserves viewport width and differs from whole-page browser zoom.
          await page.locator('main').evaluate(main => {
            const sizes = [main, ...main.querySelectorAll<HTMLElement>('*')].map(node => {
              const style = getComputedStyle(node);
              return { node, font: parseFloat(style.fontSize), line: parseFloat(style.lineHeight) };
            });
            for (const { node, font, line } of sizes) {
              node.style.fontSize = `${font * 2}px`;
              if (Number.isFinite(line)) node.style.lineHeight = `${line * 2}px`;
            }
          });
        }
        const overflow = await contact.evaluate(root => {
          const bounds = root.getBoundingClientRect();
          const clipped: string[] = [];
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (!node.textContent?.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const rect of range.getClientRects()) {
              if (rect.left < bounds.left || rect.right > bounds.right) clipped.push(node.textContent);
            }
          }
          return { clipped, pageWidth: document.documentElement.scrollWidth, viewport: innerWidth };
        });
        expect(overflow.clipped, 'contact text stays inside its box').toEqual([]);
        expect(overflow.pageWidth, 'no horizontal page scrolling').toBeLessThanOrEqual(overflow.viewport);
        await expect(link).toBeVisible();
      });
    }
  }
}
