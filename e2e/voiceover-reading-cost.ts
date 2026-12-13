/**
 * What each part of a reading test cost, and where it stood when it stopped. A test that runs out of
 * time keeps running in the background while the runner tears VoiceOver down, so the error that
 * follows says only that VoiceOver stopped: this record, attached before that teardown, says which
 * state and which part of it was running when the time ran out.
 */

export interface StepCost {
  ms: number;
  /** The reader gave no text for the item. */
  empty: boolean;
  /** Calls to VoiceOver the step made, when the reader counts them. */
  calls?: number;
}

/** What one reader step found, and how many calls to VoiceOver it took. */
export interface ReaderStep {
  item: string;
  calls?: number;
}

export interface PartCost {
  state: string;
  part: string;
  ms: number;
  steps?: StepCost[];
}

export interface CurrentPart {
  state: string;
  part: string;
  /** Steps finished in this part, for a walk. */
  step?: number;
  steps?: number;
  /** Since the reading began. */
  startedMs: number;
  error?: string;
}

export interface ReadingCostRecord {
  totalMs: number;
  parts: PartCost[];
  /** The part that had not finished; absent once every part has. */
  current?: CurrentPart;
  /** Time per kind of part across states, with the walk's step count and empty items. */
  byPart: Record<string, { ms: number; count: number; steps?: number; emptySteps?: number; emptyMs?: number; calls?: number }>;
}

export class ReadingCost {
  readonly parts: PartCost[] = [];
  current: CurrentPart | undefined;
  readonly #started: number;
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
    this.#started = now();
  }

  /** Runs one part of a state and records its time; a failure leaves it as the current part. */
  async time<T>(state: string, part: string, run: () => Promise<T>): Promise<T> {
    const started = this.#begin(state, part);
    const value = await this.#run(run);
    this.parts.push({ state, part, ms: this.#now() - started });
    this.current = undefined;
    return value;
  }

  /** Takes `count` reader steps and records each one's time and whether it was empty. */
  async walk(state: string, part: string, count: number, step: () => Promise<ReaderStep>): Promise<string[]> {
    const started = this.#begin(state, part, count);
    const items: string[] = [];
    const steps: StepCost[] = [];
    for (let index = 0; index < count; index++) {
      const at = this.#now();
      const { item, calls } = await this.#run(step);
      steps.push({ ms: this.#now() - at, empty: !item, ...(calls === undefined ? {} : { calls }) });
      items.push(item);
      this.current!.step = index + 1;
    }
    this.parts.push({ state, part, ms: this.#now() - started, steps });
    this.current = undefined;
    return items;
  }

  record(): ReadingCostRecord {
    const byPart: ReadingCostRecord['byPart'] = {};
    for (const { part, ms, steps } of this.parts) {
      const sum = byPart[part] ??= { ms: 0, count: 0 };
      sum.ms += ms;
      sum.count++;
      if (steps) {
        sum.steps = (sum.steps ?? 0) + steps.length;
        sum.emptySteps = (sum.emptySteps ?? 0) + steps.filter(s => s.empty).length;
        sum.emptyMs = (sum.emptyMs ?? 0) + steps.filter(s => s.empty).reduce((total, s) => total + s.ms, 0);
        if (steps.some(s => s.calls !== undefined)) sum.calls = (sum.calls ?? 0) + steps.reduce((total, s) => total + (s.calls ?? 0), 0);
      }
    }
    return {
      totalMs: this.#now() - this.#started,
      parts: this.parts.map(part => ({ ...part, steps: part.steps?.map(step => ({ ...step })) })),
      ...(this.current ? { current: { ...this.current } } : {}),
      byPart,
    };
  }

  #begin(state: string, part: string, steps?: number) {
    const started = this.#now();
    this.current = { state, part, startedMs: started - this.#started, ...(steps === undefined ? {} : { step: 0, steps }) };
    return started;
  }

  async #run<T>(run: () => Promise<T>): Promise<T> {
    const current = this.current;
    try {
      return await run();
    } catch (error) {
      if (current) current.error = String(error);
      throw error;
    }
  }
}

/** VoiceOver's text as Guidepup cleans it (0.40.0): no "missing value", one space between words. */
export function cleanReaderText(text: string) {
  return text.trim().replace(/^missing value$/, '').replaceAll('@VOModifier()', 'Control-Option').replace(/\s\s+/g, ' ');
}

/** Moves the cursor, then reads the item under it and VoiceOver's last phrase. */
export interface StepReads {
  move(): Promise<void>;
  readItem(): Promise<string>;
  readPhrase(): Promise<string>;
  wait(ms: number): Promise<unknown>;
}

/**
 * One reader step as Guidepup takes it (the move, then the item under the cursor and, 50 ms later,
 * VoiceOver's last phrase, read side by side), except for how long an empty item is read again.
 * Guidepup reads it ten times. Firefox gives the play mode toggles no item text at all, and on the
 * hosted Mac each of those reads took about 0.7 s: three empty items each way made the five states'
 * walks take 206 of the test's 300 s. Leaving a toggle, the next item's text came on the second or
 * third read, within 1.8 s of the move. So an empty item is read again until it has text, or until it
 * has been read `minReads` times over at least `minMs`, and never more than Guidepup's ten times.
 * A failed read counts as an empty one, as in Guidepup.
 */
export async function readerStep(reads: StepReads, { minReads = 3, minMs = 2500, maxReads = 10, gapMs = 50, now = Date.now } = {}) {
  await reads.move();
  const moved = now();
  let calls = 1;
  const read = async (from: () => Promise<string>) => {
    calls++;
    return cleanReaderText(await from().catch(() => ''));
  };
  const item = async () => {
    for (let attempt = 1; ; attempt++) {
      const text = await read(reads.readItem);
      if (text || attempt >= maxReads || (attempt >= minReads && now() - moved >= minMs)) return text;
      await reads.wait(gapMs);
    }
  };
  const phrase = async () => {
    await reads.wait(gapMs);
    return read(reads.readPhrase);
  };
  const [text, said] = await Promise.all([item(), phrase()]);
  return { item: text, phrase: said, calls };
}
