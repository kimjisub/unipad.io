import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { checkFolderName, folderNameInput, folderNameKey, graphemes, restoredFolderName } from './folderName';

// Expected values shared by the Android, iOS and web apps; copied unchanged.
const cases = JSON.parse(readFileSync(resolve('src/lib/unipack/__fixtures__/folder-cases.json'), 'utf8')) as {
  names: { name: string; input: string; valid: boolean; stored?: string; graphemes?: number; reason?: string }[];
  sameName: { a: string; b: string; same: boolean }[];
  undoName: { original: string; taken: string[]; restored: string }[];
};

for (const { name, input, valid, stored, graphemes: length, reason } of cases.names) {
  test(`folder name: ${name}`, () => {
    const result = checkFolderName(input);
    assert.equal(result.valid, valid);
    if (result.valid) {
      assert.equal(result.name, stored);
      assert.equal(graphemes(result.name).length, length);
    } else assert.equal(result.reason, reason);
  });
}

for (const { a, b, same } of cases.sameName) {
  test(`names ${JSON.stringify(a)} and ${JSON.stringify(b)} are ${same ? 'the same' : 'different'}`, () => {
    assert.equal(folderNameKey(a) === folderNameKey(b), same);
  });
}

for (const [index, { original, taken, restored }] of cases.undoName.entries()) {
  test(`restored folder name ${index + 1}`, () => {
    assert.equal(restoredFolderName(original, taken), restored);
    assert.ok(checkFolderName(restored).valid);
  });
}

test('visible characters follow Unicode 15.1, not the running engine', () => {
  // Flags, a joined emoji with a skin tone, conjoining jamo, a Devanagari conjunct (joined since 15.1).
  for (const [text, count] of [
    ['🇰🇷🇯🇵', 2], ['👩🏽‍🚀', 1], ['\u1112\u1161\u11ab글', 2], ['\u0915\u094d\u0937\u093f', 1], ['e\u0301a', 2], ['\r\n', 1],
  ] as const) {
    assert.equal(graphemes(text).length, count, JSON.stringify(text));
    assert.equal(graphemes(text).join(''), text);
  }
});

test('text put into the name field gets one space for each run of control characters', () => {
  for (const [typed, shown] of [
    ['a\tb', 'a b'], ['a\r\n\u0000b', 'a b'], ['a\u0085\u2028\u2029b', 'a b'], ['\t연습', ' 연습'], ['Live  set', 'Live  set'], ['👩🏽‍🚀', '👩🏽‍🚀'],
  ]) assert.equal(folderNameInput(typed), shown, JSON.stringify(typed));
});

test('a line break or separator inside a name is refused', () => {
  for (const separator of ['\r', '\u0085', '\u2028', '\u2029']) {
    const result = checkFolderName(`a${separator}b`);
    assert.equal(result.valid ? 'valid' : result.reason, 'control', JSON.stringify(separator));
  }
});
