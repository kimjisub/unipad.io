import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/** Use the installed browser SDK's actual probe rather than a copy of its implementation. */
export function firebaseStorageProbeSource(entry = 'index.esm.js'): string {
  const fromFirebase = createRequire(createRequire(path.resolve('package.json')).resolve('firebase/app'));
  const source = readFileSync(path.join(path.dirname(fromFirebase.resolve('@firebase/util')), entry), 'utf8');
  const start = source.indexOf('function validateIndexedDBOpenable() {');
  const end = source.indexOf('\n}', start);
  if (start < 0 || end < 0) throw new Error('The Firebase IndexedDB probe changed; review its patch and regression.');
  return source.slice(start, end + 2);
}
