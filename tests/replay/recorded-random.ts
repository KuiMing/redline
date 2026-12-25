import { readFileSync } from "node:fs";
import type { RandomSource } from "../../packages/engine/random.ts";

type Operation = "shuffle" | "sample" | "choice" | "randrange";
type Decision = [Operation, number, number[]];
const recordings: Record<string, Decision[]> = JSON.parse(
  readFileSync(new URL("./random.json", import.meta.url), "utf8"),
);

export class RecordedRandom implements RandomSource {
  private readonly calls: Decision[];
  private cursor = 0;

  constructor(scenario: string) {
    this.calls = recordings[scenario];
  }

  private take(op: Operation, size: number, count: number): number[] {
    const call = this.calls[this.cursor++];
    const label = `random call ${this.cursor}: ${op}(${size}) requesting ${count} indices`;
    if (!call || call[0] !== op || call[1] !== size || call[2].length !== count) {
      throw new Error(`${label}; recorded ${JSON.stringify(call) ?? "end of recording"}`);
    }
    const indices = call[2];
    if (new Set(indices).size !== count || indices.some((i) => !Number.isInteger(i) || i < 0 || i >= size)) {
      throw new Error(`${label}; invalid recorded indices: ${indices}`);
    }
    return indices;
  }

  shuffle<T>(values: T[]): void {
    const order = this.take("shuffle", values.length, values.length);
    const original = values.slice();
    for (const [i, index] of order.entries()) values[i] = original[index];
  }

  sample<T>(values: T[], count: number): T[] {
    return this.take("sample", values.length, count).map((i) => values[i]);
  }

  choice<T>(values: T[]): T {
    return values[this.take("choice", values.length, 1)[0]];
  }

  randrange(limit: number): number {
    return this.take("randrange", limit, 1)[0];
  }

  assertConsumed(): void {
    if (this.cursor !== this.calls.length) {
      throw new Error(`Consumed ${this.cursor} of ${this.calls.length} recorded random calls`);
    }
  }
}
