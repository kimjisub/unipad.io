import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** Keep the first native lookup inside the same five-second language assertion budget. */
export async function expectDocumentLanguage(page: Page, language: string) {
  await expect.poll(() => page.locator('html').getAttribute('lang', { timeout: 5000 }), { timeout: 5000 }).toBe(language);
}
