import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// Browsers without dynamic viewport units (Chrome before 108, Safari before 15.4) drop a dvh value
// whole. The player once set its height only with `h-dvh`, so on Chrome 101 it had no height and all
// 64 pads were drawn at 0x0. Every dvh value needs a fallback the same rule can fall back to.
const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const source = join(projectRoot, 'src');
const supported = 'supports-[height:100dvh]:';

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
  entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
const where = (file, line) => `${relative(projectRoot, file)}:${line + 1}`;

test('every dvh utility class is gated on dvh support and has a fallback of the same property', () => {
  const problems = [];
  for (const file of files(source).filter((name) => /\.tsx?$/.test(name))) {
    readFileSync(file, 'utf8').split('\n').forEach((text, line) => {
      const tokens = text.split(/[\s"'`{}]+/);
      // Utility classes only (`h-dvh`, `max-h-[calc(100dvh-2rem)]`), not words in comments or strings.
      for (const token of tokens.filter((t) => /[a-z]-(?:dvh|\[[^\]]*dvh)/.test(t))) {
        if (!token.startsWith(supported)) {
          problems.push(`${where(file, line)} ${token} applies dvh without ${supported}`);
          continue;
        }
        const property = token.slice(supported.length).match(/^((?:max-|min-)?h)-/)?.[1];
        const fallback = tokens.some((t) => property && t.startsWith(`${property}-`) && !t.includes('dvh'));
        if (!fallback) problems.push(`${where(file, line)} ${token} has no ${property ?? 'height'} fallback in the same class list`);
      }
    });
  }
  assert.deepEqual(problems, []);
});

test('every dvh declaration in a style sheet sits inside @supports (height: 100dvh)', () => {
  const problems = [];
  for (const file of files(source).filter((name) => name.endsWith('.css'))) {
    const blocks = [];
    readFileSync(file, 'utf8').split('\n').forEach((text, line) => {
      const code = text.replace(/\/\*.*?\*\//g, '');
      if (code.includes('dvh') && !code.includes('@supports') && !blocks.some((b) => /@supports\s*\(\s*height:\s*100dvh\s*\)/.test(b))) {
        problems.push(`${where(file, line)} ${code.trim()}`);
      }
      for (const char of code) {
        if (char === '{') blocks.push(code.slice(0, code.indexOf('{')).trim());
        if (char === '}') blocks.pop();
      }
    });
  }
  assert.deepEqual(problems, []);
});
