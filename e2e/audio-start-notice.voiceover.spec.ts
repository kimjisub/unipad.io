import type { VoiceOverPlaywright } from '@guidepup/playwright';
import type { Page, TestInfo } from '@playwright/test';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { expect, expectPads, installBrowserProbe, stateTimeout } from './browser';
import { openBasicWith } from './basic-pack';
import { freezeClock, installAudioGate, notice, noticeAnnouncements, recordNoticeAnnouncements } from './audio-gate';
import { enterReaderPage, pageEntryDriver, ReaderEntryError, recordReaderEntry, attachReaderObservation } from './voiceover-entry';
import { ReadingCost, readerStep, type ReaderStep } from './voiceover-reading-cost';
import { idleReaderTest, voiceOverTest } from './voiceover-test';
import en from '../src/i18n/messages/en.json';
import ko from '../src/i18n/messages/ko.json';

/**
 * What VoiceOver itself says about the audio start indicator, in each of its four states and when the
 * same refusal comes again at once. Runs only on macOS with VoiceOver prepared for automation (see
 * .github/workflows/voiceover.yml); the phrases VoiceOver spoke are saved as they are, for a person to
 * read. What VoiceOver says by itself varies from run to run (it sometimes drops a polite status
 * change), so how often each state's words were spoken is recorded, not asserted. The indicator covers
 * nothing, so the reader may walk past it to the pads; that its words are read once on the walk and
 * where focus goes are asserted. The player works it by keyboard, as a reader user does.
 * VOICEOVER_DRY=1 walks the same page steps without a screen reader, to check them on any machine.
 */
const dry = process.env.VOICEOVER_DRY === '1';

declare global {
  interface Window { walkStart?: HTMLElement | null }
}

interface Reader {
  /** Moves the reader into the page. */
  enter(): Promise<void>;
  /** Moves the reader's cursor to the next item and returns what it describes. */
  next(): Promise<ReaderStep>;
  /** Moves the reader's cursor to the previous item and returns what it describes. */
  previous(): Promise<ReaderStep>;
  /** Everything spoken in answer to the reader's own commands so far. */
  spoken(): Promise<string[]>;
  /**
   * What the reader says by itself over `ms` (a dialog opening, focus moving, a status line), each
   * change of its last phrase once.
   */
  listen(ms: number): Promise<string[]>;
  /**
   * Has the reader say `text` itself, so a sentence it said just before shows as a change if it is said
   * again; resolves whether that became its last phrase.
   */
  mark(text: string): Promise<boolean>;
}

const messages = { 'en-US': en, 'ko-KR': ko } as const;
type Locale = keyof typeof messages;
type State = 'preparing' | 'delayed' | 'failed' | 'retrying';

/** Real time for VoiceOver to finish speaking after a change. */
const settleMs = dry ? 100 : 4000;
/** Reader steps taken each way from the focused item in each state. */
const walkSteps = 8;

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Each running reading's cost, attached after the test even when it ran out of time. */
const readingCosts = new Map<string, ReadingCost>();

/** VoiceOver's last phrase, read straight from it: Guidepup logs only what follows its own commands. */
async function voiceOverLastPhrase() {
  const { stdout } = await promisify(execFile)('osascript', ['-e', 'tell application "VoiceOver" to return content of last phrase']);
  return stdout.trim();
}

/** The text of the item under VoiceOver's cursor, read once. */
async function voiceOverItemText() {
  const { stdout } = await promisify(execFile)('osascript', ['-e', 'tell application "VoiceOver" to return text under cursor of vo cursor']);
  return stdout.trim();
}

async function markVoiceOver(text: string) {
  await promisify(execFile)('osascript', ['-e', `tell application "VoiceOver" to output ${JSON.stringify(text)}`]);
  for (const end = Date.now() + 3000; Date.now() < end; await wait(150)) {
    if (await voiceOverLastPhrase() === text) return true;
  }
  return false;
}

async function listenToVoiceOver(ms: number) {
  const heard: string[] = [];
  let last = await voiceOverLastPhrase();
  for (const end = Date.now() + ms; Date.now() < end; await wait(150)) {
    const phrase = await voiceOverLastPhrase();
    if (phrase !== last) heard.push(phrase);
    last = phrase;
  }
  return heard;
}

async function focusedItem(page: Page) {
  return page.evaluate(() => {
    const active = document.activeElement as HTMLElement | null;
    return {
      role: active?.getAttribute('role') ?? active?.tagName.toLowerCase() ?? null,
      name: active?.getAttribute('aria-label') ?? active?.textContent?.trim() ?? null,
      insideNotice: !!active?.closest('[data-audio-start-notice]'),
    };
  });
}

const startName = (locale: Locale) => messages[locale].play.playMode.ariaLabel.replace('{mode}', messages[locale].play.playMode.auto);

/** Opens basic.uni with its audio output stopped and every resume held, the page clock stopped, the reader in the page. */
async function openHeld(page: Page, reader: Reader, info: TestInfo) {
  await installBrowserProbe(page);
  await installAudioGate(page);
  await recordNoticeAnnouncements(page);
  await page.addInitScript(() => { window.audioGate.mode = 'hold'; });
  await page.clock.install();
  await openBasicWith(page, {});
  await expectPads(page);
  // Where the browser runs the output without asking (a machine with a sound device), stop it from
  // outside the app, as a device that went away; where it never runs, the held resume keeps it stopped.
  const outputState = () => page.evaluate(() => window.browserProbe.audio.outputState());
  await expect.poll(outputState, { timeout: 5000 }).toBe('running').catch(() => {});
  if (await outputState() === 'running') {
    await page.evaluate(() => window.audioGate.dropOutput());
    await expect.poll(outputState, { timeout: stateTimeout }).toBe('suspended');
  }
  await freezeClock(page);
  await enterPage(reader, info);
}

/** Presses Try again by keyboard, where focus is, and waits until that request has been answered. */
async function pressRetry(page: Page, locale: Locale) {
  const calls = await page.evaluate(() => window.audioGate.calls);
  await expect(notice(page).getByRole('button', { name: messages[locale].play.audioStart.retry, exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(() => page.evaluate(() => window.audioGate.calls)).toBe(calls + 1);
}

/** The state's words in what was heard after a change: how often, and what else was said. */
function sortPhrases(said: string[], words: string) {
  const heard = said.filter(phrase => phrase.includes(words));
  return { wordsSpokenTimes: heard.length, other: said.filter(phrase => phrase && !heard.includes(phrase)) };
}

const stateWords = (locale: Locale, state: State) => {
  const text = messages[locale].play.audioStart;
  return state === 'preparing' || state === 'retrying' ? text.preparing : text.failed;
};

/**
 * Walks the indicator through its states with the reader: opening, taking longer, refused, refused
 * again at once, preparing again, closed.
 */
async function readNotice(page: Page, info: TestInfo, locale: Locale, reader: Reader) {
  const text = messages[locale].play.audioStart;
  await openHeld(page, reader, info);

  const cost = new ReadingCost();
  readingCosts.set(info.testId, cost);
  const record: unknown[] = [];
  let announced = 0;
  /** Makes the change while the reader is listened to, then records what was said and walks from focus. */
  const observe = async (state: State | 'closed', action: string, change: () => Promise<void>) => {
    const said = await cost.time(state, 'change', async () => {
      const listening = reader.listen(settleMs);
      await change();
      return listening;
    });
    const { focus, announcements, request } = await cost.time(state, 'read-page', async () => ({
      focus: await focusedItem(page),
      // What the page put in its status line meanwhile: told apart from what the reader then said.
      announcements: await noticeAnnouncements(page),
      // Which request to the browser this state answers: each Try again is a new one.
      request: await page.evaluate(() => window.audioGate.calls),
    }));
    const entry: Record<string, unknown> = { state, action, request, spoken: said, pageAnnounced: announcements.slice(announced), focus };
    announced = announcements.length;
    if (state !== 'closed') {
      const words = stateWords(locale, state);
      Object.assign(entry, sortPhrases(said, words));
      // The indicator is not a dialog, so the walk may leave it, and Chromium moves focus with the
      // reader's cursor: remember what held focus to put it back.
      await page.evaluate(() => { window.walkStart = document.activeElement as HTMLElement | null; });
      const back = await cost.walk(state, 'walk-back', walkSteps, () => reader.previous());
      const forward = await cost.walk(state, 'walk-forward', walkSteps, () => reader.next());
      entry.walk = [...back, ...forward];
      // The walk leaves the reader's cursor where it began, on the focused button; a cursor resting on
      // the status line would hide its next change.
      await cost.time(state, 'refocus', async () => {
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
          window.walkStart?.focus();
        });
        await wait(dry ? 0 : 2000);
      });
      // The words are one item for the reader (the status line), not a second copy beside the visible line.
      entry.wordsInWalkBack = back.filter(item => item.includes(words)).length;
      if (!dry) expect.soft(entry.wordsInWalkBack, `${state}: the words are read once going back`).toBeLessThanOrEqual(1);
      expect.soft(focus.insideNotice, `${state}: focus is on the indicator`).toBe(true);
    }
    record.push(entry);
  };

  const start = page.getByRole('button', { name: startName(locale), exact: true });
  const close = (name: string) => notice(page).getByRole('button', { name, exact: true });
  await observe('preparing', 'pressed the Auto start by keyboard; 0.3 s passed', async () => {
    await start.focus();
    await page.keyboard.press('Enter');
    await page.clock.runFor(300);
    await expect(notice(page)).toHaveAttribute('data-audio-start-notice', 'preparing');
    // Preparing leaves focus on the start button; the reader is taken to the indicator's close button to
    // walk from it, as a player looking for a way to stop the wait.
    await expect(start).toBeFocused();
    await close(text.cancel).focus();
    // The page clock stands still: the indicator announces a state once it has held 0.25 s.
    await page.clock.runFor(300);
  });

  await observe('delayed', '5 s passed without an answer', async () => {
    await page.clock.runFor(4400);
    await expect(notice(page)).toHaveAttribute('data-audio-start-notice', 'delayed');
    await page.clock.runFor(300);
  });

  await page.evaluate(() => { window.audioGate.mode = 'reject'; });
  await observe('failed', 'pressed Try again; the browser refused', async () => {
    await pressRetry(page, locale);
    await expect(notice(page)).toHaveAttribute('data-audio-start-notice', 'failed');
    await page.clock.runFor(300);
  });

  // The same refusal again at once: the same text, which must be heard again, once.
  await observe('failed', 'pressed Try again again; the browser refused again', async () => {
    await pressRetry(page, locale);
    await expect(notice(page)).toHaveAttribute('data-audio-start-notice', 'failed');
    await page.clock.runFor(300);
  });

  await page.evaluate(() => { window.audioGate.mode = 'hold'; });
  await observe('retrying', 'pressed Try again a third time', async () => {
    await pressRetry(page, locale);
    await expect(notice(page)).toHaveAttribute('data-audio-start-notice', 'preparing');
    await expect(close(text.cancel)).toBeFocused();
    await page.clock.runFor(300);
  });

  await observe('closed', 'pressed the close button', async () => {
    await page.keyboard.press('Enter');
    await expect(notice(page)).toHaveCount(0);
  });
  expect.soft(await focusedItem(page), 'closing returns focus to the start button').toEqual({ role: 'button', name: startName(locale), insideNotice: false });

  const log = { locale, browser: info.project.name, dryRun: dry, steps: record, cost: cost.record(), fullSpokenLog: await reader.spoken() };
  const body = JSON.stringify(log, null, 2);
  await writeFile(info.outputPath(`voiceover-${info.project.name}-${locale}.json`), body);
  await info.attach(`voiceover-${info.project.name}-${locale}.json`, { body, contentType: 'application/json' });
}

const refusals = 6;

/**
 * Try again refused at once, again and again, with the reader where a player's is (on the focused
 * button): each refusal is a new try whose failure must be heard, once, though its words are the same.
 * Before each try the reader says a marker of its own, so the same sentence said again is a change of
 * its last phrase; a try whose marker was not taken cannot be counted and is reported apart.
 */
async function refuseAgain(page: Page, info: TestInfo, locale: Locale, reader: Reader) {
  const text = messages[locale].play.audioStart;
  await openHeld(page, reader, info);
  await page.getByRole('button', { name: startName(locale), exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.clock.runFor(5000);
  await expect(notice(page)).toHaveAttribute('data-audio-start-notice', 'delayed');
  await page.clock.runFor(300);
  await page.evaluate(() => { window.audioGate.mode = 'reject'; });
  await wait(settleMs);

  const record: Record<string, unknown>[] = [];
  let announced = (await noticeAnnouncements(page)).length;
  for (let refusal = 1; refusal <= refusals; refusal++) {
    const markerTaken = await reader.mark(`Try ${refusal}.`);
    const listening = reader.listen(settleMs);
    await pressRetry(page, locale);
    await expect(notice(page)).toHaveAttribute('data-audio-start-notice', 'failed');
    await page.clock.runFor(300);
    const said = await listening;
    const announcements = await noticeAnnouncements(page);
    record.push({ refusal, markerTaken, request: await page.evaluate(() => window.audioGate.calls), spoken: said, pageAnnounced: announcements.slice(announced), focus: await focusedItem(page), ...sortPhrases(said, text.failed) });
    announced = announcements.length;
  }

  const counted = record.filter(entry => entry.markerTaken);
  const summary = {
    refusals,
    markerNotTaken: refusals - counted.length,
    heardOnce: counted.filter(entry => entry.wordsSpokenTimes === 1).length,
    notHeard: counted.filter(entry => entry.wordsSpokenTimes === 0).length,
    heardTwiceOrMore: counted.filter(entry => (entry.wordsSpokenTimes as number) > 1).length,
    pageAnnouncedOnce: record.filter(entry => (entry.pageAnnounced as string[]).length === 1).length,
  };
  const name = `voiceover-refusals-${info.project.name}-${locale}.json`;
  const body = JSON.stringify({ locale, browser: info.project.name, dryRun: dry, summary, record }, null, 2);
  await writeFile(info.outputPath(name), body);
  await info.attach(name, { body, contentType: 'application/json' });
}

/**
 * The same reader and listener on a bare page: a polite status line (as the notice uses) and an alert,
 * each changed six times with the focus left on one button. How many of the changes are heard tells
 * what the listener and VoiceOver drop on their own, apart from the app.
 */
async function calibrate(page: Page, info: TestInfo, reader: Reader) {
  await page.goto('about:blank');
  await page.setContent(`<main><h1>Reader check</h1><button>Stay here</button>
    <div id="polite" role="status" aria-live="polite" aria-atomic="true"></div>
    <div id="assertive" role="alert" aria-atomic="true"></div></main>`);
  await enterPage(reader, info);
  await page.getByRole('button').focus();
  await wait(dry ? 0 : 2000);
  const result: Record<string, { sent: string; heard: string[] }[]> = { polite: [], assertive: [] };
  for (const kind of ['polite', 'assertive'] as const) {
    for (let round = 1; round <= 6; round++) {
      const sent = `${kind} check ${round}: the reader says this once.`;
      const listening = reader.listen(settleMs);
      await page.evaluate(({ kind, sent }) => { document.getElementById(kind)!.textContent = sent; }, { kind, sent });
      result[kind].push({ sent, heard: await listening });
    }
  }
  for (const { way, ...round } of await repeatSameText(page, reader)) (result[`same text, ${way}`] ??= []).push(round);
  const summary = Object.fromEntries(Object.entries(result).map(([kind, rounds]) => [kind,
    `${rounds.filter(({ sent, heard }) => heard.filter(phrase => phrase.includes(sent)).length === 1).length}/${rounds.length} heard once`]));
  const body = JSON.stringify({ browser: info.project.name, dryRun: dry, summary, result }, null, 2);
  await writeFile(info.outputPath(`voiceover-calibration-${info.project.name}.json`), body);
  await info.attach(`voiceover-calibration-${info.project.name}.json`, { body, contentType: 'application/json' });
}

/**
 * The same sentence put in a polite status line again: emptied and given the same text 0.25 s later
 * (as the notice does), the same with a no-break space added every other time, and that space alone
 * without emptying. Before each round another line says something else, so a repeat shows as a change
 * of VoiceOver's last phrase.
 */
async function repeatSameText(page: Page, reader: Reader) {
  await page.evaluate(() => {
    document.querySelector('main')!.insertAdjacentHTML('beforeend', `<div id="marker" role="status" aria-live="polite" aria-atomic="true"></div>
      <div id="one" role="status" aria-live="polite" aria-atomic="true"></div>
`);
  });
  const ways = {
    'one line emptied, the same text 0.25 s later': async (sent: string) => {
      await page.evaluate(() => { document.getElementById('one')!.textContent = ''; });
      await wait(250);
      await page.evaluate(sent => { document.getElementById('one')!.textContent = sent; }, sent);
    },
    'one line emptied, the same words 0.25 s later with a no-break space every other time': async (sent: string, round: number) => {
      await page.evaluate(() => { document.getElementById('one')!.textContent = ''; });
      await wait(250);
      await page.evaluate(({ sent, round }) => { document.getElementById('one')!.textContent = round % 2 ? `${sent}\u00a0` : sent; }, { sent, round });
    },
    'one line, the same words with a no-break space every other time': async (sent: string, round: number) => {
      await page.evaluate(({ sent, round }) => { document.getElementById('one')!.textContent = round % 2 ? `${sent}\u00a0` : sent; }, { sent, round });
    },
  };
  const rounds: { way: string; sent: string; heard: string[] }[] = [];
  for (const [index, [way, put]] of Object.entries(ways).entries()) {
    const sent = `Same sentence again, way ${index + 1}.`;
    // The sentence is already there once before the counted rounds.
    await put(sent, 0);
    await wait(settleMs);
    for (let round = 1; round <= 6; round++) {
      await page.evaluate(text => { document.getElementById('marker')!.textContent = text; }, `Marker ${way.length} ${round}.`);
      await wait(dry ? 0 : 3000);
      const listening = reader.listen(settleMs);
      await put(sent, round);
      rounds.push({ way, sent, heard: await listening });
    }
  }
  return rounds;
}

const voiceOverReader = (page: Page, voiceOver: VoiceOverPlaywright, browser: 'chromium' | 'webkit' | 'firefox', info: TestInfo): Reader => {
  // Guidepup logs nothing for a move it does not capture: the steps' phrases are kept here, after the
  // page entry's, the only Guidepup commands with a log before the walks.
  const stepPhrases: string[] = [];
  let lastPhrase = '';
  const step = async (move: () => Promise<void>) => {
    const { item, phrase, calls } = await readerStep({ move, readItem: voiceOverItemText, readPhrase: voiceOverLastPhrase, wait });
    // As in Guidepup's log, a last phrase that has not changed is nothing said.
    stepPhrases.push(phrase === lastPhrase ? '' : phrase);
    lastPhrase = phrase;
    return { item, calls };
  };
  return {
    enter: async () => {
      try {
        const record = await enterReaderPage(pageEntryDriver(page, voiceOver, browser), { timeout: stateTimeout });
        await info.attach('reader-entry', { body: JSON.stringify(record, null, 2), contentType: 'application/json' });
      } catch (error) {
        if (error instanceof ReaderEntryError) {
          await info.attach('reader-entry', { body: JSON.stringify(error.record, null, 2), contentType: 'application/json' });
        }
        throw error;
      }
    },
    next: () => step(() => voiceOver.next({ capture: false })),
    previous: () => step(() => voiceOver.previous({ capture: false })),
    spoken: async () => [...await voiceOver.spokenPhraseLog(), ...stepPhrases],
    listen: listenToVoiceOver,
    mark: markVoiceOver,
  };
};

const dryReader: Reader = { enter: async () => {}, next: async () => ({ item: '' }), previous: async () => ({ item: '' }), spoken: async () => [], listen: async ms => { await wait(ms); return []; }, mark: async () => true };

async function enterPage(reader: Reader, info: TestInfo) {
  await recordReaderEntry(() => reader.enter(), info);
}

const readerTest = dry ? idleReaderTest : voiceOverTest;
readerTest.afterEach(async ({}, info) => {
  await attachReaderObservation(info, dry);
  // Before the fixture tears VoiceOver down: a reading that ran out of time still says where it stood.
  const cost = readingCosts.get(info.testId);
  readingCosts.delete(info.testId);
  if (cost) await info.attach('reader-cost', { body: JSON.stringify(cost.record(), null, 2), contentType: 'application/json' });
});

for (const locale of ['en-US', 'ko-KR'] as const) {
  if (dry) {
    idleReaderTest.describe(`audio start notice with a reader (dry run, ${locale})`, () => {
      idleReaderTest.use({ locale });
      idleReaderTest('every state can be walked', async ({ page }, info) => {
        await readNotice(page, info, locale, dryReader);
      });
    });
  } else {
    voiceOverTest.describe(`audio start notice read by VoiceOver (${locale})`, () => {
      voiceOverTest.use({ locale });
      voiceOverTest('VoiceOver reads each state once and focus follows the indicator', async ({ page, voiceOver, browserName }, info) => {
        await readNotice(page, info, locale, voiceOverReader(page, voiceOver, browserName, info));
      });
    });
  }
}


for (const locale of ['en-US', 'ko-KR'] as const) {
  if (dry) {
    idleReaderTest.describe(`a refusal repeated at once (dry run, ${locale})`, () => {
      idleReaderTest.use({ locale });
      idleReaderTest('Try again can be refused again and again', async ({ page }, info) => {
        await refuseAgain(page, info, locale, dryReader);
      });
    });
  } else {
    voiceOverTest.describe(`a refusal repeated at once, read by VoiceOver (${locale})`, () => {
      voiceOverTest.use({ locale });
      voiceOverTest('VoiceOver reads each refusal', async ({ page, voiceOver, browserName }, info) => {
        await refuseAgain(page, info, locale, voiceOverReader(page, voiceOver, browserName, info));
      });
    });
  }
}

if (dry) {
  idleReaderTest('a bare status line and alert can be changed (dry run)', async ({ page }, info) => {
    await calibrate(page, info, dryReader);
  });
} else {
  voiceOverTest('how often VoiceOver reads a bare status line and alert', async ({ page, voiceOver, browserName }, info) => {
    await calibrate(page, info, voiceOverReader(page, voiceOver, browserName, info));
  });
}
