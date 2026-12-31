import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RetryableHttpError,
  createApiMetricsTracker,
  createRateLimiter,
  createSingleflight,
  isRetryableError,
  retryWithBackoff,
  sanitizeCoinSymbol,
} from './guardrails';

test('sanitizeCoinSymbol accepts valid tickers and rejects malformed input', () => {
  assert.equal(sanitizeCoinSymbol('hype'), 'HYPE');
  assert.equal(sanitizeCoinSymbol('  btc '), 'BTC');
  assert.equal(sanitizeCoinSymbol('kPEPE_1'), 'KPEPE_1');

  assert.equal(sanitizeCoinSymbol(''), null);
  assert.equal(sanitizeCoinSymbol('!!!'), null);
  assert.equal(sanitizeCoinSymbol('../etc/passwd'), null);
  assert.equal(sanitizeCoinSymbol('THISCOINNAMEISWAYTOOLONG123'), null);
  assert.equal(sanitizeCoinSymbol(null), null);
});

test('createRateLimiter enforces quota, resets after window, and bounds tracked keys', () => {
  const limiter = createRateLimiter({ windowMs: 10_000, maxRequests: 2, maxTrackedKeys: 3 });
  const t0 = 1_000_000;

  const r1 = limiter.check('ip-1', t0);
  assert.equal(r1.allowed, true);
  assert.equal(r1.remaining, 1);

  const r2 = limiter.check('ip-1', t0 + 100);
  assert.equal(r2.allowed, true);
  assert.equal(r2.remaining, 0);

  const r3 = limiter.check('ip-1', t0 + 200);
  assert.equal(r3.allowed, false);
  assert.equal(r3.remaining, 0);
  assert.ok(r3.retryAfterSec >= 9);

  // Window reset
  const r4 = limiter.check('ip-1', t0 + 10_001);
  assert.equal(r4.allowed, true);
  assert.equal(r4.remaining, 1);

  // Bounded key count
  limiter.check('ip-2', t0 + 10_002);
  limiter.check('ip-3', t0 + 10_003);
  limiter.check('ip-4', t0 + 10_004);
  assert.ok(limiter.size() <= 3);
});

test('createSingleflight coalesces concurrent calls and cleans up after resolution', async () => {
  const sf = createSingleflight();
  let calls = 0;

  const task = () =>
    new Promise<string>((resolve) => {
      calls += 1;
      setTimeout(() => resolve(`result-${calls}`), 15);
    });

  const [a, b, c] = await Promise.all([
    sf.run('overview', task),
    sf.run('overview', task),
    sf.run('overview', task),
  ]);

  assert.equal(calls, 1);
  assert.equal(a, 'result-1');
  assert.equal(b, 'result-1');
  assert.equal(c, 'result-1');
  assert.equal(sf.pendingCount(), 0);

  // Next call after completion runs fresh
  const d = await sf.run('overview', task);
  assert.equal(calls, 2);
  assert.equal(d, 'result-2');
});

test('retryWithBackoff retries transient 429/5xx errors and fails fast on 400', async () => {
  let attempts = 0;
  const delays: number[] = [];

  const recovered = await retryWithBackoff(
    async () => {
      attempts += 1;
      if (attempts < 3) {
        throw new RetryableHttpError('Upstream 503', 503);
      }
      return 'ok';
    },
    {
      maxAttempts: 3,
      baseDelayMs: 100,
      jitterRatio: 0,
      sleep: async (ms) => {
        delays.push(ms);
      },
    },
  );

  assert.equal(recovered, 'ok');
  assert.equal(attempts, 3);
  assert.deepEqual(delays, [100, 200]);

  // Non-retryable 400 fails immediately without sleeping
  let badReqAttempts = 0;
  await assert.rejects(
    () =>
      retryWithBackoff(
        async () => {
          badReqAttempts += 1;
          throw new RetryableHttpError('Bad Request', 400);
        },
        {
          maxAttempts: 3,
          sleep: async () => {
            throw new Error('Should not sleep on 400');
          },
        },
      ),
    /Bad Request/,
  );
  assert.equal(badReqAttempts, 1);
});

test('createApiMetricsTracker computes rolling P50/P95/max latencies and error counters', () => {
  const tracker = createApiMetricsTracker(5);
  tracker.recordRequest(200, 40);
  tracker.recordRequest(200, 80);
  tracker.recordRequest(200, 120);
  tracker.recordRequest(429, 25);
  tracker.recordRequest(502, 500);
  tracker.recordUpstreamRetry();
  tracker.recordUpstreamFallback();

  const snap = tracker.snapshot();
  assert.equal(snap.totalRequests, 5);
  assert.equal(snap.rateLimited429Count, 1);
  assert.equal(snap.error5xxCount, 1);
  assert.equal(snap.upstreamRetries, 1);
  assert.equal(snap.upstreamFallbacks, 1);
  assert.equal(snap.sampleCount, 5);
  assert.equal(snap.p50LatencyMs, 80);
  assert.equal(snap.p95LatencyMs, 500);
  assert.equal(snap.maxLatencyMs, 500);
});


test('isRetryableError retries transport failures but fails fast on programming errors', () => {
  assert.equal(isRetryableError(new RetryableHttpError('HTTP 503', 503)), true);
  assert.equal(isRetryableError(new RetryableHttpError('HTTP 429', 429)), true);
  assert.equal(isRetryableError(new RetryableHttpError('HTTP 400', 400)), false);

  const abort = new Error('aborted');
  abort.name = 'AbortError';
  assert.equal(isRetryableError(abort), true);

  // undici's network failure shape: retryable.
  assert.equal(isRetryableError(new TypeError('fetch failed')), true);

  // A TypeError from our own bug must not be retried three times before surfacing.
  const programming = new TypeError("Cannot read properties of undefined (reading 'px')");
  assert.equal(isRetryableError(programming), false);
});
