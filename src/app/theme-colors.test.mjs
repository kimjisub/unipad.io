// Browsers before color-mix() (Chrome 110, Safari 16.1, Firefox 112 and older) drop a whole
// declaration that uses it, so the site's colours must not depend on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import tailwindConfig from '../../tailwind.config.ts';

const root = new URL('../../', import.meta.url).pathname;
const globalsPath = join(root, 'src/app/globals.css');
const globals = readFileSync(globalsPath, 'utf8');

/** The custom properties `:root` defines in globals.css. */
const rootVariables = () => {
  const block = /:root\s*\{([^}]*)\}/.exec(globals)?.[1] ?? '';
  return Object.fromEntries([...block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(([, name, value]) => [name, value.trim()]));
};

const compiled = async () => {
  const config = tailwindConfig.default ?? tailwindConfig;
  const content = config.content.map((glob) => join(root, glob));
  const result = await postcss([tailwindcss({ ...config, content })]).process(globals, { from: globalsPath });
  return result.css;
};

/** Decorations that may vanish where color-mix() is missing; no colour the page needs. */
const DECORATIVE_COLOR_MIX = [/box-shadow: 0 0 10px color-mix\(in srgb, var\(--hero-light, transparent\) 45%, transparent\)/];

test('the compiled site styles carry no colour that needs color-mix()', async () => {
  const css = await compiled();
  const lines = css.split('\n').filter((line) => line.includes('color-mix(in ') && !DECORATIVE_COLOR_MIX.some((allowed) => allowed.test(line)));
  assert.deepEqual(lines, []);
  // The theme colours the home page's primary button and its badge use are still generated.
  assert.match(css, /\.bg-accent\s*\{\s*--tw-bg-opacity: 1;\s*background-color: rgb\(var\(--accent-rgb\) \/ var\(--tw-bg-opacity, 1\)\);/);
  assert.match(css, /\.bg-card\\\/60\s*\{\s*background-color: rgb\(var\(--card-rgb\) \/ 0\.6\);/);
});

test('every theme colour channel variable matches the hex colour it stands for', async () => {
  const variables = rootVariables();
  const used = new Set([...(await compiled()).matchAll(/var\((--[\w-]+-rgb)\)/g)].map(([, name]) => name));
  // The options panel sets its own content colour inline (OptionPanel.tsx).
  used.delete('--panel-ink-rgb');
  assert.ok(used.size >= 10, `only ${[...used].join(', ')}`);
  for (const name of used) {
    const hex = variables[name.slice(0, -'-rgb'.length)];
    assert.ok(hex, `${name} stands for no colour in :root`);
    const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(' ');
    assert.equal(variables[name], channels, `${name} for ${hex}`);
  }
});

test('no style written in the source uses color-mix() for a colour the page needs', () => {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(tsx?|css)$/.test(name) && !/\.test\./.test(name)) files.push(path);
    }
  };
  walk(join(root, 'src'));
  const found = files.flatMap((path) =>
    readFileSync(path, 'utf8').split('\n')
      .filter((line) => line.includes('color-mix(in ') && !DECORATIVE_COLOR_MIX.some((allowed) => allowed.test(line)))
      .map((line) => `${relative(root, path)}: ${line.trim()}`));
  assert.deepEqual(found, []);
});
