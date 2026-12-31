// Rebuilds src/components/play/storeCovers.json, the covers of the store's packs, from their archives:
//   node --import tsx scripts/store-covers.mts <folder of <store code>.zip files>
// The store list carries no picture, and reading one from the archive would mean downloading the pack.
// Packs missing from the folder keep the cover they have.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readUniPackMetadata } from '../src/lib/unipack/parser';

const target = new URL('../src/components/play/storeCovers.json', import.meta.url);
const folder = process.argv[2];
if (!folder) throw new Error('Give the folder that holds the store archives.');

const covers: Record<string, string> = JSON.parse(readFileSync(target, 'utf8'));
for (const name of readdirSync(folder).filter((file) => file.endsWith('.zip')).sort()) {
  const code = basename(name, '.zip');
  try {
    const bytes = readFileSync(join(folder, name));
    const { cover, info } = await readUniPackMetadata(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    if (info.buttonX === 8 && info.buttonY === 8) covers[code] = cover;
    else console.warn(`${code}: ${info.buttonX}x${info.buttonY} board, left as it was`);
  } catch (error) {
    console.warn(`${code}: ${(error as Error).message}`);
  }
}
const sorted = Object.fromEntries(Object.entries(covers).sort(([a], [b]) => (a < b ? -1 : 1)));
writeFileSync(target, `${JSON.stringify(sorted, null, 0).replaceAll('","', '",\n"')}\n`);
console.log(`${Object.keys(sorted).length} covers`);
