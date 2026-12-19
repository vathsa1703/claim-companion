/** A small in-memory store: entries disappear after `ttlMs`, and the oldest goes first when it is full. */
export class Memo {
  #entries = new Map();

  constructor({ max, ttlMs }) {
    this.max = max;
    this.ttlMs = ttlMs;
  }

  get(key) {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    if (entry.until > Date.now()) return entry.value;
    this.#entries.delete(key);
    return undefined;
  }

  set(key, value) {
    this.prune();
    this.#entries.delete(key);
    if (this.#entries.size >= this.max) this.#entries.delete(this.#entries.keys().next().value);
    this.#entries.set(key, { value, until: Date.now() + this.ttlMs });
  }

  delete(key) {
    this.#entries.delete(key);
  }

  clear() {
    this.#entries.clear();
  }

  prune() {
    for (const [key, entry] of this.#entries) if (entry.until <= Date.now()) this.#entries.delete(key);
  }
}
