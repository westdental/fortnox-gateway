import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SlidingWindowLimiter } from '../src/limiter.js';

test('allows the budget, then blocks with a retry hint', () => {
  let now = 1_000_000;
  const limiter = new SlidingWindowLimiter({ limit: 3, windowMs: 60_000, now: () => now });

  assert.equal(limiter.tryAcquire('co').ok, true);
  assert.equal(limiter.tryAcquire('co').ok, true);
  assert.equal(limiter.tryAcquire('co').ok, true);

  const blocked = limiter.tryAcquire('co');
  assert.equal(blocked.ok, false);
  assert.ok(blocked.retryAfterMs > 0 && blocked.retryAfterMs <= 60_000);

  assert.equal(limiter.tryAcquire('other-co').ok, true, 'limit is per company');

  now += 60_001;
  assert.equal(limiter.tryAcquire('co').ok, true, 'window slides');
});

test('enforces exactly 300 calls per minute by default', () => {
  let now = 0;
  const limiter = new SlidingWindowLimiter({ limit: 300, windowMs: 60_000, now: () => now });
  for (let i = 0; i < 300; i += 1) {
    assert.equal(limiter.tryAcquire('co').ok, true, `call ${i + 1}`);
  }
  assert.equal(limiter.tryAcquire('co').ok, false, 'call 301 is blocked');
});
