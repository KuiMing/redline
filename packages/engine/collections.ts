/** Variable fields in card effects, pending choices and their continuations. */
export type Data = Record<string, any>;

export function isRecord(value: unknown): value is Data {
  return value != null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

export function size(items: any): number {
  if (items instanceof Set) return items.size;
  if (typeof items === "string" || Array.isArray(items)) return items.length;
  return Object.keys(items).length;
}

// Empty card lists, sets and option dictionaries do not enable a rule.
export function present(value: unknown): boolean {
  if (!value) return false;
  if (typeof value !== "object") return true;
  if (Array.isArray(value)) return value.length > 0;
  if (value instanceof Set) return value.size > 0;
  if (!isRecord(value)) return true;
  for (const key in value) if (Object.hasOwn(value, key)) return true;
  return false;
}

export function listOf(source: any): any[] {
  return isRecord(source) ? Object.keys(source) : Array.from(source);
}

export function entries(record: Data): [string, any][] {
  return Object.entries(record);
}

export function indexed(values: any[]): [number, any][] {
  return Array.from(values.entries());
}

export function lookup(record: Data, key: any, fallback: any = null): any {
  return Object.hasOwn(record, key) ? record[key] : fallback;
}

export function takeField(record: Data, key: string, fallback: any): any {
  const result = lookup(record, key, fallback);
  delete record[key];
  return result;
}

export function comparePair(a: any[], b: any[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return a.length - b.length;
}

export function contains(collection: any, key: any): boolean {
  if (collection instanceof Set) {
    if (Array.isArray(key)) {
      for (const item of collection) if (Array.isArray(item) && !comparePair(item, key)) return true;
      return false;
    }
    return collection.has(key);
  }
  if (typeof collection === "string" || Array.isArray(collection)) return collection.includes(key);
  return Object.hasOwn(collection, key);
}

export function intersection(a: Set<any>, b: Set<any>) {
  return new Set([...a].filter((item) => b.has(item)));
}

export function removeItem<T>(list: T[], item: T) {
  const i = list.indexOf(item);
  if (i < 0) throw new Error("Item not in list");
  list.splice(i, 1);
}

export function sum(numbers: number[]): number {
  return numbers.reduce((a, b) => a + b, 0);
}

export function range(start: number, stop?: number, step = 1): number[] {
  if (stop === undefined) {
    stop = start;
    start = 0;
  }
  return Array.from({ length: Math.ceil((stop - start) / step) }, (_, i) => start + i * step);
}

export function zip(left: any[], right: any[]): [any, any][] {
  return left.slice(0, right.length).map((x, i) => [x, right[i]]);
}

export function integer(value: unknown): number {
  const result = Number(value);
  if (!Number.isFinite(result)) throw new TypeError("Invalid number");
  return Math.trunc(result);
}
