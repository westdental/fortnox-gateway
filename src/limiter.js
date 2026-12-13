/**
 * Sliding-window limiter keyed by tenant.
 * Fortnox allows 300 requests per minute per client id and tenant, with a
 * tighter 25 per 5 second burst. We enforce the per-minute budget locally so
 * a noisy bot cannot get the whole client id throttled.
 */
export class SlidingWindowLimiter {
  constructor({ limit, windowMs, now = () => Date.now() }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
    this.hits = new Map();
  }

  tryAcquire(key) {
    const now = this.now();
    const cutoff = now - this.windowMs;
    const hits = (this.hits.get(key) ?? []).filter((ts) => ts > cutoff);

    if (hits.length >= this.limit) {
      const retryAfterMs = Math.max(0, hits[0] + this.windowMs - now);
      this.hits.set(key, hits);
      return { ok: false, retryAfterMs };
    }

    hits.push(now);
    this.hits.set(key, hits);
    return { ok: true, remaining: this.limit - hits.length };
  }
}
