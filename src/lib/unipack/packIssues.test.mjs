import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { parseUniPack } from './parser.ts';
test('warnings retain source lines without changing sound, light or autoplay decisions', async () => {
 const zip = new JSZip();
 zip.file('info', 'title=Diagnostics\nproducerName=UniPad\nbuttonX=8\nbuttonY=8\nchain=1');
 zip.file('keySound', '\n1 1 1 tone.wav\n\n  1 x 1 tone.wav  \n1 2 1 missing.wav');
 zip.file('sounds/tone.wav', 'bytes');
 zip.file('keyLed/1 1 1', '\no 1 2 a 5\nd abc\nf 1 2');
 zip.file('autoPlay', '\ntouch 1 1\nd no\nd 100');
 const pack = await parseUniPack(await zip.generateAsync({type:'arraybuffer'}));
 assert.deepEqual(pack.issues, [
  { section: 'keySound', kind: 'format', file: 'keySound', line: 4, content: '  1 x 1 tone.wav  ' },
  { section: 'keySound', kind: 'missingSound', file: 'keySound', line: 5, content: '1 2 1 missing.wav' },
  { section: 'keyLed', kind: 'format', file: 'keyLed/1 1 1', line: 3, content: 'd abc' },
  { section: 'autoPlay', kind: 'format', file: 'autoPlay', line: 3, content: 'd no' },
 ]);
 assert.deepEqual(pack.errors, ['keySound: [1 x 1 tone.wav] format is incorrect', 'keySound: [1 2 1 missing.wav] sound was not found', 'keyLed: [1 1 1].[d abc] format is incorrect', 'autoPlay: [d no] format is incorrect']);
 assert.equal(pack.soundCount, 1);
 assert.equal(pack.soundTable[0][0][0][0].file, 'sounds/tone.wav');
 assert.deepEqual(pack.ledAnimationTable[0][0][0][0].ledEvents, [{type:'on',x:0,y:1,color:4293874512,velocity:5},{type:'off',x:0,y:1}]);
 assert.deepEqual(pack.autoPlay.elements, [{type:'on',x:0,y:0,currChain:0,num:0},{type:'off',x:0,y:0,currChain:0},{type:'delay',delay:100}]);
});

test('file-name warnings and absent info values retain their diagnostics without inventing line numbers', async () => {
 const zip = new JSZip();
 zip.file('keySound', '');
 zip.file('info', 'buttonX=8\nbuttonY=8\nchain=1');
 zip.file('keyLed/1 99 1', 'on 1 1 a 5');
 zip.file('keyLed/1 x 1', 'on 1 1 a 5');
 const pack = await parseUniPack(await zip.generateAsync({type:'arraybuffer'}));
 assert.deepEqual(pack.issues, [
  { section:'info', kind:'missingInfo', file:'info', line:null, content:'title' },
  { section:'info', kind:'missingInfo', file:'info', line:null, content:'producerName' },
  { section:'keyLed', kind:'range', file:'keyLed/1 99 1', line:null, content:'1 99 1' },
  { section:'keyLed', kind:'format', file:'keyLed/1 x 1', line:null, content:'1 x 1' },
 ]);
 assert.deepEqual(pack.errors, ['info: title was missing', 'info: producerName was missing', 'keyLed: [1 99 1] x is incorrect', 'keyLed: [1 x 1] format is incorrect']);
 assert.equal(pack.ledCount, 0);
});

test('a clamped chain move retains both its warning and the playable mapping', async () => {
 const zip = new JSZip();
 zip.file('Nested/info', 'title=Chain\nproducerName=UniPad\nbuttonX=8\nbuttonY=8\nchain=2');
 zip.file('Nested/keySound', '1 1 1 tone.wav 1 40');
 zip.file('Nested/sounds/tone.wav', 'bytes');
 const pack = await parseUniPack(await zip.generateAsync({type:'arraybuffer'}));
 assert.deepEqual(pack.issues, [{ section:'keySound', kind:'range', file:'keySound', line:1, content:'1 1 1 tone.wav 1 40' }]);
 assert.equal(pack.soundTable[0][0][0][0].wormhole, 1);
 assert.deepEqual(pack.errors, ['keySound: [1 1 1 tone.wav 1 40] wormhole is incorrect']);
});
