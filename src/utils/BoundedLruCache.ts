/**
 * Small insertion-order bounded LRU cache backed by a `Map`.
 *
 * `get()` promotes hits to most-recently-used; `peek()` reads without changing
 * eviction order; `set()` promotes and evicts oldest keys past `maxEntries`.
 */
export class BoundedLruCache<K, V> {
  private readonly entries = new Map<K, V>();

  constructor(private readonly maxEntries: number) {}

  get size(): number {
    return this.entries.size;
  }

  has(key: K): boolean {
    return this.entries.has(key);
  }

  /** Reads `key` without promoting it in LRU order. */
  peek(key: K): V | undefined {
    return this.entries.get(key);
  }

  /** Reads `key` and promotes it to most-recently-used on hit. */
  get(key: K): V | undefined {
    if (!this.entries.has(key)) {
      return undefined;
    }
    const value = this.entries.get(key) as V;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  /** Inserts or updates `key` as most-recently-used, evicting oldest entries past `maxEntries`. */
  set(key: K, value: V): void {
    if (this.maxEntries <= 0) {
      return;
    }
    this.entries.delete(key);
    this.entries.set(key, value);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) {
        break;
      }
      this.entries.delete(oldest.value);
    }
  }

  delete(key: K): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}
