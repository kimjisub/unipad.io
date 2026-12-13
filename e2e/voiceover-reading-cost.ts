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
  byPart: Record<string, { ms: number; count: number; steps?: number; emptySteps?: number; emptyMs?: number }>;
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
  async walk(state: string, part: string, count: number, step: () => Promise<string>): Promise<string[]> {
    const started = this.#begin(state, part, count);
    const items: string[] = [];
    const steps: StepCost[] = [];
    for (let index = 0; index < count; index++) {
      const at = this.#now();
      const item = await this.#run(step);
      steps.push({ ms: this.#now() - at, empty: !item });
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
