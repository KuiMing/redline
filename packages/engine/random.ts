/** One independent stream per room. Replays can supply the original draws. */
export interface RandomSource {
  shuffle<T>(values: T[]): void;
  sample<T>(values: T[], count: number): T[];
  choice<T>(values: T[]): T;
  randrange(limit: number): number;
}

export class GameRandom implements RandomSource {
  state: number;
  constructor(seed = crypto.getRandomValues(new Uint32Array(1))[0]) {
    this.state = seed;
  }

  randrange(limit: number): number {
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError("Empty draw");
    // Mulberry32. Only the internal game snapshot holds the stream position.
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let n = Math.imul(this.state ^ (this.state >>> 15), 1 | this.state);
    n ^= n + Math.imul(n ^ (n >>> 7), 61 | n);
    return Math.floor((((n ^ (n >>> 14)) >>> 0) / 4294967296) * limit);
  }

  choice<T>(values: T[]): T {
    return values[this.randrange(values.length)];
  }

  shuffle<T>(values: T[]): void {
    for (let i = values.length - 1; i > 0; i--) {
      const j = this.randrange(i + 1);
      [values[i], values[j]] = [values[j], values[i]];
    }
  }

  sample<T>(values: T[], count: number): T[] {
    const copy = values.slice();
    this.shuffle(copy);
    return copy.slice(0, count);
  }
}
