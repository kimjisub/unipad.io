import { packCover } from './packCover';
import { PackIssues } from './packIssues';
import { rememberChainOrigin } from './autoPlayChainOrigin';
import { soundByNum } from './soundQueue';
import JSZip from 'jszip';
import {
  AutoPlay,
  AutoPlayElement,
  LedAnimation,
  LedEvent,
  NO_WORMHOLE,
  Sound,
  UniPackData,
  UniPackInfo,
} from './types';
import { LAUNCHPAD_ARGB } from './colors';
import { LOGO_FUNCTION_KEY, ROUND_BUTTON_COUNT } from './MidiConnection';
import { repairArchiveNameFlags } from './archiveNames';
import { PriorityQueue } from './PriorityQueue';

const ROUND_TOKENS = new Set(['*', 'mc']);
const LOGO_TOKEN = 'l';
const AUTO_TOKENS = new Set(['auto', 'a']);

// JSZip 3.10 exposes this streaming API, but its bundled JSZipObject types omit it.
interface StreamingZipObject extends JSZip.JSZipObject {
  internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>;
}

/**
 * `mc 1`..`mc 32` as a round LED index, or null. Any other 32-bit integer is dropped without a warning, as
 * Android's drivers dropped it before; index 32 would otherwise light the logo. A non-number or a value
 * beyond 32 bits is NaN and reported.
 */
function roundLedIndex(token: string | undefined): number | null {
  const index = strictInt(token) - 1;
  if (Number.isNaN(index)) return index;
  return index >= 0 && index < ROUND_BUTTON_COUNT ? index : null;
}

/**
 * The colour tokens of a logo line, read as iOS reads them: `o l color`, `o l auto velocity`, and the forms
 * with a placeholder where other lines have y, `o l _ color` and `o l _ color|auto velocity`.
 */
function logoColorTokens(split: string[]): string[] {
  switch (split.length) {
    case 3: return [split[2]];
    case 4: return AUTO_TOKENS.has(split[2]) ? [split[2], split[3]] : [split[3]];
    case 5: return [split[3], split[4]];
    default: return [];
  }
}

/** Library fields share the player's parsing and archive validation without retaining sound bytes. */
export type UniPackMetadata = Pick<UniPackData,
  'info' | 'keyLedExist' | 'autoPlayExist' | 'soundCount' | 'ledCount'> & { cover: string };

export async function readUniPackMetadata(zipData: ArrayBuffer): Promise<UniPackMetadata> {
  const pack = await parseArchive(zipData, false);
  const { info, keyLedExist, autoPlayExist, soundCount, ledCount } = pack;
  return { info, keyLedExist, autoPlayExist, soundCount, ledCount, cover: packCover(pack) };
}

export function parseUniPack(zipData: ArrayBuffer, onPhase?: (phase: string) => void): Promise<UniPackData> {
  return parseArchive(zipData, true, onPhase);
}

async function parseArchive(
  zipData: ArrayBuffer,
  extractSounds: boolean,
  onPhase?: (phase: string) => void,
): Promise<UniPackData> {
  onPhase?.('Reading archive...');
  const zip = await openArchive(zipData);
  const errors = new PackIssues();

  const rootPrefix = findRootPrefix(zip);

  onPhase?.('Loading info...');
  const info = await parseInfo(zip, rootPrefix, errors);
  if (!info) throw new Error(`Invalid UniPack: ${getFile(zip, rootPrefix, 'info') ? errors.messages.join('; ') : 'missing info file'}`);

  onPhase?.('Loading sounds...');
  const { soundTable, soundFiles } = await parseKeySound(
    zip,
    rootPrefix,
    info,
    errors,
    extractSounds,
  );
  onPhase?.('Loading LEDs...');
  const ledAnimationTable = await parseKeyLed(zip, rootPrefix, info, errors);
  onPhase?.('Loading autoplay...');
  const autoPlay = await parseAutoPlay(
    zip,
    rootPrefix,
    info,
    soundTable,
    errors,
  );

  let soundCount = 0;
  for (let c = 0; c < info.chain; c++) {
    for (let x = 0; x < info.buttonX; x++) {
      for (let y = 0; y < info.buttonY; y++) {
        soundCount += soundTable[c][x][y]?.length ?? 0;
      }
    }
  }

  let ledCount = 0;
  if (ledAnimationTable) {
    for (let c = 0; c < info.chain; c++) {
      for (let x = 0; x < info.buttonX; x++) {
        for (let y = 0; y < info.buttonY; y++) {
          ledCount += ledAnimationTable[c][x][y]?.length ?? 0;
        }
      }
    }
  }

  return {
    info,
    soundTable,
    ledAnimationTable,
    autoPlay,
    soundFiles,
    keyLedExist: ledAnimationTable !== null,
    autoPlayExist: autoPlay !== null,
    soundCount,
    ledCount,
    errors: errors.messages,
    issues: errors.issues,
  };
}

async function openArchive(zipData: ArrayBuffer): Promise<JSZip> {
  // A Unicode path naming the entry comes first. Other valid UTF-8 names keep their marks; invalid ones,
  // including incorrectly marked names from older Korean Windows archivers, reach the CP949 fallback.
  // JSZip supplies a Uint8Array.
  const zip = await JSZip.loadAsync(repairArchiveNameFlags(zipData), {
    decodeFileName: (bytes) => decodeUtf8OrCp949(bytes as Uint8Array),
  });
  // Keep original keys and bytes when different archive names share a normalized path.
  for (const file of Object.values(zip.files)) {
    if (file.name.replace(/\\/g, '/').endsWith('/')) file.dir = true;
  }
  return zip;
}

/** Reconstruct only the old original for snapshot identity checks. Never used for playback. */
export async function readLegacyAutoPlaySnapshot(zipData: ArrayBuffer, pack: Pick<UniPackData, 'info' | 'soundTable'>): Promise<AutoPlay | null> {
  const zip = await openArchive(zipData);
  return parseAutoPlay(zip, findRootPrefix(zip), pack.info, pack.soundTable, new PackIssues(), 0);
}

/** Older Windows ZIP writers used backslashes for directory separators. */
function archiveEntries(zip: JSZip): [string, JSZip.JSZipObject][] {
  return Object.entries(zip.files).map(([path, file]) => [path.replace(/\\/g, '/'), file]);
}

function findRootPrefix(zip: JSZip): string {
  const infos = archiveEntries(zip).filter(([path, file]) => !file.dir
    && path.split('/').at(-1)?.toLowerCase() === 'info'
    && !path.split('/').some(part => part.startsWith('.') || part === '__MACOSX'));
  let prefix = '';
  for (;;) {
    // Prefer the pack at the current root to any backup nested inside it.
    if (getFile(zip, prefix, 'info')) return prefix;
    const children = new Set(infos.filter(([path]) => path.startsWith(prefix))
      .map(([path]) => path.slice(prefix.length).split('/')[0]));
    if (children.size > 1) throw new Error('Invalid UniPack: archive contains multiple packs');
    if (!children.size) return prefix;
    prefix += `${children.values().next().value}/`;
  }
}

function getFile(zip: JSZip, prefix: string, name: string): JSZip.JSZipObject | null {
  const paths = [
    prefix + name,
    prefix + name.toLowerCase(),
    prefix + name.charAt(0).toUpperCase() + name.slice(1),
  ];
  for (const p of paths) {
    if (zip.files[p] && !zip.files[p].dir) return zip.files[p];
  }
  // case-insensitive fallback
  const target = (prefix + name).toLowerCase();
  for (const [path, file] of archiveEntries(zip)) {
    if (path.toLowerCase() === target && !file.dir) return file;
  }
  return null;
}

function getDir(zip: JSZip, prefix: string, name: string): string | null {
  const paths = [
    prefix + name + '/',
    prefix + name.toLowerCase() + '/',
    prefix + name.toUpperCase() + '/',
  ];
  for (const p of paths) {
    if (zip.files[p] && zip.files[p].dir) return p;
  }
  // case-insensitive fallback
  const target = (prefix + name + '/').toLowerCase();
  for (const [path] of archiveEntries(zip)) {
    if (path.toLowerCase().startsWith(target)) {
      const dirEnd = path.indexOf('/', prefix.length);
      if (dirEnd !== -1) return path.substring(0, dirEnd + 1);
    }
  }
  return null;
}

async function parseInfo(
  zip: JSZip,
  prefix: string,
  errors: PackIssues,
): Promise<UniPackInfo | null> {
  const file = getFile(zip, prefix, 'info');
  if (!file) {
    errors.add("info doesn't exist", { section: 'info', kind: 'missingInfo', file: 'info', line: null, content: 'info' });
    return null;
  }

  const text = await readText(file);
  const info: UniPackInfo = {
    title: '',
    producerName: '',
    buttonX: 0,
    buttonY: 0,
    chain: 0,
    squareButton: true,
    website: null,
  };
  const keys = new Set<string>();

  for (const line of splitLines(text)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.substring(0, eqIdx).trim();
    keys.add(key);
    const value = trimmed.substring(eqIdx + 1).trim();
    switch (key) {
      case 'title': info.title = value; break;
      case 'producerName': info.producerName = value; break;
      case 'buttonX': info.buttonX = strictInt(value); break;
      case 'buttonY': info.buttonY = strictInt(value); break;
      case 'chain': info.chain = strictInt(value); break;
      case 'squareButton': info.squareButton = value === 'true'; break;
      case 'website': info.website = value; break;
    }
  }

  if (!info.title) errors.add('info: title was missing', { section: 'info', kind: 'missingInfo', file: 'info', line: null, content: 'title' });
  if (!info.producerName) errors.add('info: producerName was missing', { section: 'info', kind: 'missingInfo', file: 'info', line: null, content: 'producerName' });
  if (!info.buttonX) errors.add('info: buttonX was missing', { section: 'info', kind: 'missingInfo', file: 'info', line: null, content: 'buttonX' });
  if (!info.buttonY) errors.add('info: buttonY was missing', { section: 'info', kind: 'missingInfo', file: 'info', line: null, content: 'buttonY' });
  if (!info.chain) errors.add('info: chain was missing', { section: 'info', kind: 'missingInfo', file: 'info', line: null, content: 'chain' });
  if (!keys.has('buttonX') || !keys.has('buttonY')) return null;
  // NaN passes every `<`/`>` comparison, so a chain of "abc" used to reach the table allocation.
  if (!Number.isInteger(info.chain) || info.chain < 1 || info.chain > 24) {
    errors.add('info: chain out of range', { section: 'info', kind: 'range', file: 'info', line: null, content: 'chain' });
    return null;
  }
  // Same bound as iOS: a negative value or a 100000-wide grid is rejected instead of allocating.
  if (!Number.isInteger(info.buttonX) || !Number.isInteger(info.buttonY)
    || info.buttonX < 0 || info.buttonX > 64 || info.buttonY < 0 || info.buttonY > 64) {
    errors.add('info: buttonX/buttonY out of range', { section: 'info', kind: 'range', file: 'info', line: null, content: 'buttonX/buttonY' });
    return null;
  }

  return info;
}

async function parseKeySound(
  zip: JSZip,
  prefix: string,
  info: UniPackInfo,
  errors: PackIssues,
  extractSounds: boolean,
): Promise<{ soundTable: (Sound[] | null)[][][]; soundFiles: Map<string, ArrayBuffer> }> {
  const table: (Sound[] | null)[][][] = Array.from({ length: info.chain }, () =>
    Array.from({ length: info.buttonX }, () =>
      Array.from({ length: info.buttonY }, () => null),
    ),
  );
  const soundFiles = new Map<string, ArrayBuffer>();

  const keySoundFile = getFile(zip, prefix, 'keySound');
  if (!keySoundFile) {
    const keySoundLower = getFile(zip, prefix, 'keysound');
    if (!keySoundLower) {
      // Android and iOS treat a missing keySound as critical; here the pack opened with every
      // pad silent and one warning.
      throw new Error("Invalid UniPack: keySound doesn't exist");
    }
    return parseKeySoundFromFile(keySoundLower, zip, prefix, info, table, soundFiles, errors, extractSounds);
  }
  return parseKeySoundFromFile(keySoundFile, zip, prefix, info, table, soundFiles, errors, extractSounds);
}

async function parseKeySoundFromFile(
  file: JSZip.JSZipObject,
  zip: JSZip,
  prefix: string,
  info: UniPackInfo,
  table: (Sound[] | null)[][][],
  soundFiles: Map<string, ArrayBuffer>,
  errors: PackIssues,
  extractSounds: boolean,
): Promise<{ soundTable: (Sound[] | null)[][][]; soundFiles: Map<string, ArrayBuffer> }> {
  const text = await readText(file);
  const findSoundFile = soundFileFinder(zip, prefix);
  const readSounds = new Set<string>();

  for (const [lineIndex, line] of splitLines(text).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length <= 2) continue;

    const c = strictInt(parts[0]) - 1;
    const x = strictInt(parts[1]) - 1;
    const y = strictInt(parts[2]) - 1;
    const soundURL: string | undefined = parts[3];
    const loop = parts.length >= 5 ? strictInt(parts[4]) - 1 : 0;
    let wormhole = parts.length >= 6 ? strictInt(parts[5]) - 1 : NO_WORMHOLE;

    // Android records "format is incorrect" for a short or non-numeric line and keeps going;
    // here a 3-token line reached findSoundFile with undefined and threw out of the whole parse,
    // and a NaN loop/wormhole later set the chain to NaN and silenced every pad.
    if (!Number.isFinite(c) || !Number.isFinite(x) || !Number.isFinite(y) || typeof soundURL !== 'string' || soundURL.length === 0
      || !Number.isFinite(loop) || !Number.isFinite(wormhole)) {
      errors.add(`keySound: [${trimmed}] format is incorrect`, { section: 'keySound', kind: 'format', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      continue;
    }

    // A move to a chain the pack lacks goes to the nearest one: the autoPlay order built from it
    // otherwise made practice wait for a chain button that does not exist.
    if (wormhole !== NO_WORMHOLE && (wormhole < 0 || wormhole >= info.chain)) {
      errors.add(`keySound: [${trimmed}] wormhole is incorrect`, { section: 'keySound', kind: 'range', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      wormhole = Math.max(0, Math.min(wormhole, info.chain - 1));
    }

    if (c < 0 || c >= info.chain) {
      errors.add(`keySound: [${trimmed}] chain is incorrect`, { section: 'keySound', kind: 'range', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      continue;
    }
    if (x < 0 || x >= info.buttonX) {
      errors.add(`keySound: [${trimmed}] x is incorrect`, { section: 'keySound', kind: 'range', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      continue;
    }
    if (y < 0 || y >= info.buttonY) {
      errors.add(`keySound: [${trimmed}] y is incorrect`, { section: 'keySound', kind: 'range', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      continue;
    }

    // Find sound file in zip
    const soundPath = findSoundFile(soundURL);
    if (!soundPath) {
      errors.add(`keySound: [${trimmed}] sound was not found`, { section: 'keySound', kind: 'missingSound', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      continue;
    }

    if (!readSounds.has(soundPath)) {
      if (extractSounds) {
        const data = await zip.files[soundPath].async('arraybuffer');
        soundFiles.set(soundPath, data);
      } else {
        // Draining the same decompressor preserves the player's archive error checks. Do not
        // accumulate its chunks: metadata needs neither a complete sound buffer nor a copy.
        await new Promise<void>((resolve, reject) => {
          (zip.files[soundPath] as StreamingZipObject).internalStream('uint8array')
            .on('error', reject)
            .on('end', resolve)
            .resume();
        });
      }
      readSounds.add(soundPath);
    }

    const sound: Sound = {
      file: soundPath,
      audioBuffer: null,
      loop,
      wormhole,
      num: table[c][x][y]?.length ?? 0,
    };

    if (!table[c][x][y]) table[c][x][y] = [];
    table[c][x][y]!.push(sound);
  }

  return { soundTable: table, soundFiles };
}

/**
 * A pack's text file: UTF-16 when it starts with a byte order mark (Windows Notepad's "Unicode"), else
 * UTF-8, else CP949 (Korean Windows Notepad's "ANSI", which older Korean packs were saved in). Every text
 * file of a pack is read the same way. A byte order mark is not part of the text.
 */
async function readText(file: JSZip.JSZipObject): Promise<string> {
  const bytes = await file.async('uint8array');
  if (bytes[0] === 0xFF && bytes[1] === 0xFE) return UTF16LE.decode(bytes);
  if (bytes[0] === 0xFE && bytes[1] === 0xFF) return UTF16BE.decode(bytes);
  return decodeUtf8OrCp949(bytes);
}

const UTF16LE = new TextDecoder('utf-16le');
const UTF16BE = new TextDecoder('utf-16be');
const STRICT_UTF8 = new TextDecoder('utf-8', { fatal: true });
/** The WHATWG `euc-kr` decoder is CP949: EUC-KR with the Hangul syllables Windows added. */
const CP949 = new TextDecoder('euc-kr');

function decodeUtf8OrCp949(bytes: Uint8Array): string {
  try {
    return STRICT_UTF8.decode(bytes);
  } catch {
    return CP949.decode(bytes);
  }
}

/** \r\n, lone \r (classic Mac) and \n; splitting on '\n' alone made a CR-only file one line. */
function splitLines(text: string): string[] {
  return text.split(/\r\n|\r|\n/);
}

const INT32_MIN = -2147483648;
const INT32_MAX = 2147483647;

/** parseInt is lenient ("3abc" -> 3, "1 1 1.txt" -> 1), so a pack authored here had dead pads on
 *  Android, which rejects those lines. Only a complete integer counts, and only one that fits in 32 bits,
 *  as Android's toInt reads it: a larger value is a format error, not a number outside the pack. Number()
 *  rounds monotonically and both bounds are exact doubles, so the range check is exact for any length. */
function strictInt(token: string | undefined): number {
  if (token === undefined || !/^[+-]?\d+$/.test(token)) return NaN;
  const value = Number(token);
  return value >= INT32_MIN && value <= INT32_MAX ? value : NaN;
}

/** Android parses the colour with a 32-bit toInt(16): more than six hex digits overflow and the
 *  event is dropped. */
function strictHex(token: string | undefined): number {
  if (token === undefined || !/^[0-9a-fA-F]{1,6}$/.test(token)) return NaN;
  return parseInt(token, 16);
}

function soundFileFinder(zip: JSZip, prefix: string): (name: string) => string | null {
  const exact = new Map<string, string>();
  const canonical = new Map<string, string>();
  const folded = new Map<string, string>();
  // Build once per pack. Fallbacks retain the first full path in UTF-16 code-unit order.
  for (const path of Object.keys(zip.files).sort()) {
    const normalizedPath = path.replace(/\\/g, '/');
    if (zip.files[path].dir || !normalizedPath.startsWith(prefix)) continue;
    const relative = normalizedPath.slice(prefix.length);
    const slash = relative.indexOf('/');
    if (slash < 0 || relative.slice(0, slash).toLowerCase() !== 'sounds') continue;
    const name = relative.slice(slash + 1);
    const nfc = name.normalize('NFC');
    if (!exact.has(name)) exact.set(name, path);
    if (!canonical.has(nfc)) canonical.set(nfc, path);
    if (!folded.has(nfc.toLowerCase())) folded.set(nfc.toLowerCase(), path);
  }
  return (name) => {
    const parts: string[] = [];
    for (const part of name.replace(/\\/g, '/').split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') { if (!parts.length) return null; parts.pop(); }
      else parts.push(part);
    }
    const normalized = parts.join('/');
    const nfc = normalized.normalize('NFC');
    return exact.get(normalized) ?? canonical.get(nfc) ?? folded.get(nfc.toLowerCase()) ?? null;
  };
}

async function parseKeyLed(
  zip: JSZip,
  prefix: string,
  info: UniPackInfo,
  errors: PackIssues,
): Promise<(LedAnimation[] | null)[][][] | null> {
  const keyLedDir = getDir(zip, prefix, 'keyLed') || getDir(zip, prefix, 'keyled');
  if (!keyLedDir) return null;

  const table: (LedAnimation[] | null)[][][] = Array.from({ length: info.chain }, () =>
    Array.from({ length: info.buttonX }, () =>
      Array.from({ length: info.buttonY }, () => null),
    ),
  );

  const ledFiles = archiveEntries(zip)
    // Direct children only. Compare NFC names in lower-case UTF-16 order so composed and
    // decomposed spellings give the same queue; keep the original paths for reading the files.
    .filter(([path, file]) => {
      if (file.dir || !path.startsWith(keyLedDir) || path === keyLedDir) return false;
      return !path.slice(keyLedDir.length).includes('/');
    })
    .sort(([a], [b]) => {
      const na = a.substring(a.lastIndexOf('/') + 1).normalize('NFC').toLowerCase();
      const nb = b.substring(b.lastIndexOf('/') + 1).normalize('NFC').toLowerCase();
      return na < nb ? -1 : na > nb ? 1 : 0;
    });

  for (const [path, file] of ledFiles) {
    const fileName = path.substring(path.lastIndexOf('/') + 1).trim();
    const parts = fileName.split(/\s+/);
    if (parts.length <= 2) continue;

    const c = strictInt(parts[0]) - 1;
    const x = strictInt(parts[1]) - 1;
    const y = strictInt(parts[2]) - 1;
    const loop = parts.length >= 4 ? strictInt(parts[3]) : 1;

    // A field that is not a whole number is a format error, as Android and iOS report it; only a
    // number outside the pack is a range error.
    if (![c, x, y, loop].every(Number.isFinite)) {
      errors.add(`keyLed: [${fileName}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: null, content: fileName });
      continue;
    }
    if (c < 0 || c >= info.chain) {
      errors.add(`keyLed: [${fileName}] chain is incorrect`, { section: 'keyLed', kind: 'range', file: path.slice(prefix.length), line: null, content: fileName });
      continue;
    }
    if (x < 0 || x >= info.buttonX) {
      errors.add(`keyLed: [${fileName}] x is incorrect`, { section: 'keyLed', kind: 'range', file: path.slice(prefix.length), line: null, content: fileName });
      continue;
    }
    if (y < 0 || y >= info.buttonY) {
      errors.add(`keyLed: [${fileName}] y is incorrect`, { section: 'keyLed', kind: 'range', file: path.slice(prefix.length), line: null, content: fileName });
      continue;
    }
    if (loop < 0) {
      errors.add(`keyLed: [${fileName}] loop is incorrect`, { section: 'keyLed', kind: 'range', file: path.slice(prefix.length), line: null, content: fileName });
      continue;
    }

    const text = await readText(file);
    const ledEvents: LedEvent[] = [];

    for (const [lineIndex, line] of splitLines(text).entries()) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const split = trimmed.split(/\s+/);

      const option = split[0];
      switch (option) {
        case 'on':
        case 'o': {
          const xToken = split[1];
          let ledX: number, ledY: number;
          let ledColor = -1;
          let ledVelocity = 4;
          let colorTokens: string[];

          if (ROUND_TOKENS.has(xToken)) {
            if (split.length !== 4 && split.length !== 5) {
              errors.add(`keyLed: [${fileName}].[${trimmed}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: lineIndex + 1, content: line });
              continue;
            }
            ledX = -1;
            const index = roundLedIndex(split[2]);
            if (index === null) continue;
            ledY = index;
            colorTokens = split.slice(3);
          } else if (xToken === LOGO_TOKEN) {
            ledX = -1;
            ledY = LOGO_FUNCTION_KEY;
            colorTokens = logoColorTokens(split);
          } else {
            // Numeric column 0 shares the circular address -1 with mc/*, as in both apps.
            ledX = strictInt(xToken) - 1;
            ledY = strictInt(split[2]) - 1;
            colorTokens = split.slice(3);
          }

          if (colorTokens.length === 1) {
            ledColor = strictHex(colorTokens[0]) + 0xFF000000;
          } else if (colorTokens.length === 2) {
            ledVelocity = strictInt(colorTokens[1]);
            if (AUTO_TOKENS.has(colorTokens[0])) {
              // Android throws on a palette index outside 0..127 and drops the event.
              if (!(ledVelocity >= 0 && ledVelocity < LAUNCHPAD_ARGB.length)) {
                errors.add(`keyLed: [${fileName}].[${trimmed}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: lineIndex + 1, content: line });
                continue;
              }
              ledColor = LAUNCHPAD_ARGB[ledVelocity] ?? 0;
            } else {
              ledColor = strictHex(colorTokens[0]) + 0xFF000000;
            }
          } else {
            errors.add(`keyLed: [${fileName}].[${trimmed}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: lineIndex + 1, content: line });
            continue;
          }
          if (!Number.isFinite(ledY) || (ledX !== -1 && !Number.isFinite(ledX)) || !Number.isFinite(ledColor) || !Number.isFinite(ledVelocity)) {
            errors.add(`keyLed: [${fileName}].[${trimmed}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: lineIndex + 1, content: line });
            continue;
          }

          ledEvents.push({ type: 'on', x: ledX, y: ledY, color: ledColor, velocity: ledVelocity });
          break;
        }
        case 'off':
        case 'f': {
          const xToken = split[1];
          let ledX: number, ledY: number;
          if (ROUND_TOKENS.has(xToken)) {
            ledX = -1;
            const index = roundLedIndex(split[2]);
            if (index === null) continue;
            ledY = index;
          } else if (xToken === LOGO_TOKEN) {
            ledX = -1;
            ledY = LOGO_FUNCTION_KEY;
          } else {
            // Numeric column 0 shares the circular address -1 with mc/*, as in both apps.
            ledX = strictInt(xToken) - 1;
            ledY = strictInt(split[2]) - 1;
          }
          if (!Number.isFinite(ledY) || (ledX !== -1 && !Number.isFinite(ledX))) {
            errors.add(`keyLed: [${fileName}].[${trimmed}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: lineIndex + 1, content: line });
            continue;
          }
          ledEvents.push({ type: 'off', x: ledX, y: ledY });
          break;
        }
        case 'delay':
        case 'd': {
          // A NaN delay froze the animation with its LEDs stuck on (state.delay += NaN never
          // becomes <= currTime again); Android drops the event.
          const delay = strictInt(split[1]);
          if (!Number.isFinite(delay)) {
            errors.add(`keyLed: [${fileName}].[${trimmed}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: lineIndex + 1, content: line });
            continue;
          }
          ledEvents.push({ type: 'delay', delay });
          break;
        }
        case 'chain':
        case 'c': {
          const chain = strictInt(split[1]) - 1;
          if (!Number.isFinite(chain)) {
            errors.add(`keyLed: [${fileName}].[${trimmed}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: lineIndex + 1, content: line });
            continue;
          }
          ledEvents.push({ type: 'chain', chain });
          break;
        }
        default:
          errors.add(`keyLed: [${fileName}].[${trimmed}] format is incorrect`, { section: 'keyLed', kind: 'format', file: path.slice(prefix.length), line: lineIndex + 1, content: line });
      }
    }

    if (!table[c][x][y]) table[c][x][y] = [];
    table[c][x][y]!.push({ ledEvents, loop, num: table[c][x][y]!.length });
  }

  return table;
}

async function parseAutoPlay(
  zip: JSZip,
  prefix: string,
  info: UniPackInfo,
  soundTable: (Sound[] | null)[][][],
  errors: PackIssues,
  wormholeDelayMs: 0 | 100 = 100,
): Promise<AutoPlay | null> {
  const file = getFile(zip, prefix, 'autoPlay') || getFile(zip, prefix, 'autoplay');
  if (!file) return null;

  const text = await readText(file);
  const elements: AutoPlayElement[] = [];
  const map: number[][] = Array.from({ length: info.buttonX }, () =>
    Array.from({ length: info.buttonY }, () => 0),
  );
  let currChain = 0;
  let songTime = 0;
  let order = 0;
  const pending = new PriorityQueue<{ at: number; chain: number; order: number }>(
    (a, b) => a.at - b.at || a.order - b.order,
  );

  function switchChain(c: number, fromSound = false): void {
    currChain = c;
    const element = { type: 'chain' as const, c: currChain };
    rememberChainOrigin(element, fromSound);
    elements.push(element);
    for (const row of map) row.fill(0);
  }

  // Negative waits can put a later press's deadline first; equal deadlines retain press order.
  function applyDue(until: number): void {
    while (pending.peek() && pending.peek()!.at <= until) {
      const next = pending.pop()!;
      if (next.at > songTime) {
        elements.push({ type: 'delay', delay: next.at - songTime });
        songTime = next.at;
      }
      switchChain(next.chain, true);
    }
  }

  /** A press advances its queue now; its wormhole changes chains later in song time. */
  function press(x: number, y: number, touch: boolean): void {
    elements.push({ type: 'on', x, y, currChain, num: map[x][y] });
    if (touch) elements.push({ type: 'off', x, y, currChain });
    const sound = soundByNum(soundTable[currChain]?.[x]?.[y], map[x][y]);
    map[x][y]++;
    if (sound && sound.wormhole !== NO_WORMHOLE) {
      pending.push({ at: songTime + wormholeDelayMs, chain: sound.wormhole, order: order++ });
    }
  }

  for (const [lineIndex, line] of splitLines(text).entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const split = trimmed.split(/\s+/);

    const option = split[0];
    let x = -1, y = -1, chain = -1, delay = -1;
    let hasCoordinates = false;
    let hasChain = false;

    // Read all integer fields before checking the pack's bounds: malformed or non-finite values
    // are format errors, while finite integers outside the pack remain range errors.
    switch (option) {
      case 'on':
      case 'o':
      case 'off':
      case 'f':
      case 'touch':
      case 't':
        x = strictInt(split[1]) - 1;
        y = strictInt(split[2]) - 1;
        hasCoordinates = true;
        break;
      case 'chain':
      case 'c':
        chain = strictInt(split[1]) - 1;
        hasChain = true;
        break;
      case 'delay':
      case 'd':
        delay = strictInt(split[1]);
        break;
      default:
        errors.add(`autoPlay: [${trimmed}] format is incorrect`, { section: 'autoPlay', kind: 'format', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
        continue;
    }
    if (![x, y, chain, delay].every(Number.isFinite)) {
      errors.add(`autoPlay: [${trimmed}] format is incorrect`, { section: 'autoPlay', kind: 'format', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      continue;
    }
    if (hasCoordinates && (x < 0 || x >= info.buttonX || y < 0 || y >= info.buttonY)) {
      errors.add(`autoPlay: [${trimmed}] coordinate is incorrect`, { section: 'autoPlay', kind: 'range', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      continue;
    }
    if (hasChain && (chain < 0 || chain >= info.chain)) {
      errors.add(`autoPlay: [${trimmed}] chain is incorrect`, { section: 'autoPlay', kind: 'range', file: file.name.slice(prefix.length), line: lineIndex + 1, content: line });
      continue;
    }

    applyDue(songTime);
    switch (option) {
      case 'on':
      case 'o':
        press(x, y, false);
        break;
      case 'off':
      case 'f':
        elements.push({ type: 'off', x, y, currChain });
        break;
      case 'touch':
      case 't':
        press(x, y, true);
        break;
      case 'chain':
      case 'c':
        pending.clear();
        switchChain(chain);
        break;
      case 'delay':
      case 'd':
        if (delay <= 0) {
          // Retain authored nonpositive waits and their contribution to the delay sum.
          elements.push({ type: 'delay', delay });
          songTime += delay;
        } else {
          const end = songTime + delay;
          applyDue(end);
          if (end > songTime) elements.push({ type: 'delay', delay: end - songTime });
          songTime = end;
        }
        break;
    }
  }

  // Normal completion applies the tail at the final song time, without extending the file.
  for (let next = pending.pop(); next; next = pending.pop()) switchChain(next.chain, true);
  return { elements };
}
