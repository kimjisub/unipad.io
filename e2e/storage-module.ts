import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import ts from 'typescript';

const FOLDER = 'src/lib/unipack';
/** Storage and its own runtime imports, served beside it under the specifiers they use. */
const MODULES = ['bufferLifetime', 'packFolders', 'folderName', 'folderNameUnicode', 'uuid'];

const moduleText = async (path: string) => ts.transpileModule(await readFile(path, 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;

/** Makes `import('/storage-module.mjs')` in the page the production storage module, on the browser's real IndexedDB. */
export async function serveStorageModule(page: Page) {
  const storage = await moduleText(`${FOLDER}/storage.ts`);
  await page.route('**/storage-module.mjs', route => route.fulfill({ contentType: 'text/javascript', body: storage }));
  for (const name of MODULES) {
    const body = await moduleText(`${FOLDER}/${name}.ts`);
    await page.route(url => url.pathname === `/${name}`, route => route.fulfill({ contentType: 'text/javascript', body }));
  }
}

/** Opens a bare page that can import the storage module. */
export async function openStorageModule(page: Page) {
  await serveStorageModule(page);
  await page.route('**/storage-test', route => route.fulfill({ contentType: 'text/html', body: '<p>Archive storage test</p>' }));
  await page.goto('/storage-test');
}
