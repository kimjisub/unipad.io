import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReadingCost, readerStep } from '../e2e/voiceover-reading-cost.ts';

function clock() {
  let time = 1000;
  return { now: () => time, advance: ms => { time += ms; } };
}

test('a finished reading records each part, each walk step and the totals per kind of part', async () => {
  const { now, advance } = clock();
  const cost = new ReadingCost(now);
  const said = await cost.time('preparing', 'change', async () => { advance(4100); return ['Preparing']; });
  assert.deepEqual(said, ['Preparing']);
  const items = ['Record button', '', 'LED button'];
  const walked = await cost.walk('preparing', 'walk-back', 3, async () => {
    const item = items.shift();
    advance(item ? 300 : 2000);
    return { item, calls: item ? 3 : 5 };
  });
  assert.deepEqual(walked, ['Record button', '', 'LED button']);
  await cost.time('preparing', 'refocus', async () => { advance(2000); });

  const record = cost.record();
  assert.equal(record.current, undefined);
  assert.equal(record.totalMs, 8700);
  assert.deepEqual(record.parts.map(({ part, ms }) => [part, ms]), [['change', 4100], ['walk-back', 2600], ['refocus', 2000]]);
  assert.deepEqual(record.parts[1].steps, [{ ms: 300, empty: false, calls: 3 }, { ms: 2000, empty: true, calls: 5 }, { ms: 300, empty: false, calls: 3 }]);
  assert.deepEqual(record.byPart['walk-back'], { ms: 2600, count: 1, steps: 3, emptySteps: 1, emptyMs: 2000, calls: 11 });
  assert.deepEqual(record.byPart.change, { ms: 4100, count: 1 });
});

test('a reading cut off by the time limit keeps where it stood, and a later teardown failure does not change that record', async () => {
  const { now, advance } = clock();
  const cost = new ReadingCost(now);
  await cost.time('preparing', 'change', async () => { advance(4000); });
  let release;
  let step = 0;
  const walking = cost.walk('failed', 'walk-back', 8, async () => {
    step++;
    advance(3000);
    if (step === 4) {
      // The test's time runs out here; VoiceOver is then torn down under the still running step.
      await new Promise(resolve => { release = resolve; });
      throw new Error('VoiceOver not running');
    }
    return { item: 'Record button' };
  });
  while (!release) await new Promise(resolve => setImmediate(resolve));

  // What the afterEach hook attaches, before the fixture's teardown.
  const atTimeout = cost.record();
  assert.deepEqual(atTimeout.current, { state: 'failed', part: 'walk-back', step: 3, steps: 8, startedMs: 4000 });
  assert.equal(atTimeout.totalMs, 16000);

  release();
  await assert.rejects(walking, /VoiceOver not running/);
  // The attached copy is unchanged; the live record marks the failure in the part that was running.
  assert.equal(atTimeout.current.error, undefined);
  assert.equal(cost.record().current.error, 'Error: VoiceOver not running');
  assert.equal(cost.record().current.step, 3);
  assert.equal(cost.parts.length, 1);
});

/** A VoiceOver stand-in: what each read of the item returns, in order, and every call made. */
function voiceOver(itemReads, { phrase = 'LED button, group', moveFails = false } = {}) {
  const calls = [];
  return {
    calls,
    reads: {
      async move() { calls.push('move'); if (moveFails) throw new Error('VoiceOver not running'); },
      async readItem() {
        calls.push('item');
        const next = itemReads.shift();
        if (next instanceof Error) throw next;
        return next ?? '';
      },
      async readPhrase() { calls.push('phrase'); return phrase; },
      async wait(ms) { calls.push(`wait ${ms}`); },
    },
  };
}

test('a step with text reads the item and the last phrase once each after the move', async () => {
  const { calls, reads } = voiceOver(['  LED   button, group ']);
  assert.deepEqual(await readerStep(reads), { item: 'LED button, group', phrase: 'LED button, group', calls: 3 });
  assert.equal(calls[0], 'move');
  assert.deepEqual(calls.filter(call => call === 'item' || call === 'phrase').sort(), ['item', 'phrase']);
});

test('an item still filling in is read again until it has text', async () => {
  const { calls, reads } = voiceOver(['', 'missing value', 'Trace button, group']);
  assert.deepEqual(await readerStep(reads, { itemReads: 3 }), { item: 'Trace button, group', phrase: 'LED button, group', calls: 5 });
  assert.equal(calls.filter(call => call === 'item').length, 3);
});

test('an item with no text is read three times in all, not ten, and its step still says what VoiceOver spoke', async () => {
  const { calls, reads } = voiceOver(Array(10).fill(''), { phrase: 'Play mode: Auto toggle button' });
  assert.deepEqual(await readerStep(reads), { item: '', phrase: 'Play mode: Auto toggle button', calls: 5 });
  assert.equal(calls.filter(call => call === 'item').length, 3);
  assert.equal(calls.filter(call => call === 'phrase').length, 1);
});

test('a failed read counts as an empty one, and a failed move stops the step', async () => {
  const { reads } = voiceOver([new Error('Connection is invalid. (-609)'), 'Rec button, group']);
  assert.equal((await readerStep(reads)).item, 'Rec button, group');
  const stopped = voiceOver(['Rec button, group'], { moveFails: true });
  await assert.rejects(readerStep(stopped.reads), /VoiceOver not running/);
  assert.deepEqual(stopped.calls, ['move']);
});
