import type { Page } from '@playwright/test';
import { expect, expectAudioOutputRunning, stateTimeout } from './browser';
import { openBasicWith } from './basic-pack';

/**
 * Replies to the app's own AudioContext.resume() calls, the request its sound engine makes before a
 * start. 'real' passes them to the browser; the others answer for it: refuse, reply without running,
 * or hold until the test settles them (a held reply that resolves runs the real resume first).
 */
export interface AudioGate {
  mode: 'real' | 'hold' | 'reject' | 'idle';
  /** Resume calls answered by the gate (not 'real'). */
  calls: number;
  held: number;
  /** Delays a held reply before it asks the browser to resume the real output. */
  resumeBarrier: Promise<void> | null;
  /** Completes after the last settled batch has delivered its replies, including real resumes. */
  settled: Promise<void>;
  settle(outcome: 'resolve' | 'reject' | 'idle'): number;
  /**
   * The browser has not started audio on this page yet, as for a pack that opened without a tap:
   * every context reads as suspended until a resume the gate lets run (`real`, or a held reply that
   * resolves) starts it. Headless browsers start audio without a tap, so this stands in for that.
   */
  unstarted: boolean;
  /** Stops the pack's audio output behind the app's back, as a device that went away. */
  dropOutput(): Promise<void>;
}

declare global {
  interface Window { audioGate: AudioGate; noticeAnnouncements: string[]; noticeAnnouncedTexts: string[] }
}

export async function installAudioGate(page: Page) {
  await page.addInitScript(() => {
    const nativeResume = AudioContext.prototype.resume;
    const nativeSuspend = AudioContext.prototype.suspend;
    const held: ((outcome: 'resolve' | 'reject' | 'idle') => Promise<void>)[] = [];
    const outputs: AudioContext[] = [];
    const refused = () => new DOMException('The audio output could not start', 'NotAllowedError');
    const gate: AudioGate = {
      mode: 'real', calls: 0, held: 0, unstarted: false, resumeBarrier: null, settled: Promise.resolve(),
      settle(outcome) {
        const replies = held.splice(0);
        gate.held = 0;
        gate.settled = Promise.all(replies.map(reply => reply(outcome))).then(() => {});
        return replies.length;
      },
      dropOutput: () => nativeSuspend.call(outputs.at(-1)!),
    };
    window.audioGate = gate;
    const nativeState = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'state')!.get!;
    Object.defineProperty(BaseAudioContext.prototype, 'state', {
      configurable: true,
      get(this: BaseAudioContext) {
        const state = nativeState.call(this);
        return gate.unstarted && state === 'running' ? 'suspended' : state;
      },
    });
    const start = (context: AudioContext) => nativeResume.call(context).then(() => { gate.unstarted = false; });
    AudioContext.prototype.resume = function (this: AudioContext) {
      if (gate.mode === 'real') return start(this);
      gate.calls++;
      if (gate.mode === 'reject') return Promise.reject(refused());
      if (gate.mode === 'idle') return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        gate.held++;
        held.push(outcome => {
          if (outcome === 'resolve') {
            const resume = () => start(this).then(resolve, reject);
            return gate.resumeBarrier ? gate.resumeBarrier.then(resume, reject) : resume();
          }
          else if (outcome === 'reject') reject(refused());
          else resolve();
          return Promise.resolve();
        });
      });
    };
    const createGain = AudioContext.prototype.createGain;
    AudioContext.prototype.createGain = function (this: AudioContext) {
      outputs.push(this);
      return createGain.call(this);
    };
  });
}

/** The audio start indicator in the free column right of the pads, under a theme's logo. */
export const notice = (page: Page) => page.locator('[data-audio-start-notice]');

/**
 * Stops the page clock and returns the time it stopped at. The page time is read before the command
 * is sent and keeps running until it lands, so the command aims a second ahead. A command that lands
 * later than that has still stopped the clock: Playwright stops it first and only then refuses to move
 * it back. A second command then moves the stopped clock on, which also replaces the refused time
 * Playwright keeps for a document opened later. It aims a second ahead of the page too: every frame has
 * its own clock and the command reaches them one after another, so a frame such as the one Firebase
 * polls through stops some milliseconds after the page, and one frame past the target refuses the
 * command for all.
 */
export async function freezeClock(page: Page): Promise<number> {
  const aSecondAhead = async () => await page.evaluate(() => Date.now()) + 1000;
  try {
    await page.clock.pauseAt(await aSecondAhead());
  } catch (error) {
    if (!(error instanceof Error && error.message.includes('Cannot fast-forward to the past'))) throw error;
    await page.clock.pauseAt(await aSecondAhead());
  }
  return page.evaluate(() => Date.now());
}

/**
 * Opens basic.uni, lets its audio output run, then stops the output from outside the app, which
 * interrupts playback; from then on every resume is answered by the gate as `gateMode`. Returns the
 * time the page clock stopped at.
 */
export async function openWithStoppedOutput(page: Page, gateMode: AudioGate['mode'], before?: (page: Page) => Promise<void>, files: Record<string, string | Uint8Array> = {}) {
  await installAudioGate(page);
  await page.clock.install();
  await openBasicWith(page, files);
  await expectAudioOutputRunning(page);
  await before?.(page);
  await page.evaluate(m => { window.audioGate.mode = m; }, gateMode);
  await page.evaluate(() => window.audioGate.dropOutput());
  await expect.poll(() => page.evaluate(() => window.browserProbe.audio.outputState()), { timeout: stateTimeout }).toBe('suspended');
  return freezeClock(page);
}

/**
 * Records each text the indicator puts in its status line, in order: what the page asks a screen
 * reader to announce (the indicator's visible line is hidden from readers). The words are kept without the
 * trailing no-break space that sets a repeat apart; `noticeAnnouncedTexts` keeps them as put.
 */
export async function recordNoticeAnnouncements(page: Page) {
  await page.addInitScript(() => {
    window.noticeAnnouncements = [];
    window.noticeAnnouncedTexts = [];
    let last = '';
    new MutationObserver(() => {
      const status = document.querySelector('[data-audio-start-notice] [role=status]');
      const text = status?.textContent ?? '';
      if (text && text !== last) {
        window.noticeAnnouncements.push(text.trim());
        window.noticeAnnouncedTexts.push(text);
      }
      last = text;
    }).observe(document, { subtree: true, childList: true, characterData: true });
  });
}

export const noticeAnnouncements = (page: Page) => page.evaluate(() => window.noticeAnnouncements);
export const noticeAnnouncedTexts = (page: Page) => page.evaluate(() => window.noticeAnnouncedTexts);
