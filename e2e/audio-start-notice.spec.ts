import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Locator, type Page, type TestInfo } from '@playwright/test';
import { test, expect, expectAudioOutputRunning, installBrowserProbe, stateTimeout } from './browser';
import { themeFile, themeSetting } from './saved-packs';
import { longTone, openBasicWith } from './basic-pack';
import { freezeClock, installAudioGate, notice, noticeAnnouncedTexts, noticeAnnouncements, openWithStoppedOutput, recordNoticeAnnouncements } from './audio-gate';
import { chain2, lit } from './touch';
import en from '../src/i18n/messages/en.json';
import ko from '../src/i18n/messages/ko.json';

const mode = (page: Page, name: 'Auto' | 'Guide' | 'Step') => page.getByRole('button', { name: `Play mode: ${name}`, exact: true });
const starts = (page: Page) => page.evaluate(() => window.browserProbe.audio.starts.length);
const gateCalls = (page: Page) => page.evaluate(() => window.audioGate.calls);
const settle = (page: Page, outcome: 'resolve' | 'reject' | 'idle') => page.evaluate(o => window.audioGate.settle(o), outcome);

declare global {
  interface Window { releaseAudioResume?: () => void; silenceProbeReads: number; recorded?: string[] }
}

/** basic.uni with a second chain, drawn as circle slots 9 and 10 of the right strip. */
const TWO_CHAINS = 'title=Browser Test Pack\nproducerName=UniPad Tests\nbuttonX=8\nbuttonY=8\nchain=2\nsquareButton=true\n';
const selectedChain = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).locator('div[style*="background-color"]');

async function expectFreshOutput(page: Page) {
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.outputState() === 'running'
    && (window.browserProbe.audio.outputSamplesSinceStart() ?? 0) >= 2048), { timeout: stateTimeout }).toBe(true);
  await page.evaluate(() => window.audioGate.settled);
}

type NoticeState = 'preparing' | 'delayed' | 'failed' | 'retrying';

/** The words a reader hears for each state; on screen, preparing shows none and a failure shows the second. */
const words = { preparing: 'Preparing audio', failed: 'Couldn’t start audio' };

/** The text a sighted player sees on the indicator: nothing that is read only by screen readers. */
const visibleText = (indicator: Locator) => indicator.evaluate(element => {
  const shown: string[] = [];
  const walk = (node: Node) => {
    if (node instanceof HTMLElement && (node.classList.contains('sr-only') || getComputedStyle(node).display === 'none')) return;
    if (node.nodeType === Node.TEXT_NODE && node.textContent!.trim()) shown.push(node.textContent!.trim());
    node.childNodes.forEach(walk);
  };
  walk(element);
  return shown;
});

async function expectNotice(page: Page, state: NoticeState) {
  const indicator = notice(page);
  const pending = state === 'preparing' || state === 'retrying';
  await expect(indicator).toHaveAttribute('data-audio-start-notice', pending ? 'preparing' : state);
  const names = await indicator.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label') ?? button.textContent!.trim()));
  expect(names, `${state}: its buttons`).toEqual(pending ? ['Cancel'] : ['Try again', 'Dismiss']);
  // No sentence of its own: preparing shows a bar, a failure one line and its main action.
  expect(await visibleText(indicator), `${state}: the words on screen`).toEqual(pending ? [] : [words.failed, 'Try again']);
}

/**
 * While the audio is prepared the bar is the only thing on the page that keeps moving: the pressed
 * button is dimmed and holds still.
 */
async function expectOnlyBarMoves(page: Page, pressed: Locator) {
  await expect(pressed).toHaveAttribute('aria-busy', 'true');
  expect(await page.evaluate(() => document.getAnimations()
    .filter(animation => animation.effect?.getComputedTiming().iterations === Infinity)
    .map(animation => {
      const { target } = animation.effect as KeyframeEffect;
      return target?.closest('[data-audio-start-progress]') ? 'bar' : target?.getAttribute('aria-label') ?? target?.className;
    })), 'what keeps moving').toEqual(['bar']);
  await expect(pressed).toHaveCSS('opacity', '0.5');
}

/** Runs page time in steps; nothing is playing, so each step is quick. */
async function advance(page: Page, ms: number) {
  for (let run = 0; run < ms; run += 500) await page.clock.runFor(Math.min(500, ms - run));
}

/**
 * Autoplay started: the mode is on and its first press sounds (basic.uni presses after 1 s). The
 * timing being tested has passed by then, and stepping a playing song's timers takes seconds per
 * step on a busy machine, so the page clock runs on by itself from here.
 */
async function expectAutoplayStarted(page: Page, before: number) {
  await expect(mode(page, 'Auto')).toHaveAttribute('aria-pressed', 'true');
  await page.clock.resume();
  await expect.poll(() => starts(page), { timeout: stateTimeout }).toBeGreaterThan(before);
}

/** Nothing started: no mode on, no sound, over `ms` of page time. */
async function expectNothingStarted(page: Page, before: number, ms = 6000) {
  await advance(page, ms);
  for (const name of ['Auto', 'Guide', 'Step'] as const) await expect(mode(page, name)).toHaveAttribute('aria-pressed', 'false');
  expect(await starts(page), 'sounds started after the request ended').toBe(before);
}

async function attachState(page: Page, info: TestInfo, name: string) {
  await info.attach(`${name}.png`, { body: await page.screenshot(), contentType: 'image/png' });
}

test.describe('audio start notice', () => {
  test('a refused start shows the failure at once; Try again prepares anew and starts once', async ({ page }, info) => {
    await openWithStoppedOutput(page, 'reject');
    const before = await starts(page);
    await mode(page, 'Auto').dispatchEvent('click');
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    await attachState(page, info, 'failed');
    await expect(mode(page, 'Auto')).toHaveAttribute('aria-pressed', 'false');
    expect(await gateCalls(page)).toBe(1);
    await page.evaluate(() => { window.audioGate.mode = 'hold'; });
    await notice(page).getByRole('button', { name: 'Try again' }).dispatchEvent('click');
    await expectNotice(page, 'retrying');
    await expect(notice(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
    expect(await gateCalls(page)).toBe(2);
    expect(await settle(page, 'resolve')).toBe(1);
    await expect(notice(page)).toHaveCount(0);
    await expectAutoplayStarted(page, before);
    expect(await gateCalls(page)).toBe(2);
  });

  test('a reply whose output still does not run fails the same way', async ({ page }) => {
    await openWithStoppedOutput(page, 'idle');
    const before = await starts(page);
    await mode(page, 'Guide').dispatchEvent('click');
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    await notice(page).getByRole('button', { name: 'Dismiss' }).dispatchEvent('click');
    await expect(notice(page)).toHaveCount(0);
    await expectNothingStarted(page, before);
  });

  test('a preparation that never ends shows at 0.3 s, expires at 5 s, and its late reply starts nothing', async ({ page }, info) => {
    await openWithStoppedOutput(page, 'hold');
    const before = await starts(page);
    await mode(page, 'Auto').dispatchEvent('click');
    await expect(mode(page, 'Auto')).toHaveAttribute('aria-busy', 'true');
    await page.clock.runFor(299);
    await expect(notice(page)).toHaveCount(0);
    await page.clock.runFor(1);
    await expectNotice(page, 'preparing');
    await expectOnlyBarMoves(page, mode(page, 'Auto'));
    // It covers nothing and takes no focus: the player's focus stays where it was.
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-audio-start-notice]'))).toBe(false);
    await attachState(page, info, 'preparing');
    await page.clock.runFor(4699);
    await expectNotice(page, 'preparing');
    await page.clock.runFor(1);
    await expectNotice(page, 'delayed');
    // The preparation is over with the bar, so its button is back too.
    await expect(mode(page, 'Auto')).not.toHaveAttribute('aria-busy');
    await expect(mode(page, 'Auto')).toHaveCSS('opacity', '1');
    expect(await page.evaluate(() => !!document.activeElement?.closest('[data-audio-start-notice]'))).toBe(false);
    await attachState(page, info, 'delayed');
    await settle(page, 'resolve');
    await page.clock.runFor(2000);
    await expectNotice(page, 'delayed');
    expect(await starts(page)).toBe(before);
    await notice(page).getByRole('button', { name: 'Dismiss' }).dispatchEvent('click');
    await expectNothingStarted(page, before);
    expect(await gateCalls(page)).toBe(1);
  });

  for (const [at, outcome] of [[299, 'starts without a notice'], [300, 'starts and closes the notice'], [4999, 'starts'], [5000, 'is late'], [5001, 'is late']] as const) {
    test(`a reply at ${at / 1000} s ${outcome}`, async ({ page }) => {
      await openWithStoppedOutput(page, 'hold');
      const before = await starts(page);
      await mode(page, 'Auto').dispatchEvent('click');
      await page.clock.runFor(at);
      await settle(page, 'resolve');
      if (at < 5000) {
        await expect(notice(page)).toHaveCount(0);
        await expectAutoplayStarted(page, before);
        // The notice timer was dropped with the request: nothing appears afterwards.
        await page.waitForTimeout(1000);
        await expect(notice(page)).toHaveCount(0);
      } else {
        await page.clock.runFor(1000);
        await expectNotice(page, 'delayed');
        await expectNothingStarted(page, before, 1000);
      }
      expect(await gateCalls(page)).toBe(1);
    });
  }

  const endings: { name: string; beforeNotice?: boolean; end: (page: Page) => Promise<void> }[] = [
    { name: 'Cancel', end: page => notice(page).getByRole('button', { name: 'Cancel' }).click() },
    { name: 'Escape', end: page => page.keyboard.press('Escape') },
    { name: 'a hidden page', end: page => page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }) },
    { name: 'lost window focus', end: page => page.evaluate(() => { window.dispatchEvent(new Event('blur')); }) },
    { name: 'another dialog', beforeNotice: true, end: async page => {
      await page.getByRole('button', { name: 'Open menu', exact: true }).dispatchEvent('click');
      // The menu row, named with its "Open" hint; the "MIDI ON" badge opens the same dialog only with a controller.
      await page.getByRole('button', { name: 'Launchpad Settings Open', exact: true }).dispatchEvent('click');
      await expect(page.getByRole('dialog', { name: 'Launchpad Settings', exact: true })).toBeVisible();
    } },
    { name: 'leaving the pack', beforeNotice: true, end: async page => {
      await page.getByRole('button', { name: 'Open menu', exact: true }).dispatchEvent('click');
      await page.getByRole('button', { name: 'Quit', exact: true }).dispatchEvent('click');
      await expect(page.locator('[data-pad]')).toHaveCount(0);
    } },
  ];
  for (const { name, beforeNotice, end } of endings) {
    for (const reply of ['resolve', 'reject'] as const) {
      test(`${name} ends the preparation; a late ${reply === 'resolve' ? 'success' : 'refusal'} changes nothing`, async ({ page }) => {
        await openWithStoppedOutput(page, 'hold');
        const before = await starts(page);
        await mode(page, 'Auto').dispatchEvent('click');
        await page.clock.runFor(beforeNotice ? 100 : 300);
        if (!beforeNotice) await expectNotice(page, 'preparing');
        await end(page);
        await page.clock.runFor(1);
        await expect(notice(page)).toHaveCount(0);
        await settle(page, reply);
        await page.clock.runFor(6000);
        await expect(notice(page)).toHaveCount(0);
        if (await page.locator('[data-pad]').count() > 0) await expectNothingStarted(page, before, 1000);
        expect(await starts(page)).toBe(before);
      });
    }
  }

  test('turning the playing mode off drops a preparation for another mode', async ({ page }) => {
    await openWithStoppedOutput(page, 'hold', async page => {
      await mode(page, 'Auto').click();
      await expect(mode(page, 'Auto')).toHaveAttribute('aria-pressed', 'true');
    });
    await mode(page, 'Guide').dispatchEvent('click');
    await page.clock.runFor(100);
    await mode(page, 'Auto').dispatchEvent('click');
    await expect(mode(page, 'Auto')).toHaveAttribute('aria-pressed', 'false');
    const before = await starts(page);
    await settle(page, 'resolve');
    await expect(notice(page)).toHaveCount(0);
    await expectNothingStarted(page, before);
  });

  test('repeated starts add no request; the wait still ends 5 s after the first; holding Enter on Try again asks once', async ({ page }) => {
    await openWithStoppedOutput(page, 'hold');
    const before = await starts(page);
    await mode(page, 'Auto').dispatchEvent('click');
    await page.clock.runFor(100);
    await mode(page, 'Auto').dispatchEvent('click');
    await page.keyboard.press(' ');
    await page.keyboard.press('Alt+a');
    expect(await gateCalls(page), 'presses before the notice').toBe(1);
    await page.clock.runFor(200);
    await expectNotice(page, 'preparing');
    // The wait is not extended: it still expires 5 s after the first press.
    await page.clock.runFor(4699);
    await expectNotice(page, 'preparing');
    const autoBox = (await mode(page, 'Auto').boundingBox())!;
    await page.mouse.click(autoBox.x + autoBox.width / 2, autoBox.y + autoBox.height / 2);
    await page.keyboard.press(' ');
    await page.keyboard.press('Alt+a');
    expect(await gateCalls(page), 'presses beside the indicator').toBe(1);
    await page.clock.runFor(1);
    await expectNotice(page, 'delayed');
    // Holding Enter on Try again asks once.
    const retry = notice(page).getByRole('button', { name: 'Try again' });
    await retry.focus();
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await expectNotice(page, 'retrying');
    expect(await gateCalls(page)).toBe(2);
    await expect(notice(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(notice(page)).toHaveCount(0);
    await settle(page, 'resolve');
    await expectNothingStarted(page, before);
  });

  test('pads beside the indicator light at once but sound neither then nor later', async ({ page, browserName }) => {
    await openWithStoppedOutput(page, 'hold', async page => {
      // The pressed pad's own light, so a press shows whatever the pack's lights do.
      await page.getByRole('button', { name: 'Feedback', exact: true }).click();
      // Recording and the trace keep what was heard, so they keep none of these presses.
      await page.evaluate(() => {
        window.recorded = [];
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text: string) => { window.recorded!.push(text); } } });
      });
      await page.getByRole('button', { name: 'Rec', exact: true }).click();
      await page.getByRole('button', { name: 'Trace', exact: true }).click();
    // The pressed pad's lights switch the chain, which a press that plays nothing does not do either.
    }, { info: TWO_CHAINS, 'keyLED/1 1 1 1': 'c 2' });
    const before = await starts(page);
    await mode(page, 'Auto').dispatchEvent('click');
    await page.clock.runFor(300);
    await expectNotice(page, 'preparing');
    // The pads stay in view and answer at once with their light, without sound.
    const padBox = (await page.locator('[data-pad="0,0"]').boundingBox())!;
    await page.mouse.move(padBox.x + padBox.width / 2, padBox.y + padBox.height / 2);
    await page.mouse.down();
    await page.clock.runFor(50);
    await expect.poll(() => lit(page)).toEqual(['0,0']);
    await page.mouse.up();
    // Pad keys of the computer keyboard.
    await page.keyboard.down('q');
    await page.clock.runFor(50);
    await expect.poll(() => lit(page)).toHaveLength(1);
    await page.keyboard.up('q');
    for (const key of ['1', 'a', 'z']) await page.keyboard.press(key);
    if (browserName === 'chromium') {
      await page.evaluate(() => {
        window.browserProbe.midi.emit([0x90, 81, 100]);
        window.browserProbe.midi.emit([0x80, 81, 0]);
      });
    }
    await page.clock.runFor(50);
    await expect.poll(() => lit(page)).toEqual([]);
    expect(await gateCalls(page), 'presses beside the indicator ask for nothing').toBe(1);
    expect(await starts(page), 'pads beside the indicator').toBe(before);
    // The chains are held like the controls, from the keyboard, the Launchpad and the screen.
    await page.keyboard.press('F2');
    if (browserName === 'chromium') await page.evaluate(() => window.browserProbe.midi.emit([0xb0, 79, 100]));
    await chain2(page).dispatchEvent('pointerdown');
    await page.clock.runFor(50);
    await expect(selectedChain(page, 'Chain 9')).toHaveCount(1);
    await expect(selectedChain(page, 'Chain 10')).toHaveCount(0);
    // The controls take no press either: the menu stays closed and recording goes on.
    await page.getByRole('button', { name: 'Rec', exact: true }).click();
    await page.getByRole('button', { name: 'Open menu', exact: true }).click();
    await page.clock.runFor(50);
    await expectNotice(page, 'preparing');
    await expect(page.getByRole('button', { name: 'Quit', exact: true })).toHaveCount(0);
    await expect(page.locator('[data-trace-numbers]')).toHaveCount(0);
    // Once the output runs, none of those presses sounds late.
    await page.keyboard.press('Escape');
    await expect(notice(page)).toHaveCount(0);
    await settle(page, 'resolve');
    await expectNothingStarted(page, before, 2000);
    await page.getByRole('button', { name: 'Rec', exact: true }).click();
    const recorded = await page.evaluate(() => window.recorded!);
    expect(recorded, 'one recording, stopped after the output ran').toHaveLength(1);
    expect(recorded[0].split('\n').filter(line => !line.startsWith('d ')), 'its presses and chains').toEqual(['c 1']);
    await expect(selectedChain(page, 'Chain 9')).toHaveCount(1);
  });

  test('a menu left open under the indicator takes no press or change either', async ({ page }) => {
    await openWithStoppedOutput(page, 'hold');
    await page.getByRole('button', { name: 'Open menu', exact: true }).click();
    const menu = page.getByRole('dialog', { name: 'Menu', exact: true });
    const volume = menu.getByRole('slider');
    const level = await volume.inputValue();
    await page.keyboard.press('Alt+a');
    await page.clock.runFor(300);
    await expectNotice(page, 'preparing');
    // It stays open, as under the covering dialog, and its switches, slider and Close take nothing.
    await menu.getByRole('button', { name: 'Record', exact: true }).click();
    await volume.focus();
    await page.keyboard.press(Number(level) > 0 ? 'ArrowLeft' : 'ArrowRight');
    await menu.getByRole('button', { name: 'Close menu', exact: true }).click();
    await page.clock.runFor(50);
    await expectNotice(page, 'preparing');
    await expect(menu).toBeVisible();
    await expect(page.getByText('REC', { exact: true })).toHaveCount(0);
    await expect(volume).toHaveValue(level);
  });

  test('a control pressed beside the indicator is not taken later for the button that asked', async ({ page }) => {
    await openWithStoppedOutput(page, 'hold');
    await mode(page, 'Auto').dispatchEvent('click');
    await page.clock.runFor(300);
    await expectNotice(page, 'preparing');
    await page.getByRole('button', { name: 'LED', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(notice(page)).toHaveCount(0);
    // Asked from the keyboard on another control, the failure takes focus from that one and closing returns it there.
    await page.evaluate(() => { window.audioGate.mode = 'reject'; });
    await mode(page, 'Step').focus();
    await page.keyboard.press('Alt+a');
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    await expect(notice(page).getByRole('button', { name: 'Try again' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(notice(page)).toHaveCount(0);
    await expect(mode(page, 'Step')).toBeFocused();
  });

  test('the status line announces each state once it holds, and is the only copy a reader meets', async ({ page }) => {
    await recordNoticeAnnouncements(page);
    await openWithStoppedOutput(page, 'hold');
    await mode(page, 'Auto').dispatchEvent('click');
    await page.clock.runFor(300);
    await expectNotice(page, 'preparing');
    const dialog = notice(page);
    await page.clock.runFor(249);
    expect(await noticeAnnouncements(page), 'nothing before the state has held').toEqual([]);
    await page.clock.runFor(1);
    await expect.poll(() => noticeAnnouncements(page)).toEqual(['Preparing audio']);
    await page.clock.runFor(4450);
    await expectNotice(page, 'delayed');
    await page.clock.runFor(300);
    // The line on screen is hidden from readers, so the words are read once, from the status line.
    await expect(dialog.getByRole('status')).toHaveText(words.failed);
    await expect(dialog.locator('[aria-hidden=true]', { hasText: words.failed })).toHaveCount(1);
    // Refused at once: the notice passes through "preparing again", which is not announced.
    await page.evaluate(() => { window.audioGate.mode = 'reject'; });
    await dialog.getByRole('button', { name: 'Try again' }).dispatchEvent('click');
    await expectNotice(page, 'failed');
    await page.clock.runFor(300);
    // Refused at once again: the same failure is announced again, so the second try is heard to fail too.
    await dialog.getByRole('button', { name: 'Try again' }).dispatchEvent('click');
    await expectNotice(page, 'failed');
    expect(await gateCalls(page), 'the second Try again asked').toBe(3);
    await page.clock.runFor(300);
    await page.evaluate(() => { window.audioGate.mode = 'hold'; });
    await dialog.getByRole('button', { name: 'Try again' }).dispatchEvent('click');
    await expectNotice(page, 'retrying');
    await page.clock.runFor(300);
    expect(await noticeAnnouncements(page)).toEqual([
      'Preparing audio', 'Couldn’t start audio', 'Couldn’t start audio', 'Couldn’t start audio', 'Preparing audio',
    ]);
    // A repeated failure is not the same text as the one before it, or VoiceOver in Chrome skips it.
    const [, delayed, first, again] = await noticeAnnouncedTexts(page);
    expect(first).not.toBe(delayed);
    expect(again).not.toBe(first);
  });

  test('a pad held beside the indicator stays silent once the audio runs; a new press plays', async ({ page }) => {
    await openWithStoppedOutput(page, 'hold');
    // Guide play presses no pads itself, so every sound counted here is the player's.
    await mode(page, 'Guide').dispatchEvent('click');
    await page.clock.runFor(300);
    await expectNotice(page, 'preparing');
    const before = await starts(page);
    const padBox = (await page.locator('[data-pad="0,0"]').boundingBox())!;
    await page.mouse.move(padBox.x + padBox.width / 2, padBox.y + padBox.height / 2);
    await page.mouse.down();
    await settle(page, 'resolve');
    await expect(notice(page)).toHaveCount(0);
    await expect(mode(page, 'Guide')).toHaveAttribute('aria-pressed', 'true');
    await expectAudioOutputRunning(page);
    await page.clock.runFor(500);
    expect(await starts(page), 'the press made while preparing plays nothing once the audio runs').toBe(before);
    await page.mouse.up();
    await page.mouse.down();
    await expect.poll(() => starts(page), { timeout: stateTimeout, message: 'a new press plays' }).toBe(before + 1);
    await page.mouse.up();
  });

  test('a failure takes focus from the button that asked to Try again; closing returns it there', async ({ page, browserName }) => {
    // Safari's default keyboard navigation reaches buttons with Option+Tab.
    const [tab, back] = browserName === 'webkit' ? ['Alt+Tab', 'Alt+Shift+Tab'] : ['Tab', 'Shift+Tab'];
    await openWithStoppedOutput(page, 'reject');
    await mode(page, 'Step').focus();
    await page.keyboard.press('Enter');
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    const dialog = notice(page);
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeFocused();
    await page.keyboard.press(tab);
    await expect(dialog.getByRole('button', { name: 'Dismiss' })).toBeFocused();
    await page.keyboard.press(back);
    await expect(dialog.getByRole('button', { name: 'Try again' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(mode(page, 'Step')).toBeFocused();
    await expect(mode(page, 'Step')).toHaveAttribute('aria-pressed', 'false');
  });

  test('a failure leaves focus alone when the player is elsewhere', async ({ page }) => {
    await openWithStoppedOutput(page, 'reject');
    await mode(page, 'Step').dispatchEvent('click');
    await page.getByRole('button', { name: 'LED', exact: true }).focus();
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    await expect(page.getByRole('button', { name: 'LED', exact: true })).toBeFocused();
  });

  test('turning the screen keeps the indicator; closed under the rotate hint, focus goes to the hint', async ({ page }, info) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await openWithStoppedOutput(page, 'reject');
    await mode(page, 'Auto').focus();
    await page.keyboard.press('Enter');
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    await expect(notice(page).getByRole('button', { name: 'Try again' })).toBeFocused();
    const calls = await gateCalls(page);
    // Upright, the rotate hint covers the whole player, the indicator with it.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByText('Rotate to landscape')).toBeVisible();
    await expectNotice(page, 'failed');
    await attachState(page, info, 'portrait-failed');
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(notice(page)).toBeInViewport({ ratio: 1 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.keyboard.press('Escape');
    await expect(notice(page)).toHaveCount(0);
    await expect(page.getByText('Rotate to landscape')).toBeFocused();
    expect(await gateCalls(page), 'turning the screen and closing ask nothing').toBe(calls);
  });

  test('guide and step start in their own mode after a failed first try', async ({ page }) => {
    await openWithStoppedOutput(page, 'reject');
    for (const name of ['Guide', 'Step'] as const) {
      await page.evaluate(() => { window.audioGate.mode = 'reject'; });
      await mode(page, name).dispatchEvent('click');
      await page.clock.runFor(1);
      await expectNotice(page, 'failed');
      await page.evaluate(() => { window.audioGate.mode = 'hold'; });
      await notice(page).getByRole('button', { name: 'Try again' }).dispatchEvent('click');
      await settle(page, 'resolve');
      await expect(notice(page)).toHaveCount(0);
      await expect(mode(page, name)).toHaveAttribute('aria-pressed', 'true');
      await mode(page, name).dispatchEvent('click');
      await expect(mode(page, name)).toHaveAttribute('aria-pressed', 'false');
      await page.evaluate(() => window.audioGate.dropOutput());
      await expect.poll(() => page.evaluate(() => window.browserProbe.audio.outputState())).toBe('suspended');
    }
  });

  test('Play after a pause continues from where it stopped once the audio is prepared', async ({ page }) => {
    let progress = 0;
    await openWithStoppedOutput(page, 'hold', async page => {
      await mode(page, 'Auto').click();
      await expect.poll(() => starts(page), { timeout: stateTimeout }).toBeGreaterThan(0);
      await page.getByRole('button', { name: 'Pause', exact: true }).click();
      progress = Number(await page.getByRole('progressbar').getAttribute('aria-valuenow'));
    });
    const play = page.getByRole('button', { name: 'Play', exact: true });
    await play.dispatchEvent('click');
    await expect(play).toHaveAttribute('aria-busy', 'true');
    await page.clock.runFor(300);
    await expectNotice(page, 'preparing');
    await expectOnlyBarMoves(page, play);
    expect(Number(await page.getByRole('progressbar').getAttribute('aria-valuenow'))).toBe(progress);
    await settle(page, 'resolve');
    await expect(notice(page)).toHaveCount(0);
    const pause = page.getByRole('button', { name: 'Pause', exact: true });
    await expect(pause).toBeVisible();
    await expect(pause).toHaveCSS('opacity', '1');
    await page.clock.resume();
    await expect.poll(async () => Number(await page.getByRole('progressbar').getAttribute('aria-valuenow')), { timeout: stateTimeout }).toBeGreaterThan(progress);
  });

  for (const name of ['Auto', 'Guide'] as const) {
    test(`after leaving the page, Play continues ${name} from where it stopped once the audio is prepared`, async ({ page }) => {
      await installAudioGate(page);
      await page.clock.install();
      await openBasicWith(page, {});
      await expectAudioOutputRunning(page);
      await mode(page, name).click();
      const position = async () => Number(await page.getByRole('progressbar').getAttribute('aria-valuenow'));
      if (name === 'Auto') await expect.poll(() => starts(page), { timeout: stateTimeout }).toBeGreaterThan(0);
      else await expect.poll(position, { timeout: stateTimeout }).toBeGreaterThan(0);
      // The page is left: playback stops at its place, and the browser keeps the output stopped on return.
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      const play = page.getByRole('button', { name: 'Play', exact: true });
      await expect(play).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.browserProbe.audio.outputState()), { timeout: stateTimeout }).toBe('suspended');
      const progress = await position();
      await page.evaluate(() => { window.audioGate.mode = 'reject'; });
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await expect.poll(() => page.evaluate(() => window.browserProbe.audio.outputState())).toBe('suspended');
      await page.evaluate(() => { window.audioGate.mode = 'hold'; });
      await freezeClock(page);
      const before = await starts(page);
      const calls = await gateCalls(page);
      await play.dispatchEvent('click');
      await page.clock.runFor(300);
      await expectNotice(page, 'preparing');
      expect(await gateCalls(page), 'one request for the press').toBe(calls + 1);
      expect(await position()).toBe(progress);
      await settle(page, 'resolve');
      await expect(notice(page)).toHaveCount(0);
      await expect(mode(page, name)).toHaveAttribute('aria-pressed', 'true');
      for (const other of (['Auto', 'Guide', 'Step'] as const).filter(other => other !== name)) {
        await expect(mode(page, other)).toHaveAttribute('aria-pressed', 'false');
      }
      await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
      // With the page clock still stopped, the song is back at the place it was left.
      expect(await position()).toBe(progress);
      await page.clock.resume();
      // Both modes follow the song's own timing in this pack, so it moves on from there, never from the start.
      const seen: number[] = [];
      await expect.poll(async () => { const at = await position(); seen.push(at); return at; }, { timeout: stateTimeout }).toBeGreaterThan(progress);
      expect(Math.min(...seen), `went back before ${progress}: ${seen.join(', ')}`).toBeGreaterThanOrEqual(progress);
      expect(await starts(page)).toBeGreaterThanOrEqual(before);
    });
  }

  for (const delayedResume of [false, true]) {
    test(`a held pad, key and long sound end when the output stops; the notice closing brings none back${delayedResume ? ' with a delayed native resume' : ''}`, async ({ page }, info) => {
      const lit = (page: Page) => page.evaluate(() => [...document.querySelectorAll('[data-pad] div.z-10')]
        .filter(light => !['rgba(0, 0, 0, 0)', 'transparent'].includes(getComputedStyle(light).backgroundColor)).length);
      let held = 0;
      await openWithStoppedOutput(page, 'hold', async page => {
        const pad = (await page.locator('[data-pad="0,0"]').boundingBox())!;
        await page.mouse.move(pad.x + pad.width / 2, pad.y + pad.height / 2);
        await page.mouse.down();
        await page.keyboard.down('q');
        await expect.poll(() => starts(page), { timeout: stateTimeout }).toBeGreaterThan(0);
        // The pad's own light chain is on and the sounds play, 8 s each: longer than a stalled browser.
        await expect.poll(() => lit(page), { timeout: stateTimeout }).toBeGreaterThan(0);
        await expect.poll(() => page.evaluate(() => window.browserProbe.audio.outputRms() ?? 0), { timeout: stateTimeout }).toBeGreaterThan(0.01);
        held = await starts(page);
      }, {
        // Two pitches: the same tone twice, started about half a period apart, cancels itself out.
        'sounds/tone.wav': longTone(8), 'sounds/key.wav': longTone(8, 330), keySound: '1 1 1 tone.wav 0\n1 2 1 key.wav 0\n',
        'keyLED/1 1 1 1': 'o 1 2 a 5\nd 8000\nf 1 2\n',
      });
      // The stopped output ended the held sound and the light chain.
      await page.clock.runFor(50);
      await expect.poll(() => lit(page)).toBe(0);
      expect(await page.evaluate(() => window.browserProbe.audio.stops.length), 'the held sound was stopped').toBeGreaterThan(0);
      await mode(page, 'Auto').dispatchEvent('click');
      await page.clock.runFor(300);
      await expectNotice(page, 'preparing');
      // Releasing behind the notice, then dismissing it after the request expired.
      await page.mouse.up();
      await page.keyboard.up('q');
      await page.clock.runFor(4700);
      await expectNotice(page, 'delayed');
      await notice(page).getByRole('button', { name: 'Dismiss' }).click();
      await expect(notice(page)).toHaveCount(0);
      if (delayedResume) await page.evaluate(() => {
        window.audioGate.resumeBarrier = new Promise<void>(resolve => { window.releaseAudioResume = resolve; });
        window.silenceProbeReads = 0;
        const outputState = window.browserProbe.audio.outputState;
        window.browserProbe.audio.outputState = () => { window.silenceProbeReads++; return outputState(); };
      });
      await settle(page, 'resolve');
      // The late reply resumes the output, and its level meter still holds the held sound from before the
      // output stopped until it has rendered a full window again (2,048 samples): read only after that.
      if (delayedResume) {
        let checked = false;
        const measurement = expectFreshOutput(page).then(() => { checked = true; });
        try {
          // Observe the measurement finish or poll twice while the real output remains stopped.
          await expect.poll(async () => checked || await page.evaluate(() => window.silenceProbeReads) >= 2, { timeout: stateTimeout }).toBe(true);
          const pending = await page.evaluate(() => ({ state: window.browserProbe.audio.outputState(), samples: window.browserProbe.audio.outputSamplesSinceStart() }));
          await info.attach('before-native-resume', { body: JSON.stringify({ ...pending, checked }), contentType: 'application/json' });
          expect(pending.state).toBe('suspended');
          expect(checked, 'the measurement must wait for the late native resume').toBe(false);
        } finally {
          await page.evaluate(() => window.releaseAudioResume!());
          await measurement;
        }
      } else await expectFreshOutput(page);
      // Observe the app after the late reply too, including page timers it may have queued.
      await expectNothingStarted(page, held);
      expect(await lit(page), 'no light came back').toBe(0);
      const output = await page.evaluate(() => ({ state: window.browserProbe.audio.outputState(), samples: window.browserProbe.audio.outputSamplesSinceStart(), rms: window.browserProbe.audio.outputRms() }));
      await info.attach('after-native-resume', { body: JSON.stringify(output), contentType: 'application/json' });
      expect(output.state).toBe('running');
      expect(output.samples).toBeGreaterThanOrEqual(2048);
      expect(output.rms, 'the output has a level meter').not.toBeNull();
      expect(output.rms!, 'no sound came back').toBeLessThan(0.001);
    });
  }

  // On a busy Mac the pause command once landed 3.8 s after the page time it aimed past was read.
  // Every frame has its own clock and stops when the command reaches it. With twenty of them, some nearly
  // always stop later than the page does, as Firebase's one polling frame does now and then.
  for (const frames of [0, 20]) test(`the page clock still stops when its pause command lands after the time it aimed at${frames ? ` and ${frames} frames stop after the page` : ''}`, async ({ page }, info) => {
    const pauseAt = page.clock.pauseAt.bind(page.clock);
    const commands: { target: number; pageTimeBeforeSend: number; refused: boolean }[] = [];
    page.clock.pauseAt = async time => {
      const target = typeof time === 'number' ? time : new Date(time).getTime();
      // The first command is held until the page time has passed its target, so it lands late on any machine.
      if (!commands.length) {
        await expect.poll(() => page.evaluate(() => Date.now()), { timeout: stateTimeout }).toBeGreaterThan(target);
      }
      const command = { target, pageTimeBeforeSend: await page.evaluate(() => Date.now()), refused: false };
      commands.push(command);
      await pauseAt(time).catch((error: unknown) => { command.refused = true; throw error; });
    };
    const stoppedAt = await openWithStoppedOutput(page, 'hold', async () => {
      await page.evaluate(count => {
        for (let i = 0; i < count; i++) document.body.append(document.createElement('iframe'));
      }, frames);
    });
    const stopped = await page.evaluate(() => ({ date: Date.now(), ticks: performance.now() }));
    await new Promise(resolve => setTimeout(resolve, 200));
    const stillStopped = await page.evaluate(() => ({ date: Date.now(), ticks: performance.now() }));
    await page.clock.runFor(50);
    const advanced = await page.evaluate(() => ({ date: Date.now(), ticks: performance.now() }));
    await info.attach('late-pause-command', { body: JSON.stringify({ commands, stoppedAt, stopped, stillStopped, advanced }, null, 2), contentType: 'application/json' });
    expect(commands[0].pageTimeBeforeSend, 'the first command was sent after the time it aimed at').toBeGreaterThan(commands[0].target);
    expect(commands.map(command => command.refused), 'only the late command is refused').toEqual([true, false]);
    expect(commands[1].target, 'the second command stops the clock at the time it aims at').toBe(stoppedAt);
    expect(stopped.date).toBe(stoppedAt);
    expect(stillStopped, 'the clock stays stopped').toEqual(stopped);
    expect(advanced.date - stopped.date).toBe(50);
    expect(advanced.ticks - stopped.ticks).toBe(50);
  });

  test('with the controls hidden, Alt+A shows the indicator beside the pads and starts after Try again', async ({ page }, info) => {
    await openWithStoppedOutput(page, 'reject');
    await page.keyboard.press('Alt+h');
    await expect(mode(page, 'Auto')).toHaveCount(0);
    const before = await starts(page);
    await page.keyboard.press('Alt+a');
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    await expect(notice(page)).toBeInViewport({ ratio: 1 });
    await expectBesidePads(page, 'hidden controls');
    await attachState(page, info, 'hidden-controls-failed');
    // Escape belongs to the indicator: it closes it and leaves the controls hidden.
    await page.keyboard.press('Escape');
    await expect(notice(page)).toHaveCount(0);
    await expect(mode(page, 'Auto')).toHaveCount(0);
    await page.keyboard.press('Alt+a');
    await page.clock.runFor(1);
    await expectNotice(page, 'failed');
    // Pads beside the indicator stay silent (a click on the pads would bring the controls back, as ever).
    await page.keyboard.press('q');
    expect(await starts(page)).toBe(before);
    await page.evaluate(() => { window.audioGate.mode = 'hold'; });
    await notice(page).getByRole('button', { name: 'Try again' }).click();
    await expect(mode(page, 'Auto')).toHaveCount(0);
    await expectNotice(page, 'retrying');
    await settle(page, 'resolve');
    await expect(notice(page)).toHaveCount(0);
    await expect(mode(page, 'Auto')).toHaveCount(0);
    await page.clock.resume();
    await expect.poll(() => starts(page), { timeout: stateTimeout }).toBeGreaterThan(before);
  });
});

/**
 * The indicator, what it might cover and how it is drawn: every pad, chain and control outside it that
 * is on screen, its buttons' sizes and its colours as the browser computed them.
 */
async function measureNotice(indicator: Locator) {
  return indicator.evaluate(element => {
    const rect = (target: Element) => {
      const r = target.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    };
    const box = rect(element);
    const overlaps = [...document.querySelectorAll('[data-pad], button, [role=button], [role=progressbar]')]
      .filter(other => !element.contains(other) && other.getClientRects().length > 0)
      .map(other => ({ name: (other as HTMLElement).dataset.pad ?? other.getAttribute('aria-label') ?? other.textContent?.trim() ?? '', ...rect(other) }))
      .filter(other => other.right > box.left + 0.5 && other.left < box.right - 0.5 && other.bottom > box.top + 0.5 && other.top < box.bottom - 0.5)
      .map(other => other.name);
    // The pads and chains together, and the free space right of them and above them.
    const group = [...document.querySelectorAll('[data-pad], button[aria-label^="Chain "]')]
      .filter(other => other.getClientRects().length > 0).map(rect)
      .reduce((all, r) => ({ left: Math.min(all.left, r.left), right: Math.max(all.right, r.right), top: Math.min(all.top, r.top), bottom: Math.max(all.bottom, r.bottom) }));
    const room = { beside: innerWidth - group.right - 24, above: group.top - 24 };
    const style = (target: Element) => getComputedStyle(target);
    const line = [...element.querySelectorAll('[aria-hidden=true]')].find(span => span.textContent?.trim());
    const retry = element.querySelector('button:not([aria-label]) > span');
    // Where a failure stacks its parts: the close button shares the top row with the icon.
    const closeButton = element.querySelector('button[aria-label]');
    const parts = line && retry ? {
      icon: rect(element.querySelector('svg')!), line: rect(line), retryFill: rect(retry), close: rect(closeButton!),
      borderBottom: parseFloat(style(element).borderBottomWidth),
    } : null;
    return {
      box, overlaps, room, group, parts,
      viewport: { width: innerWidth, height: innerHeight },
      pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      buttons: [...element.querySelectorAll('button')].map(button => {
        const r = button.getBoundingClientRect();
        return { height: r.height, width: r.width, top: r.top, bottom: r.bottom, left: r.left, right: r.right, overflows: button.scrollWidth > button.clientWidth };
      }),
      colors: {
        page: style(document.body).backgroundColor,
        background: style(element).backgroundColor,
        line: line ? style(line).color : null,
        retry: retry ? { text: style(retry).color, background: style(retry).backgroundColor } : null,
        close: style(element.querySelector('button[aria-label]')!).color,
        // The ring a keyboard user sees: Try again draws it on its filled part.
        focusRing: (() => {
          const active = document.activeElement;
          if (!active || !element.contains(active) || !active.matches(':focus-visible')) return null;
          return style(active.getAttribute('aria-label') ? active : active.firstElementChild!).outlineColor;
        })(),
      },
    };
  });
}

/** The indicator covers no pad, chain or control. */
async function expectBesidePads(page: Page, at: string) {
  const { overlaps } = await measureNotice(notice(page));
  expect.soft(overlaps, `${at}: what the indicator covers`).toEqual([]);
}

/** Landscape screens and upright tablets: a phone held upright shows the rotate hint over the player. */
const screens = [
  { width: 1440, height: 900 }, { width: 1280, height: 800 }, { width: 844, height: 390 }, { width: 667, height: 375 },
  { width: 568, height: 320 }, { width: 1024, height: 768 }, { width: 768, height: 1024 },
];

/** WCAG contrast of two computed colours; a translucent one is laid over `under` first. */
function contrast(fore: string, back: string, under = 'rgb(0, 0, 0)') {
  const parse = (color: string) => color.match(/[\d.]+/g)!.map(Number);
  const [ur, ug, ub] = parse(under);
  const solid = (color: string) => {
    const [r, g, b, a = 1] = parse(color);
    return [r * a + ur * (1 - a), g * a + ug * (1 - a), b * a + ub * (1 - a)];
  };
  const luminance = (color: string) => {
    const [r, g, b] = solid(color).map(value => {
      const c = value / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(fore), luminance(back)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/** Lays a translucent colour over another and returns the result as rgb(). */
function over(color: string, under: string) {
  const parse = (value: string) => value.match(/[\d.]+/g)!.map(Number);
  const [r, g, b, a = 1] = parse(color);
  const [ur, ug, ub] = parse(under);
  return `rgb(${r * a + ur * (1 - a)}, ${g * a + ug * (1 - a)}, ${b * a + ub * (1 - a)})`;
}

/**
 * Shows each of the four states in turn (the open pack's audio output stopped, the gate holding) and
 * measures the indicator on each screen: inside it, covering nothing, its buttons large enough to
 * press, its words and buttons readable, and no words on screen beyond the failure line and Try again.
 */
async function checkNoticeLayout(page: Page, info: TestInfo, { label, locale, largeText = false, sizes = screens }: {
  label: string; locale: keyof typeof startName; largeText?: boolean; sizes?: typeof screens;
}) {
  const copy = (locale === 'ko-KR' ? ko : en).play.audioStart;
  const results = [];
  const enter: Record<NoticeState, () => Promise<void>> = {
    preparing: async () => {
      await page.getByRole('button', { name: startName[locale], exact: true }).dispatchEvent('click');
      await page.clock.runFor(300);
    },
    delayed: () => page.clock.runFor(4700),
    failed: async () => {
      await page.evaluate(() => { window.audioGate.mode = 'reject'; });
      await notice(page).getByRole('button').first().dispatchEvent('click');
    },
    retrying: async () => {
      await page.evaluate(() => { window.audioGate.mode = 'hold'; });
      await notice(page).getByRole('button').first().dispatchEvent('click');
    },
  };
  const home = { width: 844, height: 390 };
  for (const state of ['preparing', 'delayed', 'failed', 'retrying'] as const) {
    await page.setViewportSize(home);
    await enter[state]();
    await expect(page.locator(`[data-audio-start-notice="${state === 'retrying' ? 'preparing' : state}"]`)).toHaveCount(1);
    const pending = state === 'preparing' || state === 'retrying';
    // Moving focus onto it by keyboard shows the focus ring. It is the last stop on the page, so the
    // step is back and forward: a step past it would leave the page, which ends the wait.
    const webkit = page.context().browser()?.browserType().name() === 'webkit';
    await notice(page).getByRole('button').first().focus();
    await page.keyboard.press(webkit ? 'Alt+Shift+Tab' : 'Shift+Tab');
    await page.keyboard.press(webkit ? 'Alt+Tab' : 'Tab');
    for (const screen of sizes) {
      await page.setViewportSize(screen);
      // The player sizes itself from a resize observer, after the window and later still on a busy
      // machine: measure once the pads fit the new window and they and the indicator hold still.
      let last = '';
      await expect.poll(async () => {
        const { rects, inside } = await page.evaluate(() => {
          const all = [...document.querySelectorAll('[data-audio-start-notice], [data-pad]')].map(element => element.getBoundingClientRect());
          return {
            rects: JSON.stringify(all),
            inside: all.every(r => r.top >= -0.5 && r.left >= -0.5 && r.bottom <= innerHeight + 0.5 && r.right <= innerWidth + 0.5),
          };
        });
        const still = inside && rects === last;
        last = rects;
        return still;
      }, { intervals: [150], timeout: 10_000 }).toBe(true);
      const measured = await measureNotice(notice(page));
      const shown = await visibleText(notice(page));
      results.push({ state, screen, ...measured, shown });
      await info.attach(`${state}-${screen.width}x${screen.height}-${label}.png`, { body: await page.screenshot(), contentType: 'image/png' });
      const at = `${label} ${state} ${screen.width}x${screen.height}`;
      const { box, viewport, buttons, colors } = measured;
      expect.soft(box.left, at).toBeGreaterThanOrEqual(7.5);
      expect.soft(viewport.width - box.right, at).toBeGreaterThanOrEqual(7.5);
      expect.soft(box.top, at).toBeGreaterThanOrEqual(7.5);
      expect.soft(viewport.height - box.bottom, at).toBeGreaterThanOrEqual(7.5);
      // It covers nothing at the usual text size, nor with large text where it fits beside or above the
      // pads. Where large text leaves no such room
      // (the indicator is wider than the column and taller than the space above), it may reach over
      // the pads and chains nearest the corner, never over any other control.
      if (!largeText || box.right - box.left <= measured.room.beside || box.bottom - box.top <= measured.room.above) {
        expect.soft(measured.overlaps, `${at} covers nothing (box ${JSON.stringify(box)}, pads ${JSON.stringify(measured.group)}, viewport ${JSON.stringify(viewport)})`).toEqual([]);
      } else {
        expect.soft(measured.overlaps.filter(name => !/^\d+,\d+$|^Chain \d+$/.test(name)), `${at} covers only pads and chains`).toEqual([]);
      }
      expect.soft(measured.pageOverflow, `${at} sideways overflow`).toBe(false);
      expect.soft(shown, `${at} words on screen`).toEqual(pending ? [] : [copy.failed, copy.retry]);
      const { parts } = measured;
      if (parts && parts.close.top < parts.line.top) {
        // Stacked, Try again's filled part lines up with the icon and the line, and keeps the same 12 px
        // (at the usual text size) from the bottom edge as they keep from the left.
        expect.soft(Math.abs(parts.retryFill.left - parts.icon.left), `${at} Try again lines up with the icon`).toBeLessThanOrEqual(1);
        expect.soft(box.bottom - parts.borderBottom - parts.retryFill.bottom, `${at} Try again's gap to the bottom edge`)
          .toBeGreaterThanOrEqual(parts.icon.left - box.left - parts.borderBottom - 0.5);
      }
      for (const button of buttons) {
        expect.soft(button.height, `${at} button height`).toBeGreaterThanOrEqual(44);
        expect.soft(button.width, `${at} button width`).toBeGreaterThanOrEqual(44);
        expect.soft(button.overflows, `${at} button text overflow`).toBe(false);
        expect.soft(button.top >= box.top && button.bottom <= box.bottom + 0.5 && button.left >= box.left - 0.5 && button.right <= box.right + 0.5, `${at} button inside`).toBe(true);
      }
      const back = over(colors.background, colors.page);
      expect.soft(contrast(colors.close, back), `${at} close contrast`).toBeGreaterThanOrEqual(3);
      if (colors.line) expect.soft(contrast(colors.line, back), `${at} line contrast`).toBeGreaterThanOrEqual(4.5);
      if (colors.retry) expect.soft(contrast(colors.retry.text, colors.retry.background), `${at} Try again contrast`).toBeGreaterThanOrEqual(4.5);
      expect.soft(colors.focusRing, `${at} focus ring shown`).not.toBeNull();
      if (colors.focusRing) expect.soft(contrast(colors.focusRing, back), `${at} focus ring contrast`).toBeGreaterThanOrEqual(3);
    }
  }
  await info.attach(`notice-layout-${label}.json`, { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  return results;
}

const startName = { 'ko-KR': '연주 모드: 자동', 'en-US': 'Play mode: Auto' };

/** Doubles the root text size the way each engine allows: Chromium's own font setting, else a style. */
async function doubleText(page: Page, browserName: string) {
  if (browserName === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
  } else {
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.textContent = 'html { font-size: 200% !important; }';
      document.head.append(style);
    }));
  }
}

for (const locale of ['ko-KR', 'en-US'] as const) {
  for (const large of [false, true]) {
    test.describe(`notice layout ${locale}${large ? ' doubled text' : ''}`, () => {
      test.use({ locale });
      test('fits each screen in every state', async ({ page, browserName }, info) => {
        test.setTimeout(240_000);
        if (large) await doubleText(page, browserName);
        await page.setViewportSize({ width: 844, height: 390 });
        await openWithStoppedOutput(page, 'hold');
        await checkNoticeLayout(page, info, { label: `${locale}-${large ? 200 : 100}`, locale, largeText: large });
      });
    });
  }
}

// A saved theme, the most chains a pack may have (24; the format refuses 32) and a title longer than any screen line, in Korean with doubled text.
test.describe('notice layout over a themed 24-chain pack with a long title', () => {
  test.use({ locale: 'ko-KR' });
  test('fits each screen in every state', async ({ page, browserName }, info) => {
    test.setTimeout(240_000);
    await doubleText(page, browserName);
    await page.setViewportSize({ width: 844, height: 390 });
    const title = '아주 긴 제목의 연주 팩 '.repeat(8) + 'A very long pack title that wraps on every screen';
    await openWithStoppedOutput(page, 'hold', async page => {
      await page.locator('input[type=file][accept=".zip"]').setInputFiles(await themeFile('Notice theme'));
      await expect.poll(() => themeSetting(page), { timeout: stateTimeout }).toMatch(/.+/);
    }, { info: `title=${title}\nproducerName=UniPad Tests\nbuttonX=8\nbuttonY=8\nchain=24\nsquareButton=true\n` });
    await expect(page).toHaveTitle(new RegExp(`^${title.slice(0, 20)}`));
    await checkNoticeLayout(page, info, { label: 'theme-24chains-long-title-ko-200', locale: 'ko-KR', largeText: true });
  });
});

// The browser's own zoom (Chrome's page zoom, set through an extension), not an emulated screen.
test.describe('notice layout at 200% browser zoom', () => {
  for (const locale of ['ko-KR', 'en-US'] as const) {
    test(`fits each screen in every state, ${locale}`, async ({ browserName }, info) => {
      test.skip(browserName !== 'chromium', 'only Chromium can set its page zoom from a test');
      test.setTimeout(300_000);
      const extension = info.outputPath('zoom-extension');
      await mkdir(extension, { recursive: true });
      await writeFile(path.join(extension, 'manifest.json'), JSON.stringify({
        manifest_version: 3, name: 'Zoom', version: '1', permissions: ['tabs'], background: { service_worker: 'worker.js' },
      }));
      await writeFile(path.join(extension, 'worker.js'), '');
      const context = await chromium.launchPersistentContext(info.outputPath('profile'), {
        channel: 'chromium', headless: true, locale, baseURL: process.env.E2E_SERVER_URL,
        viewport: { width: 844, height: 390 },
        args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
      });
      try {
        const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
        const page = context.pages()[0] ?? await context.newPage();
        await installBrowserProbe(page);
        await openWithStoppedOutput(page, 'hold');
        await worker.evaluate(async () => {
          type Tabs = { query(filter: object): Promise<{ id?: number }[]>; setZoom(tab: number, factor: number): Promise<void> };
          const { tabs } = (globalThis as unknown as { chrome: { tabs: Tabs } }).chrome;
          const [tab] = await tabs.query({});
          await tabs.setZoom(tab.id!, 2);
        });
        await expect.poll(() => page.evaluate(() => ({ width: innerWidth, ratio: devicePixelRatio }))).toEqual({ width: 422, ratio: 2 });
        const results = await checkNoticeLayout(page, info, { label: `${locale}-zoom-200`, locale, largeText: true });
        for (const { screen, viewport } of results) expect(viewport.width, 'the zoom halves the page width').toBe(Math.floor(screen.width / 2));
      } finally {
        await context.close();
      }
    });
  }
});
