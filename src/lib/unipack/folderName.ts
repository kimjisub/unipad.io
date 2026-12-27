import { BREAK_RANGES, FOLD_FULL, FOLD_RUNS } from './folderNameUnicode';

export const FOLDER_NAME_MAX = 40;

export type FolderNameProblem = 'empty' | 'control' | 'too_long' | 'reserved';
export type FolderNameCheck =
  | { valid: true; name: string }
  | { valid: false; reason: FolderNameProblem; graphemes: number };

/** The two built-in lists, in every language the apps show them in. */
const RESERVED = ['전체', '미분류', 'All packs', 'Unfiled'];

type BreakClass = keyof typeof BREAK_RANGES;

const numbers = (text: string) => text.split(',').map(part => parseInt(part, 36));

const breakRanges = new Map<BreakClass, [number, number][]>();
function inClass(code: number, name: BreakClass): boolean {
  let ranges = breakRanges.get(name);
  if (!ranges) {
    let end = 0;
    ranges = BREAK_RANGES[name].split(' ').map((pair): [number, number] => {
      const [gap, length] = numbers(pair);
      const from = end + gap;
      end = from + length;
      return [from, end];
    });
    breakRanges.set(name, ranges);
  }
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    if (code < ranges[middle][0]) high = middle - 1;
    else if (code > ranges[middle][1]) low = middle + 1;
    else return true;
  }
  return false;
}

const TABLE_CLASSES = ['CR', 'LF', 'Control', 'Extend', 'ZWJ', 'Regional_Indicator', 'Prepend', 'SpacingMark', 'L', 'V', 'T'] as const;
type SegmentClass = typeof TABLE_CLASSES[number] | 'LV' | 'LVT' | 'Other';

function segmentClass(code: number): SegmentClass {
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 === 0 ? 'LV' : 'LVT';
  return TABLE_CLASSES.find(name => inClass(code, name)) ?? 'Other';
}

const breaksAlways = (name: SegmentClass) => name === 'CR' || name === 'LF' || name === 'Control';

/**
 * The characters a reader sees (extended grapheme clusters, UAX #29 for Unicode 15.1). The browser's
 * own segmenter follows whichever Unicode version it ships, so the same name could be 40 long in one
 * browser and 41 in another.
 */
export function graphemes(text: string): string[] {
  const clusters: string[] = [];
  let previous: SegmentClass | null = null;
  let flagHalves = 0;
  let pictograph: 'none' | 'open' | 'joined' = 'none';
  let conjunct: 'none' | 'open' | 'linked' = 'none';
  for (const character of Array.from(text)) {
    const code = character.codePointAt(0)!;
    const current = segmentClass(code);
    const pictographic = inClass(code, 'Pictographic');
    const consonant = inClass(code, 'ConjunctConsonant');
    let joins = false;
    if (previous === null) joins = false;
    else if (previous === 'CR' && current === 'LF') joins = true;
    else if (breaksAlways(previous) || breaksAlways(current)) joins = false;
    else if (previous === 'L' && ['L', 'V', 'LV', 'LVT'].includes(current)) joins = true;
    else if ((previous === 'LV' || previous === 'V') && (current === 'V' || current === 'T')) joins = true;
    else if ((previous === 'LVT' || previous === 'T') && current === 'T') joins = true;
    else if (current === 'Extend' || current === 'ZWJ' || current === 'SpacingMark' || previous === 'Prepend') joins = true;
    else if (conjunct === 'linked' && consonant) joins = true;
    else if (pictograph === 'joined' && pictographic) joins = true;
    else if (previous === 'Regional_Indicator' && current === 'Regional_Indicator') joins = flagHalves % 2 === 1;

    if (joins) clusters[clusters.length - 1] += character;
    else clusters.push(character);

    flagHalves = current === 'Regional_Indicator' ? flagHalves + 1 : 0;
    if (pictographic) pictograph = 'open';
    else if (pictograph === 'open' && current === 'ZWJ') pictograph = 'joined';
    else if (pictograph !== 'open' || current !== 'Extend') pictograph = 'none';
    if (consonant) conjunct = 'open';
    else if (conjunct !== 'none' && inClass(code, 'ConjunctLinker')) conjunct = 'linked';
    else if (!inClass(code, 'ConjunctExtend')) conjunct = 'none';
    previous = current;
  }
  return clusters;
}

let folding: Map<number, string> | undefined;
/** Full case folding (Unicode 15.1) without any language's own rules. */
function caseFold(text: string): string {
  if (!folding) {
    folding = new Map();
    for (const run of FOLD_RUNS.split(' ')) {
      const [first, last, step, delta] = numbers(run);
      for (let code = first; code <= last; code += step) folding.set(code, String.fromCodePoint(code + delta));
    }
    for (const entry of FOLD_FULL.split(' ')) {
      const [code, ...mapped] = numbers(entry);
      folding.set(code, String.fromCodePoint(...mapped));
    }
  }
  const table = folding;
  return Array.from(text, character => table.get(character.codePointAt(0)!) ?? character).join('');
}

const normalized = (input: string) => input.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '').normalize('NFC');

/** What two names are compared by: equal keys are the same name in one list. */
export const folderNameKey = (name: string) => caseFold(normalized(name)).normalize('NFC');

const reservedKeys = new Set(RESERVED.map(folderNameKey));

const CONTROL = /[\p{Cc}\u2028\u2029]+/gu;

/** What the name field shows for typed or pasted text: a space in place of characters no name can have. */
export const folderNameInput = (text: string) => text.replace(CONTROL, ' ');

export function checkFolderName(input: string): FolderNameCheck {
  const name = normalized(input);
  const length = graphemes(name).length;
  const refuse = (reason: FolderNameProblem): FolderNameCheck => ({ valid: false, reason, graphemes: length });
  if (length === 0) return refuse('empty');
  if (/[\p{Cc}\u2028\u2029]/u.test(name)) return refuse('control');
  if (length > FOLDER_NAME_MAX) return refuse('too_long');
  if (reservedKeys.has(folderNameKey(name))) return refuse('reserved');
  return { valid: true, name };
}

/** `original`, or with (2), (3)… when that name is taken, cut at its end to stay within the limit. */
export function restoredFolderName(original: string, taken: readonly string[]): string {
  const keys = new Set(taken.map(folderNameKey));
  if (!keys.has(folderNameKey(original))) return original;
  const characters = graphemes(original);
  for (let number = 2; ; number++) {
    const suffix = ` (${number})`;
    const name = characters.slice(0, FOLDER_NAME_MAX - suffix.length).join('') + suffix;
    if (!keys.has(folderNameKey(name))) return name;
  }
}
