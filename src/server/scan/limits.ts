/**
 * In-memory abuse limits for hosted mode. Process-local by design: the hosted scanner runs
 * as one small instance, and nothing here needs to survive a restart.
 */

const MAX_KEYS = 20_000;

/** Sliding-window limiter: at most `limit` hits per `windowMs` for each key. */
export class SlidingWindowLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Records a hit if allowed. Returns 0 when allowed, otherwise seconds until a slot frees up. */
  take(key: string, now = Date.now()): number {
    const since = now - this.windowMs;
    const list = (this.hits.get(key) ?? []).filter((t) => t > since);
    if (list.length >= this.limit) {
      this.hits.set(key, list);
      return Math.max(1, Math.ceil((list[0] + this.windowMs - now) / 1000));
    }
    list.push(now);
    // Re-insert so Map order tracks recency; the oldest keys are evicted first.
    this.hits.delete(key);
    this.hits.set(key, list);
    if (this.hits.size > MAX_KEYS) this.prune(now);
    return 0;
  }

  private prune(now: number) {
    const since = now - this.windowMs;
    for (const [k, list] of this.hits) {
      if (list[list.length - 1] <= since) this.hits.delete(k);
    }
    // Still too many live keys (a flood of distinct addresses): drop the least recent.
    for (const k of this.hits.keys()) {
      if (this.hits.size <= MAX_KEYS) break;
      this.hits.delete(k);
    }
  }
}

/**
 * Counting semaphore with a short, bounded queue. `acquire` resolves to a release function,
 * or to null when the queue is full, the wait timed out, or the caller went away.
 */
export class ScanSlots {
  private running = 0;
  private queue: Array<() => void> = [];

  constructor(
    private readonly max: number,
    private readonly maxQueued: number,
  ) {}

  get queued() {
    return this.queue.length;
  }

  /** True when a new caller would have to wait. */
  get full() {
    return this.running >= this.max;
  }

  /** Can a new caller at least join the queue? */
  get accepting() {
    return this.running < this.max || this.queue.length < this.maxQueued;
  }

  acquire(waitMs: number, signal: AbortSignal): Promise<(() => void) | null> {
    if (signal.aborted) return Promise.resolve(null);
    if (this.running < this.max) {
      this.running++;
      return Promise.resolve(this.releaser());
    }
    if (this.queue.length >= this.maxQueued) return Promise.resolve(null);

    return new Promise((resolve) => {
      const grant = () => {
        cleanup();
        // The slot is handed over directly by the releasing caller; `running` stays the same.
        resolve(this.releaser());
      };
      const giveUp = () => {
        cleanup();
        resolve(null);
      };
      const timer = setTimeout(giveUp, waitMs);
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", giveUp);
        const i = this.queue.indexOf(grant);
        if (i >= 0) this.queue.splice(i, 1);
      };
      signal.addEventListener("abort", giveUp, { once: true });
      this.queue.push(grant);
    });
  }

  private releaser() {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.queue.shift();
      if (next) next();
      else this.running--;
    };
  }
}
