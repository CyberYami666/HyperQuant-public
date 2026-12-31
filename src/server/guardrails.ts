export interface RateLimitConfig {
  windowMs: number;
  maxRequests: number;
  maxTrackedKeys?: number;
}

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSec: number;
}

interface BucketEntry {
  count: number;
  resetAt: number;
}

/**
 * Validates and normalizes a Hyperliquid coin ticker (e.g. "hype" -> "HYPE").
 * Returns null if the symbol is empty, too long, or contains disallowed characters.
 */
export function sanitizeCoinSymbol(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed || trimmed.length > 16) return null;
  if (!/^[A-Z0-9][A-Z0-9_-]{0,15}$/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Bounded in-memory fixed-window rate limiter safe for long-running Node processes.
 * Automatically evicts expired buckets and caps total tracked keys to prevent OOM.
 */
export function createRateLimiter(config: RateLimitConfig) {
  const { windowMs, maxRequests, maxTrackedKeys = 2000 } = config;
  const buckets = new Map<string, BucketEntry>();

  function pruneExpired(now: number) {
    if (buckets.size < maxTrackedKeys) return;
    for (const [k, entry] of buckets.entries()) {
      if (now >= entry.resetAt) {
        buckets.delete(k);
      }
    }
    while (buckets.size >= maxTrackedKeys) {
      const oldestKey = buckets.keys().next().value;
      if (!oldestKey) break;
      buckets.delete(oldestKey);
    }
  }

  return {
    check(key: string, now = Date.now()): RateLimitResult {
      const existing = buckets.get(key);
      if (!existing || now >= existing.resetAt) {
        pruneExpired(now);
        const resetAt = now + windowMs;
        buckets.set(key, { count: 1, resetAt });
        return {
          allowed: true,
          limit: maxRequests,
          remaining: Math.max(0, maxRequests - 1),
          resetAt,
          retryAfterSec: 0,
        };
      }

      if (existing.count >= maxRequests) {
        const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
        return {
          allowed: false,
          limit: maxRequests,
          remaining: 0,
          resetAt: existing.resetAt,
          retryAfterSec,
        };
      }

      existing.count += 1;
      return {
        allowed: true,
        limit: maxRequests,
        remaining: Math.max(0, maxRequests - existing.count),
        resetAt: existing.resetAt,
        retryAfterSec: 0,
      };
    },
    size(): number {
      return buckets.size;
    },
    reset(): void {
      buckets.clear();
    },
  };
}

/**
 * Coalesces concurrent identical async requests so stampeding clients share a single
 * upstream Hyperliquid API call instead of multiplying rate-limit weight.
 */
export function createSingleflight() {
  const inflight = new Map<string, Promise<unknown>>();

  return {
    run<T>(key: string, fn: () => Promise<T>): Promise<T> {
      const existing = inflight.get(key) as Promise<T> | undefined;
      if (existing) return existing;

      const promise = fn().finally(() => {
        inflight.delete(key);
      });
      inflight.set(key, promise);
      return promise;
    },
    pendingCount(): number {
      return inflight.size;
    },
  };
}

export class RetryableHttpError extends Error {
  status: number;
  retryAfterMs?: number;

  constructor(message: string, status: number, retryAfterMs?: number) {
    super(message);
    this.name = 'RetryableHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

export interface RetryBackoffOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  onRetry?: (attempt: number, delayMs: number, error: unknown) => void;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export function isRetryableError(err: unknown): boolean {
  if (err instanceof RetryableHttpError) {
    return err.status === 429 || err.status >= 500;
  }
  if (err instanceof Error) {
    // AbortError is a timeout, so it is transient.
    if (err.name === 'AbortError') return true;
    // undici reports network failures as TypeError("fetch failed"). Any other TypeError is a
    // programming or SDK-validation error: retrying it only delays the real failure.
    if (err.name === 'TypeError' && /fetch failed|terminated|other side closed|network/i.test(err.message)) {
      return true;
    }
    if (/HTTP (429|5\d\d)/.test(err.message)) return true;
    if (/ECONNRESET|ETIMEDOUT|ENOTFOUND|fetch failed/i.test(err.message)) return true;
  }
  return false;
}

/**
 * Retries an async operation with jittered exponential backoff for transient errors
 * (HTTP 429 / 5xx / network timeouts), failing fast on non-retryable 4xx errors.
 */
export async function retryWithBackoff<T>(
  operation: (attempt: number) => Promise<T>,
  options: RetryBackoffOptions = {},
): Promise<T> {
  const {
    maxAttempts = 3,
    baseDelayMs = 200,
    maxDelayMs = 2500,
    jitterRatio = 0.25,
    onRetry,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random = Math.random,
  } = options;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation(attempt);
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || !isRetryableError(err)) {
        throw err;
      }
      const expDelay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      const hintedDelay =
        err instanceof RetryableHttpError && err.retryAfterMs && err.retryAfterMs > 0
          ? Math.min(maxDelayMs, err.retryAfterMs)
          : expDelay;
      const jitter = hintedDelay * jitterRatio * (random() * 2 - 1);
      const delayMs = Math.max(20, Math.round(hintedDelay + jitter));
      onRetry?.(attempt, delayMs, err);
      await sleep(delayMs);
    }
  }
  throw lastError;
}

export interface ApiMetricsSnapshot {
  totalRequests: number;
  error5xxCount: number;
  rateLimited429Count: number;
  upstreamRetries: number;
  upstreamFallbacks: number;
  sampleCount: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  maxLatencyMs: number;
}

/**
 * Bounded ring-buffer telemetry tracker for production SLO monitoring (/api/health).
 */
export function createApiMetricsTracker(windowSize = 250) {
  const latencies: number[] = [];
  let cursor = 0;
  let totalRequests = 0;
  let error5xxCount = 0;
  let rateLimited429Count = 0;
  let upstreamRetries = 0;
  let upstreamFallbacks = 0;

  return {
    recordRequest(statusCode: number, durationMs: number) {
      totalRequests += 1;
      if (statusCode >= 500) error5xxCount += 1;
      if (statusCode === 429) rateLimited429Count += 1;

      const cleanMs = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
      if (latencies.length < windowSize) {
        latencies.push(cleanMs);
      } else {
        latencies[cursor] = cleanMs;
        cursor = (cursor + 1) % windowSize;
      }
    },
    recordUpstreamRetry() {
      upstreamRetries += 1;
    },
    recordUpstreamFallback() {
      upstreamFallbacks += 1;
    },
    snapshot(): ApiMetricsSnapshot {
      if (latencies.length === 0) {
        return {
          totalRequests,
          error5xxCount,
          rateLimited429Count,
          upstreamRetries,
          upstreamFallbacks,
          sampleCount: 0,
          p50LatencyMs: 0,
          p95LatencyMs: 0,
          maxLatencyMs: 0,
        };
      }
      const sorted = [...latencies].sort((a, b) => a - b);
      const pct = (p: number) => {
        const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
        return Math.round(sorted[idx]);
      };
      return {
        totalRequests,
        error5xxCount,
        rateLimited429Count,
        upstreamRetries,
        upstreamFallbacks,
        sampleCount: sorted.length,
        p50LatencyMs: pct(0.5),
        p95LatencyMs: pct(0.95),
        maxLatencyMs: Math.round(sorted[sorted.length - 1]),
      };
    },
  };
}

