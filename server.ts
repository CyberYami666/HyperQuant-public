import 'dotenv/config';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { createServer as createViteServer } from 'vite';
import {
  buildDeterministicAssetHistory,
  buildDeterministicAssetHistoryForRange,
  FALLBACK_HLP_VAULT,
  FALLBACK_OVERVIEW,
} from './src/quant/fallbackData';
import {
  calcBreakevenDays,
  calcFundingApr,
  calcSpotPerpRoundTripBps,
} from './src/quant/engine';
import type {
  AssetHistoryResponse,
  DataSource,
  HistoricalFundingRangeResponse,
  HlpVaultSummary,
  HourlyCandle,
  HourlyFundingPoint,
  HyperliquidNetwork,
  OrderBookLevel,
  OverviewResponse,
  PerpMarket,
  SpotCarryPair,
} from './src/quant/types';
import { HttpTransport, InfoClient, ExchangeClient, ExplorerClient } from '@nktkas/hyperliquid';
import { privateKeyToAccount } from 'viem/accounts';
import {
  RetryableHttpError,
  createApiMetricsTracker,
  createRateLimiter,
  createSingleflight,
  retryWithBackoff,
  sanitizeCoinSymbol,
} from './src/server/guardrails';
import { buildTestnetProbeMarket, formatHyperliquidPrice } from './src/server/testnetProbe';
import { createTradingAuth, readBearerToken, tokensMatch } from './src/server/tradingAuth';
import {
  computeSafeSmokeOrderSpec,
  isUnifiedAccountMode,
  maskEthAddress,
  normalizeEthAddress,
  normalizePrivateKeyHex,
  summarizeAccountLedgerUpdates,
  summarizeHyperCoreBridgeRejections,
  type TestnetAccountSnapshot,
  type TestnetSmokeReport,
} from './src/server/testnetSmoke';
import {
  DEFAULT_CONTROLLED_LEVERAGE,
  MAX_PAIR_LEG_NOTIONAL_USD,
  MAX_SINGLE_LEG_NOTIONAL_USD,
  buildDeltaNeutralFundingPair,
  buildSafeAloSpreadQuotes,
  clampControlledLeverage,
  mapWithConcurrency,
  planInventoryAwareAloAction,
  rankTestnetArbitrageOpportunities,
  selectDynamicArbScanCoins,
  summarizeArbitragePerformance,
  type TestnetArbCandidateInput,
} from './src/server/testnetArb';
import {
  DEFAULT_AUTO_ARB_CONFIG,
  appendAutoArbLog,
  computeAutoArbCooldownMs,
  sanitizeAutoArbConfig,
  selectAutoArbAction,
  selectStaleFlatOrdersToCancel,
  shouldKeepExistingAloQuotes,
  type AutoArbConfig,
  type AutoArbLogEntry,
} from './src/server/testnetAutoArb';
import {
  loadTestnetAutoArbBootPolicy,
  saveTestnetAutoArbState,
} from './src/server/autoArbStateStore';
import {
  normalizeHyperliquidPositionSnapshot,
  type PositionNetwork,
} from './src/quant/positionStatus';
import {
  normalizeAccountHistorySnapshot,
  type AccountHistoryNetwork,
  type AccountHistoryResponse,
} from './src/quant/accountHistory';
import { runDeepOpportunityEvaluation } from './src/quant/deepEvaluation';
import { createNotificationService } from './src/server/notifications';
import { writeTradingAuditEvent } from './src/server/tradingAudit';
import { resolveServerPort } from './src/server/serverPort';

const HYPERLIQUID_BRIDGE_SYSTEM_ADDRESS = '0x2000000000000000000000000000000000000000';
const HYPERLIQUID_CORE_DEPOSIT_WALLET = '0x0b80659a4076e9e93c7dbe0f10675a16a3e5c206';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info';
const HYPERLIQUID_TESTNET_INFO_URL = 'https://api.hyperliquid-testnet.xyz/info';
const HLP_VAULT_ADDRESS = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';
const CACHE_TTL_MS = 30_000;
const HISTORICAL_RANGE_CACHE_TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 64;

const overviewCache = new Map<HyperliquidNetwork, { data: OverviewResponse; expiresAt: number }>();
const assetCache = new Map<string, { data: AssetHistoryResponse; expiresAt: number }>();
const historicalRangeCache = new Map<
  string,
  { data: HistoricalFundingRangeResponse; expiresAt: number }
>();
const testnetScanCache = new Map<string, { data: unknown; expiresAt: number }>();
const testnetAccountCache = new Map<string, { data: TestnetAccountSnapshot; expiresAt: number }>();

function parseNetwork(raw: unknown, fallback: HyperliquidNetwork): HyperliquidNetwork {
  if (typeof raw !== 'string') return fallback;
  const clean = raw.trim().toLowerCase();
  if (clean === 'mainnet' || clean === 'testnet') return clean;
  return fallback;
}

function infoUrlForNetwork(network: HyperliquidNetwork): string {
  return network === 'testnet' ? HYPERLIQUID_TESTNET_INFO_URL : HYPERLIQUID_INFO_URL;
}

function dataSourceForNetwork(network: HyperliquidNetwork): DataSource {
  return network === 'testnet' ? 'hyperliquid_testnet' : 'hyperliquid_mainnet';
}

function networkLabel(network: HyperliquidNetwork): string {
  return network === 'mainnet' ? 'Mainnet' : 'Testnet';
}

function isMainnetTradingAllowed(): boolean {
  return process.env.ALLOW_MAINNET_TRADING?.trim().toLowerCase() === 'true';
}

const positionsCache = new Map<
  string,
  { data: ReturnType<typeof normalizeHyperliquidPositionSnapshot>; expiresAt: number }
>();
const accountHistoryCache = new Map<
  string,
  { data: AccountHistoryResponse; expiresAt: number }
>();
const singleflight = createSingleflight();
const apiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 120 });
const aiRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 12 });
const apiMetrics = createApiMetricsTracker(250);
const notificationService = createNotificationService({
  getWebhookUrl: () => process.env.ALERT_WEBHOOK_URL ?? '',
  getTelegramChatId: () => process.env.ALERT_TELEGRAM_CHAT_ID ?? '',
});

function getClientIp(req: express.Request): string {
  // Never read X-Forwarded-For directly: it is client-controlled unless a proxy overwrites it.
  // Express resolves req.ip using the declared trust-proxy hop count (TRUST_PROXY_HOPS, default 0),
  // so a deployment that is not behind a proxy cannot be bypassed by spoofing headers.
  return req.ip || req.socket.remoteAddress || 'unknown';
}

const TRADING_API_TOKEN = process.env.TRADING_API_TOKEN?.trim() ?? '';
const TRUST_PROXY_ENABLED = (() => {
  const hops = Number(process.env.TRUST_PROXY_HOPS ?? '0');
  return Number.isInteger(hops) && hops > 0;
})();
const requireTradingAuth = createTradingAuth(TRADING_API_TOKEN, {
  trustProxy: TRUST_PROXY_ENABLED,
});

function parseFiniteParam(raw: unknown, fallback: number): number {
  if (raw === null || raw === undefined || typeof raw === 'boolean') return fallback;
  if (typeof raw === 'string' && raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function invalidateTradingCaches(network: HyperliquidNetwork) {
  const prefix = `${network}:`;
  for (const key of Array.from(positionsCache.keys())) {
    if (key.startsWith(prefix)) positionsCache.delete(key);
  }
  for (const key of Array.from(accountHistoryCache.keys())) {
    if (key.startsWith(prefix)) accountHistoryCache.delete(key);
  }
  for (const key of Array.from(testnetScanCache.keys())) {
    if (key.startsWith(prefix)) testnetScanCache.delete(key);
  }
  for (const key of Array.from(testnetAccountCache.keys())) {
    if (key.startsWith(prefix)) testnetAccountCache.delete(key);
  }
}

async function submitOrderSafe(
  exchange: ExchangeClient,
  payload: Parameters<ExchangeClient['order']>[0],
): Promise<unknown> {
  try {
    const res = await exchange.order(payload);
    return res?.response?.data?.statuses?.[0] ?? null;
  } catch (err) {
    const maybeResp = (err as { response?: { response?: { data?: { statuses?: unknown[] } } } })
      ?.response?.response?.data?.statuses?.[0];
    if (maybeResp !== undefined) return maybeResp;
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function cancelOrdersResilient(
  exchange: ExchangeClient,
  cancels: Array<{ a: number; o: number }>,
): Promise<{ canceledCount: number; errors: string[] }> {
  if (cancels.length === 0) return { canceledCount: 0, errors: [] };
  try {
    await exchange.cancel({ cancels });
    return { canceledCount: cancels.length, errors: [] };
  } catch {
    // Bulk cancel throws ApiRequestError if even one order already filled; fall back one-by-one.
    let canceledCount = 0;
    const errors: string[] = [];
    for (const item of cancels) {
      try {
        await exchange.cancel({ cancels: [item] });
        canceledCount += 1;
      } catch (singleErr) {
        const msg = singleErr instanceof Error ? singleErr.message : String(singleErr);
        // "already canceled / never placed / already filled" means order is no longer open.
        if (!/already|never placed|filled|not found/i.test(msg)) {
          errors.push(`oid#${item.o}:${msg}`);
        }
      }
    }
    return { canceledCount, errors };
  }
}

// A single in-process lock: double-clicks or two tabs must not submit overlapping
// order batches (which would duplicate quotes or race the flatten kill-switch).
/**
 * Structured audit trail for every action that touches the exchange. Writes one JSON line
 * per event to stdout and, when TRADING_AUDIT_LOG is set, ensures parent directories exist
 * before appending it to that file.
 */
function logTradingEvent(event: Record<string, unknown>) {
  writeTradingAuditEvent(event);
}

function blockIfMainnetTradingDisabled(
  network: HyperliquidNetwork,
  res: express.Response,
  action: string,
): boolean {
  if (network !== 'mainnet' || isMainnetTradingAllowed()) return false;
  logTradingEvent({ action, network, ok: false, error: 'mainnet_trading_disabled' });
  res.status(403).json({
    ok: false,
    network: 'mainnet',
    error:
      '服务端未开启主网实盘交易权限（需设置环境变量 ALLOW_MAINNET_TRADING=true）。当前仅允许 Mainnet 只读查询，或切回 Testnet 执行。',
  });
  return true;
}

/**
 * Stable identity for a Hyperliquid fill. `userFills` documents neither ordering nor a count
 * guarantee ("at most 2000 most recent fills"), so new fills must be diffed by trade id —
 * never by array position or length.
 */
function fillIdentity(fill: { tid?: number | string; time?: number; oid?: number; hash?: string }): string {
  if (fill.tid !== undefined && fill.tid !== null) return `tid:${fill.tid}`;
  return `composite:${fill.time ?? ''}:${fill.oid ?? ''}:${fill.hash ?? ''}`;
}

// Harvest runs for tens of seconds; lock per coin instead of the shared trading lock so a
// running harvest can never block the flatten kill-switch.
const harvestCoinsInFlight = new Set<string>();
// Bumped whenever /flatten is invoked so any active harvest loop aborts immediately.
let flattenEpoch = 0;
// Track active auto-arb cleanup hooks registered by createApp() instances so shutdown stops timers.
const activeShutdownHooks = new Set<() => void>();

let tradingActionInFlight = false;
async function withTradingLock<T>(
  res: express.Response,
  fn: () => Promise<T>,
): Promise<T | undefined> {
  if (tradingActionInFlight) {
    res.status(409).json({ ok: false, error: '另一笔交易操作正在执行，请等待其完成后再试。' });
    return undefined;
  }
  tradingActionInFlight = true;
  try {
    return await fn();
  } finally {
    tradingActionInFlight = false;
  }
}

function setBoundedCache<T>(
  cache: Map<string, { data: T; expiresAt: number }>,
  key: string,
  value: { data: T; expiresAt: number },
) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, value);
}

async function postHyperliquidAt<T>(
  url: string,
  payload: Record<string, unknown>,
  timeoutMs = 4500,
): Promise<T> {
  return retryWithBackoff(
    async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        if (!res.ok) {
          const retryAfterHeader = res.headers.get('retry-after');
          const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
          const retryAfterMs =
            Number.isFinite(retryAfterSec) && retryAfterSec > 0 ? retryAfterSec * 1000 : undefined;
          throw new RetryableHttpError(`Hyperliquid HTTP ${res.status}`, res.status, retryAfterMs);
        }
        return (await res.json()) as T;
      } finally {
        clearTimeout(timer);
      }
    },
    {
      maxAttempts: 3,
      baseDelayMs: 220,
      maxDelayMs: 1800,
      onRetry: () => {
        apiMetrics.recordUpstreamRetry();
      },
    },
  );
}

async function postHyperliquid<T>(
  payload: Record<string, unknown>,
  timeoutMs = 4500,
  network: HyperliquidNetwork = 'mainnet',
): Promise<T> {
  return postHyperliquidAt<T>(infoUrlForNetwork(network), payload, timeoutMs);
}

function normalizeOverview(
  perpRaw: [{ universe: Array<{ name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }> }, Array<Record<string, unknown>>],
  spotRaw: [{ tokens: Array<{ name: string; index: number }>; universe: Array<{ tokens: number[]; name: string; index: number }> }, Array<Record<string, unknown>>] | null,
  hlpRaw: Record<string, unknown> | null,
  network: HyperliquidNetwork = 'mainnet',
): OverviewResponse {
  const [perpMeta, perpCtxs] = perpRaw;
  const perpMarkets: PerpMarket[] = [];

  for (let i = 0; i < perpMeta.universe.length; i++) {
    const u = perpMeta.universe[i];
    const c = perpCtxs[i];
    if (!u || !c || u.isDelisted) continue;

    const markPx = Number(c.markPx ?? 0);
    const oraclePx = Number(c.oraclePx ?? markPx);
    const midPx = Number(c.midPx ?? markPx);
    const prevDayPx = Number(c.prevDayPx ?? markPx);
    const funding1h = Number(c.funding ?? 0);
    const openInterestCoins = Number(c.openInterest ?? 0);
    const openInterestUsd = openInterestCoins * markPx;
    const dayNtlVlm = Number(c.dayNtlVlm ?? 0);
    const premium = Number(c.premium ?? 0);

    if (!Number.isFinite(markPx) || markPx <= 0) continue;

    const impactArr = Array.isArray(c.impactPxs) ? c.impactPxs : [];
    const impactBid = Number(impactArr[0] ?? midPx);
    const impactAsk = Number(impactArr[1] ?? midPx);
    const impactSpreadBps =
      midPx > 0 && impactAsk >= impactBid ? ((impactAsk - impactBid) / midPx) * 10000 : 0;

    perpMarkets.push({
      coin: u.name,
      szDecimals: u.szDecimals,
      maxLeverage: u.maxLeverage,
      markPx,
      oraclePx,
      midPx,
      prevDayPx,
      change24hPct: prevDayPx > 0 ? Number((((markPx - prevDayPx) / prevDayPx) * 100).toFixed(2)) : 0,
      funding1h,
      fundingApr: calcFundingApr(funding1h),
      premiumBps: Number((premium * 10000).toFixed(2)),
      basisBps: oraclePx > 0 ? Number((((markPx - oraclePx) / oraclePx) * 10000).toFixed(2)) : 0,
      openInterestUsd: Number(openInterestUsd.toFixed(0)),
      dayNtlVlm: Number(dayNtlVlm.toFixed(0)),
      impactSpreadBps: Number(impactSpreadBps.toFixed(2)),
    });
  }

  // Build Spot-Perp Carry opportunities
  const spotCarryPairs: SpotCarryPair[] = [];
  const perpByCoin = new Map(perpMarkets.map((m) => [m.coin, m]));

  if (spotRaw) {
    const [spotMeta, spotCtxs] = spotRaw;
    const tokenByIndex = new Map(spotMeta.tokens.map((t) => [t.index, t.name]));
    const spotCtxByCoin = new Map<string, Record<string, unknown>>();
    for (const ctx of spotCtxs) {
      if (ctx && typeof ctx.coin === 'string') {
        spotCtxByCoin.set(ctx.coin, ctx);
      }
    }

    for (let i = 0; i < spotMeta.universe.length; i++) {
      const pair = spotMeta.universe[i];
      const ctx = pair ? spotCtxByCoin.get(pair.name) ?? spotCtxs[pair.index] ?? spotCtxs[i] : undefined;
      if (!pair || !ctx || pair.tokens.length < 2) continue;
      const baseName = tokenByIndex.get(pair.tokens[0]);
      const quoteName = tokenByIndex.get(pair.tokens[1]);
      if (!baseName || quoteName !== 'USDC') continue;

      const candidatePerpCoin = perpByCoin.has(baseName)
        ? baseName
        : baseName.startsWith('U') && perpByCoin.has(baseName.slice(1))
          ? baseName.slice(1)
          : null;

      if (!candidatePerpCoin) continue;
      const perp = perpByCoin.get(candidatePerpCoin);
      if (!perp) continue;

      const spotPx = Number(ctx.midPx ?? ctx.markPx ?? 0);
      const spotDayNtlVlm = Number(ctx.dayNtlVlm ?? 0);
      if (!Number.isFinite(spotPx) || spotPx <= 0 || spotDayNtlVlm < 50_000) continue;

      const basisBps = Number((((perp.markPx - spotPx) / spotPx) * 10000).toFixed(2));
      const roundTripCostBps = calcSpotPerpRoundTripBps('tier0', true);
      const breakevenDays = calcBreakevenDays(roundTripCostBps, perp.funding1h);
      const grossFundingApr = perp.fundingApr;
      const netApr30d = Number((grossFundingApr - (roundTripCostBps / 100) * (365 / 30)).toFixed(2));

      spotCarryPairs.push({
        perpCoin: perp.coin,
        spotCoin: baseName,
        spotPairName: `${baseName}/USDC`,
        spotPx,
        perpPx: perp.markPx,
        basisBps,
        funding1h: perp.funding1h,
        grossFundingApr,
        roundTripCostBps,
        breakevenDays,
        netApr30d,
        spotDayNtlVlm: Number(spotDayNtlVlm.toFixed(0)),
        perpOpenInterestUsd: perp.openInterestUsd,
      });
    }
  }

  let hlpVault: HlpVaultSummary = FALLBACK_HLP_VAULT;
  if (hlpRaw && typeof hlpRaw.apr === 'number') {
    const portfolio = Array.isArray(hlpRaw.portfolio) ? hlpRaw.portfolio : [];
    const monthEntry = portfolio.find((entry: unknown) => Array.isArray(entry) && entry[0] === 'month') as
      | [string, { accountValueHistory?: Array<[number, string]>; pnlHistory?: Array<[number, string]> }]
      | undefined;

    const acctHist = monthEntry?.[1]?.accountValueHistory ?? [];
    const pnlHist = monthEntry?.[1]?.pnlHistory ?? [];
    const len = Math.min(acctHist.length, pnlHist.length);
    const series = [];
    for (let i = 0; i < len; i++) {
      series.push({
        timestamp: Number(acctHist[i][0]),
        accountValue: Number(acctHist[i][1]),
        pnl: Number(pnlHist[i][1]),
      });
    }

    const latestTvl =
      series.length > 0
        ? series[series.length - 1].accountValue
        : Number(hlpRaw.maxDistributable ?? FALLBACK_HLP_VAULT.tvlUsd);

    const useLiveSeries = series.length > 4;
    hlpVault = {
      name: String(hlpRaw.name ?? 'Hyperliquidity Provider (HLP)'),
      vaultAddress: HLP_VAULT_ADDRESS,
      apr: Number((Number(hlpRaw.apr) * 100).toFixed(2)),
      tvlUsd: Number.isFinite(latestTvl) && latestTvl > 0 ? latestTvl : FALLBACK_HLP_VAULT.tvlUsd,
      isClosed: Boolean(hlpRaw.isClosed),
      allowDeposits: Boolean(hlpRaw.allowDeposits ?? true),
      lockupDays: 4,
      leaderCommissionPct: Number((Number(hlpRaw.leaderCommission ?? 0) * 100).toFixed(1)),
      portfolioSeries: useLiveSeries ? series : FALLBACK_HLP_VAULT.portfolioSeries,
      isFallback: !useLiveSeries,
    };
  }

  perpMarkets.sort((a, b) => b.dayNtlVlm - a.dayNtlVlm);
  spotCarryPairs.sort((a, b) => b.netApr30d - a.netApr30d);

  return {
    source: dataSourceForNetwork(network),
    fetchedAt: Date.now(),
    perpMarkets,
    spotCarryPairs,
    hlpVault,
  };
}

/**
 * Builds the Express app without binding a port. Exported so route-level tests can exercise
 * the real middleware chain (auth, rate limit, CSP, JSON errors) instead of a hand-built stub.
 */
export async function createApp(options: { enableAutoResume?: boolean } = {}): Promise<express.Express> {
  const enableAutoResume = Boolean(options.enableAutoResume);
  const app = express();
  const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS ?? '0');
  const safeTrustProxyHops =
    Number.isInteger(trustProxyHops) && trustProxyHops >= 0 ? trustProxyHops : 0;
  // Default 0: trust nothing, so X-Forwarded-For cannot be used to evade per-IP rate limits.
  // Set TRUST_PROXY_HOPS=1 only when running behind exactly one known reverse proxy.
  app.set('trust proxy', safeTrustProxyHops);
  app.disable('x-powered-by');
  app.use(express.json({ limit: '512kb' }));

  // Production security headers (iframe-compatible for AI Studio preview embedding)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader(
        'Content-Security-Policy',
        [
          "default-src 'self'",
          "base-uri 'self'",
          "object-src 'none'",
          "script-src 'self'",
          "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
          "font-src 'self' https://fonts.gstatic.com",
          "img-src 'self' data: blob:",
          "connect-src 'self'",
        ].join('; '),
      );
    }
    next();
  });

  // Per-IP rate limiting + rolling latency/load telemetry for API routes
  app.use('/api', (req, res, next) => {
    const startMs = Date.now();
    res.on('finish', () => {
      if (req.path !== '/health') {
        apiMetrics.recordRequest(res.statusCode, Date.now() - startMs);
      }
    });

    const ip = getClientIp(req);
    const isAiRoute = req.path.startsWith('/ai/');
    const limiter = isAiRoute ? aiRateLimiter : apiRateLimiter;
    const result = limiter.check(`${isAiRoute ? 'ai' : 'api'}:${ip}`);

    res.setHeader('X-RateLimit-Limit', String(result.limit));
    res.setHeader('X-RateLimit-Remaining', String(result.remaining));
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      return res.status(429).json({
        error: isAiRoute
          ? `AI 诊断请求过于频繁，请在 ${result.retryAfterSec} 秒后重试。`
          : `接口请求频率超过上限，请在 ${result.retryAfterSec} 秒后重试。`,
      });
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const mem = process.memoryUsage();
    const rawMain = process.env.HL_MAIN_ADDRESS?.trim() ?? '';
    const rawAgent = process.env.HL_AGENT_PRIVATE_KEY?.trim() ?? '';
    const validMain = normalizeEthAddress(rawMain);
    const validAgent = normalizePrivateKeyHex(rawAgent);

    res.json({
      ok: true,
      env: process.env.NODE_ENV || 'development',
      timestamp: Date.now(),
      uptimeSec: Math.round(process.uptime()),
      memoryRssMb: Math.round(mem.rss / (1024 * 1024)),
      aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      tradingTokenConfigured: Boolean(TRADING_API_TOKEN),
      hlMainConfigured: Boolean(validMain),
      hlAgentConfigured: Boolean(validAgent),
      hlMainAddressMasked: validMain ? maskEthAddress(validMain) : null,
      hlMainFormatWarning:
        rawMain && !validMain
          ? '环境变量 HL_MAIN_ADDRESS 已填写但格式无效（需 0x 开头 42 位十六进制以太坊地址）'
          : null,
      hlAgentFormatWarning:
        rawAgent && !validAgent
          ? '环境变量 HL_AGENT_PRIVATE_KEY 已填写但格式无效（需 64 位十六进制私钥）'
          : null,
      hlNetwork: process.env.HL_NETWORK?.trim() === 'mainnet' ? 'mainnet' : 'testnet',
      allowMainnetTrading: isMainnetTradingAllowed(),
      webhookConfigured: notificationService.getStatus().webhookConfigured,
      cache: {
        overviewCached: overviewCache.size > 0,
        assetCacheEntries: assetCache.size,
        historicalCacheEntries: historicalRangeCache.size,
        inflightRequests: singleflight.pendingCount(),
      },
      metrics: apiMetrics.snapshot(),
    });
  });

  app.get('/api/hyperliquid/overview', async (req, res) => {
    const network = parseNetwork(req.query.network, 'mainnet');
    const forceRefresh = req.query.refresh === '1';
    const cached = overviewCache.get(network);
    if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
      res.setHeader('X-Cache', 'HIT');
      return res.json(cached.data);
    }

    try {
      const normalized = await singleflight.run(`overview:${network}`, async () => {
        const [perpRaw, spotRaw, hlpRaw] = await Promise.all([
          postHyperliquid<
            [{ universe: Array<{ name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }> }, Array<Record<string, unknown>>]
          >({ type: 'metaAndAssetCtxs' }, 4500, network),
          postHyperliquid<
            [{ tokens: Array<{ name: string; index: number }>; universe: Array<{ tokens: number[]; name: string; index: number }> }, Array<Record<string, unknown>>]
          >({ type: 'spotMetaAndAssetCtxs' }, 4500, network).catch(() => null),
          network === 'mainnet'
            ? postHyperliquid<Record<string, unknown>>(
                {
                  type: 'vaultDetails',
                  vaultAddress: HLP_VAULT_ADDRESS,
                },
                4500,
                network,
              ).catch(() => null)
            : Promise.resolve(null),
        ]);

        const data = normalizeOverview(perpRaw, spotRaw, hlpRaw, network);
        overviewCache.set(network, { data, expiresAt: Date.now() + CACHE_TTL_MS });
        return data;
      });
      res.setHeader('X-Cache', 'MISS');
      return res.json(normalized);
    } catch {
      apiMetrics.recordUpstreamFallback();
      if (cached) {
        res.setHeader('X-Cache', 'STALE');
        return res.json(cached.data);
      }
      res.setHeader('X-Cache', 'FALLBACK');
      return res.json({
        ...FALLBACK_OVERVIEW,
        fetchedAt: Date.now(),
      });
    }
  });

  app.get('/api/hyperliquid/asset/:coin', async (req, res) => {
    const coin = sanitizeCoinSymbol(req.params.coin);
    if (!coin) {
      return res.status(400).json({ error: '无效的交易标的符号，仅支持 1-16 位字母/数字组合。' });
    }
    const network = parseNetwork(req.query.network, 'mainnet');
    const cacheKey = `${network}:${coin}`;
    const forceRefresh = req.query.refresh === '1';
    const cached = assetCache.get(cacheKey);
    if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
      res.setHeader('X-Cache', 'HIT');
      return res.json(cached.data);
    }

    try {
      const payload = await singleflight.run(`asset:${cacheKey}`, async () => {
        const endTime = Date.now();
        const startTime = endTime - 168 * 3600 * 1000;
        const [bookRaw, fundingRaw, candleRaw] = await Promise.all([
          postHyperliquid<{ levels?: Array<Array<{ px: string; sz: string }>> }>(
            {
              type: 'l2Book',
              coin,
            },
            4500,
            network,
          ),
          postHyperliquid<Array<{ time: number; fundingRate: string; premium: string }>>(
            {
              type: 'fundingHistory',
              coin,
              startTime,
              endTime,
            },
            4500,
            network,
          ),
          postHyperliquid<Array<{ t: number; o: string; h: string; l: string; c: string; v: string }>>(
            {
              type: 'candleSnapshot',
              req: { coin, interval: '1h', startTime, endTime },
            },
            4500,
            network,
          ),
        ]);

        const rawBids = bookRaw.levels?.[0] ?? [];
        const rawAsks = bookRaw.levels?.[1] ?? [];
        const bids: OrderBookLevel[] = rawBids.slice(0, 20).map((l) => {
          const px = Number(l.px);
          const sz = Number(l.sz);
          return { px, sz, ntl: Number((px * sz).toFixed(2)) };
        });
        const asks: OrderBookLevel[] = rawAsks.slice(0, 20).map((l) => {
          const px = Number(l.px);
          const sz = Number(l.sz);
          return { px, sz, ntl: Number((px * sz).toFixed(2)) };
        });

        const bestBid = bids[0]?.px ?? 0;
        const bestAsk = asks[0]?.px ?? 0;
        const midPx = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
        const spreadBps = midPx > 0 ? Number((((bestAsk - bestBid) / midPx) * 10000).toFixed(2)) : 0;
        const top5BidUsd = bids.slice(0, 5).reduce((a, b) => a + b.ntl, 0);
        const top5AskUsd = asks.slice(0, 5).reduce((a, b) => a + b.ntl, 0);
        const totalDepth = top5BidUsd + top5AskUsd;

        const candles: HourlyCandle[] = (Array.isArray(candleRaw) ? candleRaw : []).map((c) => ({
          timestamp: Number(c.t),
          open: Number(c.o),
          high: Number(c.h),
          low: Number(c.l),
          close: Number(c.c),
          volume: Number(c.v),
        }));

        const fundingHistory: HourlyFundingPoint[] = (Array.isArray(fundingRaw) ? fundingRaw : []).map((f) => ({
          timestamp: Number(f.time),
          fundingRate: Number(f.fundingRate),
          premium: Number(f.premium),
        }));

        if (candles.length < 12 || fundingHistory.length < 12 || bids.length === 0 || asks.length === 0) {
          throw new Error('Incomplete asset history from Hyperliquid');
        }

        const fresh: AssetHistoryResponse = {
          source: dataSourceForNetwork(network),
          coin,
          fetchedAt: Date.now(),
          orderBook: {
            coin,
            timestamp: Date.now(),
            midPx,
            spreadBps,
            top5BidUsd: Number(top5BidUsd.toFixed(0)),
            top5AskUsd: Number(top5AskUsd.toFixed(0)),
            imbalance: totalDepth > 0 ? Number(((top5BidUsd - top5AskUsd) / totalDepth).toFixed(3)) : 0,
            bids,
            asks,
          },
          candles,
          fundingHistory,
        };

        setBoundedCache(assetCache, cacheKey, { data: fresh, expiresAt: Date.now() + CACHE_TTL_MS });
        return fresh;
      });

      res.setHeader('X-Cache', 'MISS');
      return res.json(payload);
    } catch {
      apiMetrics.recordUpstreamFallback();
      if (cached) {
        res.setHeader('X-Cache', 'STALE');
        return res.json(cached.data);
      }
      res.setHeader('X-Cache', 'FALLBACK');
      return res.json(buildDeterministicAssetHistory(coin));
    }
  });

  // One-click deep opportunity evaluation (3-strategy backtest + risk score + liquidation profile)
  app.get('/api/hyperliquid/deep-eval/:coin', async (req, res) => {
    const coin = sanitizeCoinSymbol(req.params.coin);
    if (!coin) {
      return res.status(400).json({ error: '无效的交易标的符号，仅支持 1-16 位字母/数字组合。' });
    }
    const network = parseNetwork(req.query.network, 'mainnet');
    const capitalUsd = parseFiniteParam(req.query.capitalUsd, 25_000);
    const leverage = parseFiniteParam(req.query.leverage, 2);
    const cacheKey = `${network}:${coin}`;
    const cached = assetCache.get(cacheKey);
    let assetHistory: AssetHistoryResponse;

    if (cached && Date.now() < cached.expiresAt) {
      assetHistory = cached.data;
    } else {
      try {
        assetHistory = await singleflight.run(`asset:${cacheKey}`, async () => {
          const endTime = Date.now();
          const startTime = endTime - 168 * 3600 * 1000;
          const [bookRaw, fundingRaw, candleRaw] = await Promise.all([
            postHyperliquid<{ levels?: Array<Array<{ px: string; sz: string }>> }>(
              { type: 'l2Book', coin },
              4500,
              network,
            ),
            postHyperliquid<Array<{ time: number; fundingRate: string; premium: string }>>(
              { type: 'fundingHistory', coin, startTime, endTime },
              4500,
              network,
            ),
            postHyperliquid<Array<{ t: number; o: string; h: string; l: string; c: string; v: string }>>(
              { type: 'candleSnapshot', req: { coin, interval: '1h', startTime, endTime } },
              4500,
              network,
            ),
          ]);
          const bids: OrderBookLevel[] = (bookRaw.levels?.[0] ?? []).slice(0, 20).map((l) => {
            const px = Number(l.px);
            const sz = Number(l.sz);
            return { px, sz, ntl: Number((px * sz).toFixed(2)) };
          });
          const asks: OrderBookLevel[] = (bookRaw.levels?.[1] ?? []).slice(0, 20).map((l) => {
            const px = Number(l.px);
            const sz = Number(l.sz);
            return { px, sz, ntl: Number((px * sz).toFixed(2)) };
          });
          const bestBid = bids[0]?.px ?? 0;
          const bestAsk = asks[0]?.px ?? 0;
          const midPx = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
          const spreadBps = midPx > 0 ? Number((((bestAsk - bestBid) / midPx) * 10000).toFixed(2)) : 0;
          const top5BidUsd = bids.slice(0, 5).reduce((a, b) => a + b.ntl, 0);
          const top5AskUsd = asks.slice(0, 5).reduce((a, b) => a + b.ntl, 0);
          const totalDepth = top5BidUsd + top5AskUsd;
          const candles: HourlyCandle[] = (Array.isArray(candleRaw) ? candleRaw : []).map((c) => ({
            timestamp: Number(c.t),
            open: Number(c.o),
            high: Number(c.h),
            low: Number(c.l),
            close: Number(c.c),
            volume: Number(c.v),
          }));
          const fundingHistory: HourlyFundingPoint[] = (Array.isArray(fundingRaw) ? fundingRaw : []).map((f) => ({
            timestamp: Number(f.time),
            fundingRate: Number(f.fundingRate),
            premium: Number(f.premium),
          }));
          if (candles.length < 12 || fundingHistory.length < 12 || bids.length === 0 || asks.length === 0) {
            throw new Error('Incomplete asset history from Hyperliquid');
          }
          const fresh: AssetHistoryResponse = {
            source: dataSourceForNetwork(network),
            coin,
            fetchedAt: Date.now(),
            orderBook: {
              coin,
              timestamp: Date.now(),
              midPx,
              spreadBps,
              top5BidUsd: Number(top5BidUsd.toFixed(0)),
              top5AskUsd: Number(top5AskUsd.toFixed(0)),
              imbalance: totalDepth > 0 ? Number(((top5BidUsd - top5AskUsd) / totalDepth).toFixed(3)) : 0,
              bids,
              asks,
            },
            candles,
            fundingHistory,
          };
          setBoundedCache(assetCache, cacheKey, { data: fresh, expiresAt: Date.now() + CACHE_TTL_MS });
          return fresh;
        });
      } catch {
        assetHistory = cached?.data ?? buildDeterministicAssetHistory(coin);
      }
    }

    const report = runDeepOpportunityEvaluation({ assetHistory, capitalUsd, leverage });
    return res.json({
      ok: true,
      network,
      report,
    });
  });

  // Historical Funding Rate Backtest Mode endpoint (supports custom time windows up to 31 days)
  app.get('/api/hyperliquid/historical-funding/:coin', async (req, res) => {
    const coin = sanitizeCoinSymbol(req.params.coin);
    if (!coin) {
      return res.status(400).json({ error: '无效的交易标的符号，仅支持 1-16 位字母/数字组合。' });
    }
    const now = Date.now();
    const rawEnd = Number(req.query.endTime);
    const rawStart = Number(req.query.startTime);

    const endTime = Number.isFinite(rawEnd) && rawEnd > 0 ? Math.min(rawEnd, now) : now;
    const minWindowMs = 24 * 3_600_000;
    const maxWindowMs = 31 * 24 * 3_600_000;
    const defaultStart = endTime - 14 * 24 * 3_600_000;
    const clampedStart =
      Number.isFinite(rawStart) && rawStart > 0
        ? Math.max(endTime - maxWindowMs, Math.min(rawStart, endTime - minWindowMs))
        : defaultStart;

    const network = parseNetwork(req.query.network, 'mainnet');
    const bucketKey = `${network}:${coin}:${Math.floor(clampedStart / 3_600_000)}:${Math.floor(endTime / 3_600_000)}`;
    const forceRefresh = req.query.refresh === '1';
    const cached = historicalRangeCache.get(bucketKey);
    if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
      res.setHeader('X-Cache', 'HIT');
      return res.json(cached.data);
    }

    try {
      const payload = await singleflight.run(`hist:${bucketKey}`, async () => {
        // Hyperliquid fundingHistory caps at ~500 points (~20 days) per call; chunk into <= 16-day slices
        const chunkSpanMs = 16 * 24 * 3_600_000;
        const fundingRequests: Array<Promise<Array<{ time: number; fundingRate: string; premium: string }>>> = [];
        let cursor = clampedStart;
        while (cursor < endTime) {
          const chunkEnd = Math.min(endTime, cursor + chunkSpanMs);
          fundingRequests.push(
            postHyperliquid<Array<{ time: number; fundingRate: string; premium: string }>>(
              {
                type: 'fundingHistory',
                coin,
                startTime: cursor,
                endTime: chunkEnd,
              },
              6000,
              network,
            ),
          );
          cursor = chunkEnd + 1;
        }

        const [candleRaw, ...fundingChunks] = await Promise.all([
          postHyperliquid<Array<{ t: number; o: string; h: string; l: string; c: string; v: string }>>(
            {
              type: 'candleSnapshot',
              req: { coin, interval: '1h', startTime: clampedStart, endTime },
            },
            6000,
            network,
          ),
          ...fundingRequests,
        ]);

        const candles: HourlyCandle[] = (Array.isArray(candleRaw) ? candleRaw : [])
          .map((c) => ({
            timestamp: Number(c.t),
            open: Number(c.o),
            high: Number(c.h),
            low: Number(c.l),
            close: Number(c.c),
            volume: Number(c.v),
          }))
          .filter((c) => Number.isFinite(c.timestamp) && c.close > 0)
          .sort((a, b) => a.timestamp - b.timestamp);

        const fundingMap = new Map<number, HourlyFundingPoint>();
        for (const chunk of fundingChunks) {
          if (!Array.isArray(chunk)) continue;
          for (const f of chunk) {
            const ts = Number(f.time);
            const rate = Number(f.fundingRate);
            const prem = Number(f.premium);
            if (Number.isFinite(ts) && Number.isFinite(rate)) {
              fundingMap.set(Math.floor(ts / 3_600_000), {
                timestamp: ts,
                fundingRate: rate,
                premium: Number.isFinite(prem) ? prem : 0,
              });
            }
          }
        }

        const fundingHistory = Array.from(fundingMap.values()).sort(
          (a, b) => a.timestamp - b.timestamp,
        );

        if (candles.length < 12 || fundingHistory.length < 12) {
          throw new Error('Incomplete historical funding range from Hyperliquid');
        }

        const fresh: HistoricalFundingRangeResponse = {
          source: dataSourceForNetwork(network),
          coin,
          startTime: candles[0].timestamp,
          endTime: candles[candles.length - 1].timestamp,
          fetchedAt: Date.now(),
          candles,
          fundingHistory,
        };

        setBoundedCache(historicalRangeCache, bucketKey, {
          data: fresh,
          expiresAt: Date.now() + HISTORICAL_RANGE_CACHE_TTL_MS,
        });
        return fresh;
      });

      res.setHeader('X-Cache', 'MISS');
      return res.json(payload);
    } catch {
      apiMetrics.recordUpstreamFallback();
      if (cached) {
        res.setHeader('X-Cache', 'STALE');
        return res.json(cached.data);
      }
      res.setHeader('X-Cache', 'FALLBACK');
      return res.json(buildDeterministicAssetHistoryForRange(coin, clampedStart, endTime));
    }
  });

  app.get('/api/hyperliquid/testnet-probe', async (req, res) => {
    const rawCoin = typeof req.query.coin === 'string' ? req.query.coin : 'ETH';
    const coin = sanitizeCoinSymbol(rawCoin);
    if (!coin) {
      return res.status(400).json({ error: '无效的交易标的符号，仅支持 1-16 位字母/数字组合。' });
    }
    const network = parseNetwork(req.query.network, 'testnet');
    const infoUrl = infoUrlForNetwork(network);
    const startMs = Date.now();
    try {
      const market = await singleflight.run(`probe:${network}:${coin}`, async () => {
        const endTime = Date.now();
        const startTime = endTime - 24 * 3_600_000;
        const [perpRaw, spotRaw, bookRaw, fundingRaw] = await Promise.all([
          postHyperliquidAt<
            [{ universe: Array<{ name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }> }, Array<Record<string, unknown>>]
          >(infoUrl, { type: 'metaAndAssetCtxs' }),
          postHyperliquidAt<
            [{ tokens: Array<{ name: string; index: number; szDecimals?: number }>; universe: Array<{ tokens: number[]; name: string; index: number }> }, Array<Record<string, unknown>>]
          >(infoUrl, { type: 'spotMetaAndAssetCtxs' }).catch(() => null),
          postHyperliquidAt<{ levels?: Array<Array<{ px: string; sz: string }>> }>(
            infoUrl,
            { type: 'l2Book', coin },
          ).catch(() => null),
          postHyperliquidAt<Array<{ time: number; fundingRate: string; premium: string }>>(
            infoUrl,
            { type: 'fundingHistory', coin, startTime, endTime },
          ).catch(() => null),
        ]);

        return buildTestnetProbeMarket({
          coin,
          perpMeta: perpRaw[0],
          perpCtxs: perpRaw[1],
          spotMeta: spotRaw?.[0] ?? null,
          spotCtxs: spotRaw?.[1] ?? null,
          bookRaw,
          fundingRaw,
        });
      });

      return res.json({
        source: dataSourceForNetwork(network),
        network,
        checkedAt: Date.now(),
        latencyMs: Date.now() - startMs,
        market,
      });
    } catch (err) {
      return res.status(502).json({
        source: 'error',
        network,
        error: `${networkLabel(network)} 实时探测失败：${err instanceof Error ? err.message : '网络超时'}`,
      });
    }
  });

  app.get('/api/hyperliquid/testnet-account', requireTradingAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.query.network, 'testnet');
    const isTestnet = network === 'testnet';
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (!mainAddress) {
      const empty: TestnetAccountSnapshot = {
        configured: false,
        network,
        mainAddressMasked: null,
        agentAddressMasked: null,
        agentAuthorized: null,
        perpAccountValueUsd: 0,
        perpWithdrawableUsd: 0,
        perpTotalMarginUsedUsd: 0,
        spotUsdcTotal: 0,
        spotUsdcHold: 0,
        spotOtherBalances: [],
        vaultEquityUsd: 0,
        subAccountsCount: 0,
        openOrdersCount: 0,
        positionsCount: 0,
        checkedAt: Date.now(),
        error: '未配置有效的 HL_MAIN_ADDRESS。',
      };
      return res.json(empty);
    }

    const acctCacheKey = `${network}:${mainAddress.toLowerCase()}`;
    const cachedAcct = testnetAccountCache.get(acctCacheKey);
    if (req.query.refresh !== '1' && cachedAcct && Date.now() < cachedAcct.expiresAt) {
      return res.json(cachedAcct.data);
    }

    try {
      const snapshot = await singleflight.run(`testnet-account:${acctCacheKey}`, async () => {
        const transport = new HttpTransport({ isTestnet, timeout: 6_500 });
        const info = new InfoClient({ transport });
        const explorerTransport = isTestnet ? new HttpTransport({ isTestnet: true, timeout: 5_000 }) : null;
        const explorer = explorerTransport ? new ExplorerClient({ transport: explorerTransport }) : null;
        const mainnetInfo = isTestnet
          ? new InfoClient({ transport: new HttpTransport({ isTestnet: false, timeout: 4_500 }) })
          : info;
        const agentAccount = agentKey ? privateKeyToAccount(agentKey) : null;

        type RawClearinghouse = Awaited<ReturnType<InfoClient['clearinghouseState']>>;
        type RawSpotClearinghouse = Awaited<ReturnType<InfoClient['spotClearinghouseState']>>;

        const [
          perpState,
          spotState,
          openOrders,
          extraAgents,
          vaultEquities,
          subAccounts,
          userAbstractionRes,
          ledgerUpdatesRes,
        ] = await Promise.all([
          postHyperliquid<RawClearinghouse>(
            { type: 'clearinghouseState', user: mainAddress },
            6_500,
            network,
          ).catch(() => null),
          postHyperliquid<RawSpotClearinghouse>(
            { type: 'spotClearinghouseState', user: mainAddress },
            6_500,
            network,
          ).catch(() => null),
          info.openOrders({ user: mainAddress }).catch(() => []),
          info.extraAgents({ user: mainAddress }).catch(() => null),
          info.userVaultEquities({ user: mainAddress }).catch(() => []),
          info.subAccounts({ user: mainAddress }).catch(() => []),
          info.userAbstraction({ user: mainAddress }).catch(() => null),
          info
            .userNonFundingLedgerUpdates({
              user: mainAddress,
              startTime: Date.now() - 30 * 86_400_000,
            })
            .catch(() => []),
        ]);

        const usdcSpot = spotState?.balances?.find((b) => b.coin === 'USDC');
        const perpAccountValueUsd = Number(perpState?.marginSummary?.accountValue ?? 0);
        const spotUsdcTotal = Number(usdcSpot?.total ?? 0);

        // Only query explorer bridge rejections & mainnet activation status when funds appear low/missing,
        // avoiding unnecessary RPC fanout & rate-limit pressure on healthy funded accounts.
        const needsBridgeDiagnostics = isTestnet && (!perpState || perpAccountValueUsd + spotUsdcTotal < 15);
        const [mainnetRoleRes, bridgeSystemRes, coreDepositRes] = needsBridgeDiagnostics
          ? await Promise.all([
              mainnetInfo.userRole({ user: mainAddress }).catch(() => null),
              explorer
                ? explorer.userDetails({ user: HYPERLIQUID_BRIDGE_SYSTEM_ADDRESS }).catch(() => null)
                : Promise.resolve(null),
              explorer
                ? explorer.userDetails({ user: HYPERLIQUID_CORE_DEPOSIT_WALLET }).catch(() => null)
                : Promise.resolve(null),
            ])
          : [null, null, null];

        const spotOtherBalances = (spotState?.balances ?? [])
          .filter((b) => b.coin !== 'USDC' && Number(b.total) > 0)
          .map((b) => ({ coin: b.coin, total: Number(b.total) }));
        const vaultEquityUsd = Array.isArray(vaultEquities)
          ? vaultEquities.reduce((sum, v) => sum + Number(v.equity ?? 0), 0)
          : 0;
        const agentAddrLower = agentAccount?.address.toLowerCase();
        const agentAuthorized = agentAddrLower
          ? agentAddrLower === mainAddress.toLowerCase() ||
            (Array.isArray(extraAgents) &&
              extraAgents.some((a) => a.address?.toLowerCase() === agentAddrLower))
          : null;
        const mainnetRole =
          mainnetRoleRes && typeof mainnetRoleRes === 'object' && 'role' in mainnetRoleRes
            ? String((mainnetRoleRes as { role?: string }).role ?? 'unknown')
            : 'unknown';
        const bridgeDiagnostics = needsBridgeDiagnostics
          ? summarizeHyperCoreBridgeRejections({
              userAddress: mainAddress,
              mainnetRole,
              bridgeSystemTxs: Array.isArray((bridgeSystemRes as { txs?: unknown[] } | null)?.txs)
                ? ((bridgeSystemRes as { txs: unknown[] }).txs as Parameters<
                    typeof summarizeHyperCoreBridgeRejections
                  >[0]['bridgeSystemTxs'])
                : [],
              coreDepositTxs: Array.isArray((coreDepositRes as { txs?: unknown[] } | null)?.txs)
                ? ((coreDepositRes as { txs: unknown[] }).txs as Parameters<
                    typeof summarizeHyperCoreBridgeRejections
                  >[0]['coreDepositTxs'])
                : [],
            })
          : null;

        const userAbstraction = typeof userAbstractionRes === 'string' ? userAbstractionRes : null;
        const effectiveMarginUsd = isUnifiedAccountMode(userAbstraction)
          ? Number(Math.max(perpAccountValueUsd, spotUsdcTotal).toFixed(2))
          : Number(perpAccountValueUsd.toFixed(2));
        const recentLedgerEvents = summarizeAccountLedgerUpdates(ledgerUpdatesRes, mainAddress, 6);

        const nextSnapshot: TestnetAccountSnapshot = {
          configured: Boolean(mainAddress && agentAccount),
          network,
          mainAddressMasked: maskEthAddress(mainAddress),
          agentAddressMasked: agentAccount ? maskEthAddress(agentAccount.address) : null,
          agentAuthorized,
          mainnetRole,
          userAbstraction,
          effectiveMarginUsd,
          perpAccountValueUsd,
          perpWithdrawableUsd: Number(perpState?.withdrawable ?? 0),
          perpTotalMarginUsedUsd: Number(perpState?.marginSummary?.totalMarginUsed ?? 0),
          spotUsdcTotal,
          spotUsdcHold: Number(usdcSpot?.hold ?? 0),
          spotOtherBalances,
          vaultEquityUsd: Number(vaultEquityUsd.toFixed(4)),
          subAccountsCount: Array.isArray(subAccounts) ? subAccounts.length : 0,
          openOrdersCount: Array.isArray(openOrders) ? openOrders.length : 0,
          positionsCount: Array.isArray(perpState?.assetPositions)
            ? perpState.assetPositions.filter((p) => Number(p.position?.szi ?? 0) !== 0).length
            : 0,
          bridgeDiagnostics,
          recentLedgerEvents,
          checkedAt: Date.now(),
          ...(perpState ? {} : { error: `${networkLabel(network)} Info API 暂不可达` }),
        };
        if (perpState) {
          setBoundedCache(testnetAccountCache, acctCacheKey, {
            data: nextSnapshot,
            expiresAt: Date.now() + 8_000,
          });
        }
        return nextSnapshot;
      });
      return res.json(snapshot);
    } catch (err) {
      return res.status(502).json({
        configured: true,
        network,
        mainAddressMasked: maskEthAddress(mainAddress),
        checkedAt: Date.now(),
        error: `${networkLabel(network)} 账户状态读取失败：${err instanceof Error ? err.message : '网络异常'}`,
      });
    }
  });

  // Strictly read-only live position status endpoint (supports both Mainnet and Testnet)
  app.get('/api/hyperliquid/positions', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawNetwork = typeof req.query.network === 'string' ? req.query.network.trim().toLowerCase() : '';
    const defaultNetwork: PositionNetwork =
      process.env.HL_NETWORK?.trim().toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet';
    const network: PositionNetwork =
      rawNetwork === 'mainnet' || rawNetwork === 'testnet' ? rawNetwork : defaultNetwork;

    const rawWatchAddress = typeof req.query.address === 'string' ? req.query.address.trim() : '';
    if (rawWatchAddress && !normalizeEthAddress(rawWatchAddress)) {
      return res.status(400).json({
        error: '观察地址格式无效，请输入 0x 开头的 42 位以太坊地址。',
      });
    }

    const envMainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    const watchAddress = rawWatchAddress ? normalizeEthAddress(rawWatchAddress) : null;
    const targetAddress = watchAddress ?? envMainAddress;
    const addressSource = watchAddress ? 'watch' : envMainAddress ? 'env' : 'none';

    if (!targetAddress) {
      const rawMainEnv = process.env.HL_MAIN_ADDRESS?.trim() ?? '';
      return res.json(
        normalizeHyperliquidPositionSnapshot({
          configured: false,
          network,
          addressSource: 'none',
          addressMasked: null,
          agentAddressMasked: agentKey ? maskEthAddress(privateKeyToAccount(agentKey).address) : null,
          agentAuthorized: null,
          perpState: null,
          spotState: null,
          openOrders: [],
          error: rawMainEnv
            ? '环境变量 HL_MAIN_ADDRESS 格式无效（需 0x 开头 42 位十六进制地址），请在 Secrets 中修正或输入只读观察地址。'
            : '尚未配置 HL_MAIN_ADDRESS，请在 Secrets 中配置主地址或输入只读观察地址查看实时仓位。',
        }),
      );
    }

    // Public watch-address lookups are public chain data, but resolving the server-configured
    // account must require the same token as /testnet-account.
    if (addressSource === 'env') {
      if (!TRADING_API_TOKEN) {
        return res.status(503).json({ error: '查询服务端账户仓位需先在服务端配置 TRADING_API_TOKEN。' });
      }
      if (!tokensMatch(TRADING_API_TOKEN, readBearerToken(req))) {
        return res.status(401).json({ error: '缺少或无效的交易令牌（Authorization: Bearer <TRADING_API_TOKEN>）。' });
      }
    }

    const positionsCacheKey = `${network}:${addressSource}:${targetAddress.toLowerCase()}`;
    const cachedPositions = positionsCache.get(positionsCacheKey);
    if (req.query.refresh !== '1' && cachedPositions && Date.now() < cachedPositions.expiresAt) {
      res.setHeader('X-Cache', 'HIT');
      return res.json(cachedPositions.data);
    }

    const startMs = Date.now();
    try {
      const snapshot = await singleflight.run(
        `positions:${positionsCacheKey}`,
        async () => {
          const isTestnet = network === 'testnet';
          const transport = new HttpTransport({ isTestnet, timeout: 5_000 });
          const info = new InfoClient({ transport });
          const agentAccount =
            addressSource === 'env' && agentKey ? privateKeyToAccount(agentKey) : null;

          const [
            perpState,
            spotState,
            openOrders,
            perpMetaRaw,
            spotMetaRaw,
            extraAgents,
            userAbstractionRes,
          ] = await Promise.all([
            postHyperliquid<Awaited<ReturnType<InfoClient['clearinghouseState']>>>(
              { type: 'clearinghouseState', user: targetAddress },
              6_500,
              network,
            ).catch(() => null),
            postHyperliquid<Awaited<ReturnType<InfoClient['spotClearinghouseState']>>>(
              { type: 'spotClearinghouseState', user: targetAddress },
              6_500,
              network,
            ).catch(() => null),
            info.openOrders({ user: targetAddress }).catch(() => []),
            info.metaAndAssetCtxs().catch(() => null),
            info.spotMetaAndAssetCtxs().catch(() => null),
            agentAccount ? info.extraAgents({ user: targetAddress }).catch(() => null) : null,
            info.userAbstraction({ user: targetAddress }).catch(() => null),
          ]);

          const perpMarkPrices: Record<string, number> = {};
          if (perpMetaRaw) {
            const [perpMeta, perpCtxs] = perpMetaRaw;
            for (let i = 0; i < perpMeta.universe.length; i += 1) {
              const name = perpMeta.universe[i]?.name;
              const px = Number(perpCtxs[i]?.markPx ?? 0);
              if (name && Number.isFinite(px) && px > 0) {
                perpMarkPrices[name] = px;
              }
            }
          }

          const spotPricesUsd: Record<string, number> = { USDC: 1, USDT: 1 };
          const spotBestScore = new Map<string, number>();
          if (spotMetaRaw) {
            const [spotMeta, spotCtxs] = spotMetaRaw;
            const tokenByIdx = new Map(spotMeta.tokens.map((t) => [t.index, t]));
            const spotCtxByCoin = new Map<string, Record<string, unknown>>();
            for (const ctx of spotCtxs as Array<Record<string, unknown>>) {
              if (ctx && typeof ctx.coin === 'string') {
                spotCtxByCoin.set(ctx.coin, ctx);
              }
            }
            for (let i = 0; i < spotMeta.universe.length; i += 1) {
              const pair = spotMeta.universe[i];
              if (!pair || pair.tokens.length < 2) continue;
              const baseToken = tokenByIdx.get(pair.tokens[0]);
              const quoteToken = tokenByIdx.get(pair.tokens[1]);
              if (!baseToken || quoteToken?.name !== 'USDC') continue;
              const sctx =
                spotCtxByCoin.get(pair.name) ??
                (spotCtxs[pair.index] as Record<string, unknown> | undefined) ??
                (spotCtxs[i] as Record<string, unknown> | undefined);
              const px = Number(sctx?.midPx ?? sctx?.markPx ?? 0);
              const vol = Number(sctx?.dayNtlVlm ?? 0);
              if (!Number.isFinite(px) || px <= 0) continue;
              const isCanonical = Boolean((pair as { isCanonical?: boolean }).isCanonical);
              const rankScore = (isCanonical ? 1e15 : 0) + (Number.isFinite(vol) ? vol : 0);
              const prevScore = spotBestScore.get(baseToken.name) ?? -1;
              if (rankScore > prevScore) {
                spotBestScore.set(baseToken.name, rankScore);
                spotPricesUsd[baseToken.name] = px;
              }
            }
          }

          const agentAddrLower = agentAccount?.address.toLowerCase() ?? null;
          const agentIsMainWallet = agentAddrLower
            ? agentAddrLower === targetAddress.toLowerCase()
            : null;
          const agentAuthorized = agentAddrLower
            ? agentIsMainWallet ||
              (Array.isArray(extraAgents) &&
                extraAgents.some((a) => a.address?.toLowerCase() === agentAddrLower))
            : null;

          return normalizeHyperliquidPositionSnapshot({
            configured: true,
            network,
            addressSource,
            addressMasked: maskEthAddress(targetAddress),
            agentAddressMasked: agentAccount ? maskEthAddress(agentAccount.address) : null,
            agentAuthorized,
            agentIsMainWallet,
            userAbstraction: typeof userAbstractionRes === 'string' ? userAbstractionRes : null,
            checkedAt: Date.now(),
            latencyMs: Date.now() - startMs,
            perpState: perpState as Parameters<typeof normalizeHyperliquidPositionSnapshot>[0]['perpState'],
            spotState: spotState as Parameters<typeof normalizeHyperliquidPositionSnapshot>[0]['spotState'],
            openOrders: Array.isArray(openOrders)
              ? (openOrders as Parameters<typeof normalizeHyperliquidPositionSnapshot>[0]['openOrders'])
              : [],
            perpMarkPrices,
            spotPricesUsd,
            ...(perpState ? {} : { error: `${network === 'mainnet' ? 'Mainnet' : 'Testnet'} 仓位接口暂不可达，请稍后重试。` }),
          });
        },
      );

      // 15s cache: only cache successful snapshots so transient upstream outages recover immediately.
      if (!snapshot.error) {
        setBoundedCache(positionsCache, positionsCacheKey, {
          data: snapshot,
          expiresAt: Date.now() + 15_000,
        });
      }
      res.setHeader('X-Cache', 'MISS');
      return res.json(snapshot);
    } catch (err) {
      return res.status(502).json({
        error: `实时仓位状态查询失败：${err instanceof Error ? err.message : '上游网络异常'}`,
      });
    }
  });

  // Strictly read-only on-chain equity/PnL trend & fills/funding/ledger history endpoint
  app.get('/api/hyperliquid/account-history', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const rawNetwork = typeof req.query.network === 'string' ? req.query.network.trim().toLowerCase() : '';
    const defaultNetwork: AccountHistoryNetwork =
      process.env.HL_NETWORK?.trim().toLowerCase() === 'mainnet' ? 'mainnet' : 'testnet';
    const network: AccountHistoryNetwork =
      rawNetwork === 'mainnet' || rawNetwork === 'testnet' ? rawNetwork : defaultNetwork;

    const rawWatchAddress = typeof req.query.address === 'string' ? req.query.address.trim() : '';
    if (rawWatchAddress && !normalizeEthAddress(rawWatchAddress)) {
      return res.status(400).json({
        error: '观察地址格式无效，请输入 0x 开头的 42 位以太坊地址。',
      });
    }

    const envMainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const watchAddress = rawWatchAddress ? normalizeEthAddress(rawWatchAddress) : null;
    const targetAddress = watchAddress ?? envMainAddress;
    const addressSource = watchAddress ? 'watch' : envMainAddress ? 'env' : 'none';

    if (!targetAddress) {
      return res.json(
        normalizeAccountHistorySnapshot({
          configured: false,
          network,
          addressSource: 'none',
          addressMasked: null,
          rawPortfolio: null,
          rawFills: null,
          rawFunding: null,
          rawLedger: null,
          error: '尚未配置 HL_MAIN_ADDRESS，请在 Secrets 中配置主地址或在上方输入只读观察地址查看历史与净值趋势。',
        }),
      );
    }

    if (addressSource === 'env') {
      if (!TRADING_API_TOKEN) {
        return res.status(503).json({ error: '查询服务端账户历史与趋势需先在服务端配置 TRADING_API_TOKEN。' });
      }
      if (!tokensMatch(TRADING_API_TOKEN, readBearerToken(req))) {
        return res.status(401).json({ error: '缺少或无效的交易令牌（Authorization: Bearer <TRADING_API_TOKEN>）。' });
      }
    }

    const historyCacheKey = `${network}:${addressSource}:${targetAddress.toLowerCase()}`;
    const cachedHistory = accountHistoryCache.get(historyCacheKey);
    if (req.query.refresh !== '1' && cachedHistory && Date.now() < cachedHistory.expiresAt) {
      res.setHeader('X-Cache', 'HIT');
      return res.json(cachedHistory.data);
    }

    const startMs = Date.now();
    try {
      const snapshot = await singleflight.run(`account-history:${historyCacheKey}`, async () => {
        const infoUrl = infoUrlForNetwork(network);
        const now = Date.now();
        const fundingStartTime = now - 30 * 86_400_000;
        const ledgerStartTime = now - 90 * 86_400_000;

        const [rawPortfolio, rawFills, rawFunding, rawLedger] = await Promise.all([
          postHyperliquidAt<unknown>(infoUrl, { type: 'portfolio', user: targetAddress }, 6_000).catch(() => null),
          postHyperliquidAt<unknown>(infoUrl, { type: 'userFills', user: targetAddress }, 6_000).catch(() => null),
          postHyperliquidAt<unknown>(
            infoUrl,
            { type: 'userFunding', user: targetAddress, startTime: fundingStartTime },
            6_000,
          ).catch(() => null),
          postHyperliquidAt<unknown>(
            infoUrl,
            { type: 'userNonFundingLedgerUpdates', user: targetAddress, startTime: ledgerStartTime },
            6_000,
          ).catch(() => null),
        ]);

        const allUnavailable =
          rawPortfolio === null && rawFills === null && rawFunding === null && rawLedger === null;

        return normalizeAccountHistorySnapshot({
          configured: true,
          network,
          addressSource,
          addressMasked: maskEthAddress(targetAddress),
          rawPortfolio,
          rawFills,
          rawFunding,
          rawLedger,
          latencyMs: Date.now() - startMs,
          ...(allUnavailable
            ? { error: `${network === 'mainnet' ? 'Mainnet' : 'Testnet'} 历史与净值接口暂不可达，请稍后重试。` }
            : {}),
        });
      });

      if (!snapshot.error) {
        setBoundedCache(accountHistoryCache, historyCacheKey, {
          data: snapshot,
          expiresAt: Date.now() + 20_000,
        });
      }
      res.setHeader('X-Cache', 'MISS');
      return res.json(snapshot);
    } catch (err) {
      return res.status(502).json({
        error: `历史与净值趋势查询失败：${err instanceof Error ? err.message : '上游网络异常'}`,
      });
    }
  });

  app.post('/api/hyperliquid/testnet-smoke', requireTradingAuth, async (req, res) => {
    await withTradingLock(res, async () => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.body?.network ?? req.query?.network, 'testnet');
    if (blockIfMainnetTradingDisabled(network, res, 'testnet-smoke')) return;
    const isTestnet = network === 'testnet';
    const rawCoin = typeof req.body?.coin === 'string' ? req.body.coin : 'ETH';
    const coin = sanitizeCoinSymbol(rawCoin);
    if (!coin) {
      return res.status(400).json({ error: '无效的交易标的符号，仅支持 1-16 位字母/数字组合。' });
    }

    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (!mainAddress || !agentKey) {
      logTradingEvent({ action: res.req.path, network, ok: false, error: 'missing_credentials' });
      return res.status(400).json({
        error: '服务端未检测到有效的 HL_MAIN_ADDRESS 或 HL_AGENT_PRIVATE_KEY，请在 Secrets 中配置后重试。',
      });
    }

    const startMs = Date.now();
    try {
      const transport = new HttpTransport({ isTestnet });
      const info = new InfoClient({ transport });
      const wallet = privateKeyToAccount(agentKey);
      const exchange = new ExchangeClient({ wallet, transport });

      const [perpMetaRaw, bookRaw, perpStateBefore, spotStateBefore, openOrdersBefore, extraAgents] =
        await Promise.all([
          info.metaAndAssetCtxs(),
          info.l2Book({ coin }),
          info.clearinghouseState({ user: mainAddress }),
          info.spotClearinghouseState({ user: mainAddress }).catch(() => null),
          info.openOrders({ user: mainAddress }).catch(() => []),
          info.extraAgents({ user: mainAddress }).catch(() => []),
        ]);

      const [perpMeta, perpCtxs] = perpMetaRaw;
      const assetIndex = perpMeta.universe.findIndex((u) => u.name === coin && !u.isDelisted);
      if (assetIndex < 0 || !perpCtxs[assetIndex]) {
        return res.status(404).json({ error: `${networkLabel(network)} 未找到活跃永续合约 ${coin}` });
      }

      const szDecimals = perpMeta.universe[assetIndex].szDecimals;
      const markPx = Number(perpCtxs[assetIndex].markPx ?? 0);
      const bestBid = Number(bookRaw?.levels?.[0]?.[0]?.px ?? 0);

      const usdcSpot = spotStateBefore?.balances?.find((b) => b.coin === 'USDC');
      const perpAcctVal = Number(perpStateBefore.marginSummary?.accountValue ?? 0);
      const perpWithdrawable = Number(perpStateBefore.withdrawable ?? 0);
      const spotUsdcTotal = Number(usdcSpot?.total ?? 0);

      const agentAddrLower = wallet.address.toLowerCase();
      const agentAuthorized =
        agentAddrLower === mainAddress.toLowerCase() ||
        (Array.isArray(extraAgents) &&
          extraAgents.some((a) => a.address?.toLowerCase() === agentAddrLower));

      const spec = computeSafeSmokeOrderSpec({ markPx, bestBid, szDecimals });
      if (!spec) {
        return res.status(422).json({ error: `无法为 ${coin} 计算有效 ${networkLabel(network)} 挂单精度。` });
      }

      const leverageCheck = { attempted: true, ok: false, message: '' };
      try {
        await exchange.updateLeverage({ asset: assetIndex, isCross: true, leverage: 2 });
        leverageCheck.ok = true;
        leverageCheck.message = `已设置 ${coin} 全仓 2x 杠杆`;
      } catch (err) {
        leverageCheck.message = err instanceof Error ? err.message : '杠杆设置失败';
      }

      let orderStatus: TestnetSmokeReport['orderStep']['status'] = 'rejected';
      let oid: number | null = null;
      let verifiedInOpenOrders = false;
      let cancelConfirmed = false;
      let orderMsg = '';

      try {
        const orderRes = await exchange.order({
          orders: [
            {
              a: assetIndex,
              b: true,
              p: spec.limitPx,
              s: spec.sz,
              r: false,
              t: { limit: { tif: 'Alo' } },
            },
          ],
          grouping: 'na',
        });

        const first = orderRes.response.data.statuses[0];
        if (first && typeof first === 'object' && 'resting' in first) {
          oid = first.resting.oid;
          const ordersAfterPlace = await info.openOrders({ user: mainAddress }).catch(() => []);
          verifiedInOpenOrders =
            Array.isArray(ordersAfterPlace) && ordersAfterPlace.some((o) => o.oid === oid);

          await exchange.cancel({ cancels: [{ a: assetIndex, o: oid }] });
          const ordersAfterCancel = await info.openOrders({ user: mainAddress }).catch(() => []);
          const stillExists =
            Array.isArray(ordersAfterCancel) && ordersAfterCancel.some((o) => o.oid === oid);
          cancelConfirmed = !stillExists;
          orderStatus = 'resting_then_canceled';
          orderMsg = `${networkLabel(network)} ALO 限价买单挂单成功 (OID ${oid})，并已完成自动撤单回执校验`;
        } else if (first && typeof first === 'object' && 'filled' in first) {
          oid = first.filled.oid;
          orderStatus = 'filled';
          orderMsg = `订单意外成交 (OID ${oid}, avgPx=${first.filled.avgPx})`;
        } else {
          const maybeErr = first as { error?: string } | undefined;
          orderMsg = maybeErr?.error || `返回状态: ${JSON.stringify(first)}`;
        }
      } catch (err) {
        orderMsg = err instanceof Error ? err.message : '签名下单失败';
      }

      const openOrdersEnd = await info.openOrders({ user: mainAddress }).catch(() => []);

      const scheduleCancelCheck = { supported: false, message: '' };
      let dmsClearFailed = false;
      try {
        await exchange.scheduleCancel({ time: Date.now() + 90_000 });
        try {
          await exchange.scheduleCancel();
        } catch {
          // Retry clearing once so we never leave an armed Dead-Man Switch behind.
          await exchange.scheduleCancel();
        }
        scheduleCancelCheck.supported = true;
        scheduleCancelCheck.message = 'Dead-Man Switch (scheduleCancel) 验证通过并已清理';
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'scheduleCancel 未满足累计成交门槛';
        // Check if clearing failed after arming succeeded
        if (scheduleCancelCheck.supported === false && /cancel|clear|timeout|network/i.test(msg)) {
          try {
            await exchange.scheduleCancel();
          } catch {
            dmsClearFailed = true;
          }
        }
        scheduleCancelCheck.message = dmsClearFailed
          ? `严重警告：scheduleCancel 清理失败，90s 倒计时可能仍生效（${msg}）`
          : msg;
      }

      invalidateTradingCaches(network);

      const report: TestnetSmokeReport = {
        ok: orderStatus === 'resting_then_canceled' && cancelConfirmed && !dmsClearFailed,
        network,
        coin,
        assetIndex,
        checkedAt: Date.now(),
        latencyMs: Date.now() - startMs,
        mainAddressMasked: maskEthAddress(mainAddress),
        agentAddressMasked: maskEthAddress(wallet.address),
        agentAuthorized,
        accountBefore: {
          perpAccountValueUsd: perpAcctVal,
          perpWithdrawableUsd: perpWithdrawable,
          spotUsdcTotal,
          openOrdersCount: Array.isArray(openOrdersBefore) ? openOrdersBefore.length : 0,
        },
        leverageCheck,
        orderStep: {
          side: 'buy',
          tif: 'Alo',
          limitPx: spec.limitPx,
          sz: spec.sz,
          notionalUsd: spec.notionalUsd,
          status: orderStatus,
          oid,
          verifiedInOpenOrders,
          cancelConfirmed,
          remainingOpenOrders: Array.isArray(openOrdersEnd) ? openOrdersEnd.length : 0,
          message: orderMsg,
        },
        scheduleCancelCheck,
      };
      logTradingEvent({
        action: 'testnet-smoke',
        network,
        ok: report.ok,
        coin,
        orderStatus,
        oid,
        cancelConfirmed,
      });
      return res.json(report);
    } catch (err) {
      logTradingEvent({
        action: 'testnet-smoke',
        network,
        ok: false,
        coin,
        error: err instanceof Error ? err.message : String(err),
      });
      return res.status(502).json({
        ok: false,
        network,
        error: `${networkLabel(network)} 签名闭环验证异常：${err instanceof Error ? err.message : '未知错误'}`,
      });
    }
    });
  });

  async function collectTestnetArbState(
    mainAddress: `0x${string}` | null,
    targetNotionalUsd = 25,
    network: HyperliquidNetwork = 'testnet',
    extraCoin?: string,
  ) {
    const transport = new HttpTransport({ isTestnet: network === 'testnet', timeout: 6_000 });
    const info = new InfoClient({ transport });

    const [
      perpMetaRaw,
      spotMetaRaw,
      perpState,
      spotState,
      openOrders,
      fills,
      fundingUpdates,
      userAbstractionRes,
    ] = await Promise.all([
      info.metaAndAssetCtxs(),
      info.spotMetaAndAssetCtxs().catch(() => null),
      mainAddress
        ? postHyperliquid<Awaited<ReturnType<InfoClient['clearinghouseState']>>>(
            { type: 'clearinghouseState', user: mainAddress },
            6_500,
            network,
          ).catch(() => null)
        : null,
      mainAddress
        ? postHyperliquid<Awaited<ReturnType<InfoClient['spotClearinghouseState']>>>(
            { type: 'spotClearinghouseState', user: mainAddress },
            6_500,
            network,
          ).catch(() => null)
        : null,
      mainAddress ? info.openOrders({ user: mainAddress }).catch(() => []) : [],
      mainAddress ? info.userFills({ user: mainAddress }).catch(() => []) : [],
      mainAddress
        ? info.userFunding({ user: mainAddress, startTime: Date.now() - 14 * 86_400_000 }).catch(() => [])
        : [],
      mainAddress ? info.userAbstraction({ user: mainAddress }).catch(() => null) : null,
    ]);

    const [perpMeta, perpCtxs] = perpMetaRaw;
    const spotMeta = spotMetaRaw?.[0] ?? null;
    const spotCtxs = spotMetaRaw?.[1] ?? null;

    const spotByBaseCoin = new Map<
      string,
      { spotPairDisplay: string; spotDayNtlVlmUsd: number; spotMidPx: number }
    >();
    if (spotMeta && spotCtxs) {
      const tokenByIndex = new Map(spotMeta.tokens.map((t) => [t.index, t]));
      const spotCtxByCoin = new Map<string, Record<string, unknown>>();
      for (const ctx of spotCtxs as Array<Record<string, unknown>>) {
        if (ctx && typeof ctx.coin === 'string') {
          spotCtxByCoin.set(ctx.coin, ctx);
        }
      }
      const perpCoinSet = new Set(perpMeta.universe.map((u) => u.name));
      for (let i = 0; i < spotMeta.universe.length; i += 1) {
        const sp = spotMeta.universe[i];
        if (!sp || sp.tokens.length < 2) continue;
        const base = tokenByIndex.get(sp.tokens[0])?.name;
        const quote = tokenByIndex.get(sp.tokens[1])?.name;
        if (quote !== 'USDC' || !base) continue;
        const normCoin =
          !perpCoinSet.has(base) && base.startsWith('U') && base.length > 1 ? base.slice(1) : base;
        const sctx =
          spotCtxByCoin.get(sp.name) ??
          (spotCtxs[sp.index] as Record<string, unknown> | undefined) ??
          (spotCtxs[i] as Record<string, unknown> | undefined);
        const dayVol = Math.round(Number(sctx?.dayNtlVlm ?? 0));
        const existing = spotByBaseCoin.get(normCoin);
        if (!existing || dayVol > existing.spotDayNtlVlmUsd) {
          spotByBaseCoin.set(normCoin, {
            spotPairDisplay: `${base}/${quote}`,
            spotDayNtlVlmUsd: dayVol,
            spotMidPx: Number(sctx?.midPx ?? sctx?.markPx ?? 0),
          });
        }
      }
    }

    const activeOrdersArr = Array.isArray(openOrders) ? openOrders : [];
    const positionCoins = (perpState?.assetPositions ?? [])
      .filter((p) => Math.abs(Number(p.position?.szi ?? 0)) > 1e-8)
      .map((p) => String(p.position?.coin ?? ''))
      .filter(Boolean);
    const openOrderCoins = activeOrdersArr
      .map((o) => String(o.coin ?? ''))
      .filter(Boolean);

    const scanCoins = selectDynamicArbScanCoins({
      perpUniverse: perpMeta.universe,
      perpCtxs,
      positionCoins,
      openOrderCoins,
      extraCoin,
      maxCoins: 28,
    });

    const activeMetaList = scanCoins.map((coin) => {
      const idx = perpMeta.universe.findIndex((u) => u.name === coin && !u.isDelisted);
      return idx >= 0 ? { coin, idx, u: perpMeta.universe[idx], ctx: perpCtxs[idx] } : null;
    }).filter((x): x is NonNullable<typeof x> => Boolean(x));

    const books = await mapWithConcurrency(
      activeMetaList,
      6,
      (item) => info.l2Book({ coin: item.coin }).catch(() => null),
    );

    const candidates: TestnetArbCandidateInput[] = [];
    for (let i = 0; i < activeMetaList.length; i += 1) {
      const item = activeMetaList[i];
      const book = books[i];
      const bestBid = Number(book?.levels?.[0]?.[0]?.px ?? 0);
      const bestAsk = Number(book?.levels?.[1]?.[0]?.px ?? 0);
      const spotMatch = spotByBaseCoin.get(item.coin);
      candidates.push({
        coin: item.coin,
        assetIndex: item.idx,
        szDecimals: item.u.szDecimals,
        maxLeverage: item.u.maxLeverage,
        markPx: Number(item.ctx?.markPx ?? 0),
        oraclePx: Number(item.ctx?.oraclePx ?? 0),
        fundingHourly: Number(item.ctx?.funding ?? 0),
        dayNtlVlmUsd: Number(item.ctx?.dayNtlVlm ?? 0),
        openInterestUsd: Number(item.ctx?.openInterest ?? 0) * Number(item.ctx?.markPx ?? 0),
        bestBid,
        bestAsk,
        spotPairDisplay: spotMatch?.spotPairDisplay ?? null,
        spotDayNtlVlmUsd: spotMatch?.spotDayNtlVlmUsd ?? 0,
        spotMidPx: spotMatch?.spotMidPx ?? 0,
      });
    }

    const opportunities = rankTestnetArbitrageOpportunities(candidates, targetNotionalUsd, network);
    const fillsWindowStart = Date.now() - 14 * 86_400_000;
    const recentWindowFills = (Array.isArray(fills) ? fills : []).filter(
      (f) => Number(f.time ?? 0) >= fillsWindowStart,
    );
    const performance = summarizeArbitragePerformance({
      perpPositions: perpState?.assetPositions,
      fills: recentWindowFills,
      openOrdersCount: activeOrdersArr.length,
      fundingUpdates: Array.isArray(fundingUpdates) ? fundingUpdates : [],
    });

    const spotUsdcRow = spotState?.balances?.find((b) => b.coin === 'USDC');
    const spotUsdc = Number(spotUsdcRow?.total ?? 0);
    const spotUsdcHold = Number(spotUsdcRow?.hold ?? 0);
    const perpAccountValueUsd = Number(perpState?.marginSummary?.accountValue ?? 0);
    const perpMarginUsedUsd = Number(perpState?.marginSummary?.totalMarginUsed ?? 0);
    const userAbstraction = typeof userAbstractionRes === 'string' ? userAbstractionRes : null;
    const isUnifiedSpotMargin =
      isUnifiedAccountMode(userAbstraction) ||
      (spotUsdcHold > 0 &&
        perpMarginUsedUsd > 0 &&
        spotUsdcHold >= perpMarginUsedUsd * 0.85 &&
        Math.abs(perpAccountValueUsd - perpMarginUsedUsd) <= Math.max(2, perpMarginUsedUsd * 0.05));
    const effectiveMarginCollateralUsd = isUnifiedSpotMargin
      ? Math.max(perpAccountValueUsd, spotUsdc + performance.totalUnrealizedPnlUsd)
      : perpAccountValueUsd;
    const marginUtilizationPct =
      effectiveMarginCollateralUsd > 0
        ? Number(((perpMarginUsedUsd / effectiveMarginCollateralUsd) * 100).toFixed(2))
        : 0;

    return {
      opportunities,
      performance,
      openOrders: activeOrdersArr.map((o) => ({
        coin: o.coin,
        oid: o.oid,
        side: o.side,
        limitPx: o.limitPx,
        sz: o.sz,
        timestamp: o.timestamp,
        reduceOnly: Boolean((o as { reduceOnly?: boolean }).reduceOnly),
      })),
      balances: {
        spotUsdcTotal: spotUsdc,
        perpAccountValueUsd,
        effectiveMarginCollateralUsd: Number(effectiveMarginCollateralUsd.toFixed(2)),
        userAbstraction,
        marginUtilizationPct,
      },
      perpMeta,
      perpCtxs,
    };
  }

  app.get('/api/hyperliquid/testnet-arb/scan', requireTradingAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.query?.network, 'testnet');
    const notionalUsd = Math.max(
      15,
      Math.min(MAX_SINGLE_LEG_NOTIONAL_USD, parseFiniteParam(req.query?.notionalUsd, 25)),
    );
    const pairLegNotionalUsd = Math.max(
      25,
      Math.min(
        MAX_PAIR_LEG_NOTIONAL_USD,
        parseFiniteParam(req.query?.pairLegNotionalUsd, Math.max(50, notionalUsd)),
      ),
    );
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const scanCacheKey = `${network}:${notionalUsd}:${pairLegNotionalUsd}:${mainAddress ?? 'none'}`;
    const cachedScan = testnetScanCache.get(scanCacheKey);
    if (req.query.refresh !== '1' && cachedScan && Date.now() < cachedScan.expiresAt) {
      res.setHeader('X-Cache', 'HIT');
      return res.json(cachedScan.data);
    }

    const startMs = Date.now();
    try {
      const state = await collectTestnetArbState(mainAddress, notionalUsd, network);
      const payload = {
        ok: true,
        network,
        checkedAt: Date.now(),
        latencyMs: Date.now() - startMs,
        notionalUsd,
        pairLegNotionalUsd,
        opportunities: state.opportunities,
        fundingPair: buildDeltaNeutralFundingPair(state.opportunities, pairLegNotionalUsd),
        performance: state.performance,
        openOrders: state.openOrders,
        balances: state.balances,
      };
      // A scan costs ~12 l2Book calls; 5s cache stops button-mashing from draining the IP budget.
      setBoundedCache(testnetScanCache, scanCacheKey, { data: payload, expiresAt: Date.now() + 5_000 });
      res.setHeader('X-Cache', 'MISS');
      return res.json(payload);
    } catch (err) {
      return res.status(502).json({
        ok: false,
        network,
        error: `${networkLabel(network)} 套利机会扫描失败：${err instanceof Error ? err.message : '网络异常'}`,
      });
    }
  });

  app.post('/api/hyperliquid/testnet-arb/execute', requireTradingAuth, async (req, res) => {
    await withTradingLock(res, async () => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.body?.network ?? req.query?.network, 'testnet');
    if (blockIfMainnetTradingDisabled(network, res, 'testnet-arb/execute')) return;
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (!mainAddress || !agentKey) {
      logTradingEvent({ action: res.req.path, network, ok: false, error: 'missing_credentials' });
      return res.status(400).json({
        ok: false,
        error: '服务端未配置有效的 HL_MAIN_ADDRESS 或 HL_AGENT_PRIVATE_KEY。',
      });
    }

    const rawCoin = typeof req.body?.coin === 'string' ? req.body.coin : 'BTC';
    const coin = sanitizeCoinSymbol(rawCoin);
    if (!coin) {
      return res.status(400).json({ ok: false, error: '无效的交易标的符号。' });
    }
    const notionalUsd = Math.max(
      15,
      Math.min(MAX_SINGLE_LEG_NOTIONAL_USD, parseFiniteParam(req.body?.notionalUsd, 100)),
    );
    const requestedLeverage = clampControlledLeverage(
      req.body?.leverage,
      DEFAULT_CONTROLLED_LEVERAGE,
    );

    try {
      const transport = new HttpTransport({ isTestnet: network === 'testnet', timeout: 6_000 });
      const info = new InfoClient({ transport });
      const wallet = privateKeyToAccount(agentKey);
      const exchange = new ExchangeClient({ wallet, transport });

      const initialState = await collectTestnetArbState(mainAddress, notionalUsd, network, coin);
      if (initialState.balances.marginUtilizationPct >= 65) {
        logTradingEvent({
          action: 'testnet-arb/execute',
          network,
          ok: false,
          coin,
          error: 'margin_breaker_tripped',
          marginUtilizationPct: initialState.balances.marginUtilizationPct,
        });
        void notificationService.send({
          category: 'risk',
          level: 'warn',
          network,
          coin,
          title: '65% 保证金熔断阻断新开仓',
          message: `当前保证金占用率 ${initialState.balances.marginUtilizationPct.toFixed(1)}% 已触及 65% 红线，已拒绝 ${coin} ALO 新开仓。`,
          dedupeKey: `margin-breaker:${network}:${coin}`,
        });
        return res.status(422).json({
          ok: false,
          network,
          error: `当前保证金占用率 ${initialState.balances.marginUtilizationPct.toFixed(1)}% 已触及 65% 熔断红线，已阻断新开仓，请先减仓或补充保证金。`,
        });
      }
      const targetOpp = initialState.opportunities.find((o) => o.coin === coin);
      if (!targetOpp) {
        return res.status(404).json({
          ok: false,
          error: `${networkLabel(network)} 上未找到足够流动性的 ${coin} 永续做市/基差机会`,
        });
      }

      // Cancel existing open orders for this coin first so quotes stay clean & bounded
      const coinExistingOrders = initialState.openOrders.filter((o) => o.coin === coin);
      if (coinExistingOrders.length > 0) {
        await cancelOrdersResilient(
          exchange,
          coinExistingOrders.map((o) => ({ a: targetOpp.assetIndex, o: o.oid })),
        );
      }

      const perpUniv = initialState.perpMeta.universe[targetOpp.assetIndex];
      const targetLev = clampControlledLeverage(
        requestedLeverage,
        DEFAULT_CONTROLLED_LEVERAGE,
        perpUniv?.maxLeverage,
      );
      await exchange
        .updateLeverage({ asset: targetOpp.assetIndex, isCross: true, leverage: targetLev })
        .catch(() => null);

      // Re-fetch top-of-book right before ALO submission
      const freshBook = await info.l2Book({ coin });
      const bestBid = Number(freshBook?.levels?.[0]?.[0]?.px ?? targetOpp.bestBid);
      const bestAsk = Number(freshBook?.levels?.[1]?.[0]?.px ?? targetOpp.bestAsk);
      const freshQuotes = buildSafeAloSpreadQuotes({
        bestBid,
        bestAsk,
        markPx: targetOpp.markPx,
        oraclePx: targetOpp.oraclePx,
        szDecimals: targetOpp.szDecimals,
        targetNotionalUsd: notionalUsd,
        targetGrossSpreadBps: targetOpp.grossCaptureBps,
        oracleBasisBps: targetOpp.oracleBasisBps,
      });
      if (!freshQuotes || freshQuotes.netCaptureAfterMakerFeesBps <= 0) {
        return res.status(422).json({
          ok: false,
          error: `最新盘口扣费净点差不足，无法为 ${coin} 生成正期望 ALO 报价。`,
        });
      }

      const placedOids: Array<{ side: 'buy' | 'sell'; oid: number | null; status: string; px: string }> = [];
      const submitLeg = (isBuy: boolean, pxStr: string) =>
        submitOrderSafe(exchange, {
          orders: [
            {
              a: targetOpp.assetIndex,
              b: isBuy,
              p: pxStr,
              s: freshQuotes.quoteSz,
              r: false,
              t: { limit: { tif: 'Alo' } },
            },
          ],
          grouping: 'na',
        });

      const legs: Array<{ isBuy: boolean; label: 'buy' | 'sell'; pxStr: string }> = [
        { isBuy: true, label: 'buy', pxStr: freshQuotes.quoteBidPx },
        { isBuy: false, label: 'sell', pxStr: freshQuotes.quoteAskPx },
      ];

      for (const leg of legs) {
        let pxToSend = leg.pxStr;
        let st: unknown = await submitLeg(leg.isBuy, pxToSend);
        const maybeErr = (st as { error?: string } | null)?.error;
        if (typeof maybeErr === 'string' && /post only/i.test(maybeErr)) {
          const factor = leg.isBuy ? 0.9994 : 1.0006;
          pxToSend = formatHyperliquidPrice(Number(pxToSend) * factor, targetOpp.szDecimals, false);
          st = await submitLeg(leg.isBuy, pxToSend);
        }
        const statusObj = st as
          | { resting?: { oid: number }; filled?: { oid: number }; error?: string }
          | string
          | null;
        if (statusObj && typeof statusObj === 'object' && 'resting' in statusObj && statusObj.resting) {
          placedOids.push({ side: leg.label, oid: statusObj.resting.oid, status: 'resting', px: pxToSend });
        } else if (statusObj && typeof statusObj === 'object' && 'filled' in statusObj && statusObj.filled) {
          placedOids.push({ side: leg.label, oid: statusObj.filled.oid, status: 'filled', px: pxToSend });
        } else {
          const errText =
            statusObj && typeof statusObj === 'object' && 'error' in statusObj
              ? String(statusObj.error)
              : JSON.stringify(statusObj);
          placedOids.push({ side: leg.label, oid: null, status: `rejected:${errText}`, px: pxToSend });
        }
      }

      invalidateTradingCaches(network);
      const finalState = await collectTestnetArbState(mainAddress, notionalUsd, network);
      const liveLegs = placedOids.filter((x) => x.status === 'resting' || x.status === 'filled').length;
      // Both legs must rest/fill: reporting ok for one leg hides a naked directional position.
      const bothLegsLive = placedOids.length === 2 && liveLegs === 2;
      const legSummary = placedOids.map((x) => `${x.side}=${x.status}`).join('；');
      logTradingEvent({
        action: 'testnet-arb/execute',
        network,
        ok: bothLegsLive,
        coin,
        leverage: targetLev,
        liveLegs,
        legs: placedOids.map((x) => ({ side: x.side, status: x.status, px: x.px })),
      });
      void notificationService.send({
        category: bothLegsLive ? 'execution' : 'risk',
        level: bothLegsLive ? 'info' : 'warn',
        network,
        coin,
        title: bothLegsLive ? 'ALO 双向布局挂单成功' : 'ALO 布局单腿异常告警',
        message: bothLegsLive
          ? `买 ${freshQuotes.quoteBidPx} / 卖 ${freshQuotes.quoteAskPx}，数量 ${freshQuotes.quoteSz}（约 $${freshQuotes.quoteNotionalUsd} · ${targetLev}x）`
          : `仅 ${liveLegs}/2 条腿生效（${legSummary}），请注意单腿敞口`,
      });

      return res.json({
        ok: bothLegsLive,
        network,
        coin,
        leverage: targetLev,
        strategyLabel: targetOpp.strategyLabel,
        quotes: freshQuotes,
        placedOids,
        openOrders: finalState.openOrders,
        performance: finalState.performance,
        balances: finalState.balances,
        message: bothLegsLive
          ? `${coin}-USD 已在 ${networkLabel(network)} 提交双向 ALO 套利报价（买 ${freshQuotes.quoteBidPx} / 卖 ${freshQuotes.quoteAskPx}，数量 ${freshQuotes.quoteSz}，约 $${freshQuotes.quoteNotionalUsd} · ${targetLev}x 杠杆）。`
          : `仅 ${liveLegs}/2 条腿成功挂出，可能存在单腿敞口，请立即核对并在需要时执行一键平仓。明细：${legSummary}`,
      });
    } catch (err) {
      logTradingEvent({
        action: 'testnet-arb/execute',
        network,
        ok: false,
        coin,
        error: err instanceof Error ? err.message : String(err),
      });
      return res.status(502).json({
        ok: false,
        network,
        error: `${networkLabel(network)} ALO 套利挂单失败：${err instanceof Error ? err.message : '未知错误'}`,
      });
    }
    });
  });

  app.post('/api/hyperliquid/testnet-arb/flatten', requireTradingAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.body?.network ?? req.query?.network, 'testnet');
    if (blockIfMainnetTradingDisabled(network, res, 'testnet-arb/flatten')) return;
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (!mainAddress || !agentKey) {
      logTradingEvent({ action: res.req.path, network, ok: false, error: 'missing_credentials' });
      return res.status(400).json({
        ok: false,
        error: '服务端未配置有效的 HL_MAIN_ADDRESS 或 HL_AGENT_PRIVATE_KEY。',
      });
    }

    // Emergency kill-switch: immediately abort in-flight harvest loops AND stop any auto-arb loop on this network
    // BEFORE waiting for the trading lock so no background cycle can re-open positions after flatten.
    flattenEpoch += 1;
    if (autoArbRunner.running && autoArbRunner.network === network) {
      stopAutoArbLoop(`紧急熔断全撤全平触发，${networkLabel(network)} 自动套利引擎已联动停机。`);
    }

    await withTradingLock(res, async () => {

    try {
      const transport = new HttpTransport({ isTestnet: network === 'testnet', timeout: 6_000 });
      const info = new InfoClient({ transport });
      const wallet = privateKeyToAccount(agentKey);
      const exchange = new ExchangeClient({ wallet, transport });

      // Never swallow errors on openOrders or clearinghouseState: a kill-switch must fail loudly if state is unreadable.
      const [perpMetaRaw, spotMetaRaw, openOrdersBefore, perpStateBefore] = await Promise.all([
        info.metaAndAssetCtxs(),
        info.spotMetaAndAssetCtxs().catch(() => null),
        info.openOrders({ user: mainAddress }),
        info.clearinghouseState({ user: mainAddress }),
      ]);
      const [perpMeta, perpCtxs] = perpMetaRaw;
      const spotAssetIdByName = new Map<string, number>();
      if (spotMetaRaw) {
        const [spotMeta] = spotMetaRaw;
        for (const sp of spotMeta.universe) {
          if (sp && typeof sp.name === 'string') {
            spotAssetIdByName.set(sp.name, 10_000 + sp.index);
          }
        }
      }

      let canceledOrdersCount = 0;
      let cancelFailure: string | null = null;
      if (Array.isArray(openOrdersBefore) && openOrdersBefore.length > 0) {
        const cancels: Array<{ a: number; o: number }> = [];
        const unmapped: string[] = [];
        for (const o of openOrdersBefore) {
          const perpIdx = perpMeta.universe.findIndex((u) => u.name === o.coin);
          if (perpIdx >= 0) {
            cancels.push({ a: perpIdx, o: o.oid });
          } else {
            const spotAssetId = spotAssetIdByName.get(o.coin);
            if (spotAssetId !== undefined) {
              cancels.push({ a: spotAssetId, o: o.oid });
            } else {
              unmapped.push(`${o.coin}#${o.oid}`);
            }
          }
        }
        if (cancels.length > 0) {
          const cancelRes = await cancelOrdersResilient(exchange, cancels);
          canceledOrdersCount = cancelRes.canceledCount;
          if (cancelRes.errors.length > 0) {
            cancelFailure = cancelRes.errors.join('；');
          }
        }
        if (unmapped.length > 0) {
          cancelFailure = [cancelFailure, `未匹配资产挂单: ${unmapped.join(', ')}`]
            .filter(Boolean)
            .join('；');
        }
      }

      const closedPositions: Array<{ coin: string; closedSz: string; status: string }> = [];
      const activePositions = (perpStateBefore?.assetPositions ?? []).filter(
        (p) => Math.abs(Number(p.position?.szi ?? 0)) > 0,
      );

      for (const pos of activePositions) {
        const coin = String(pos.position?.coin ?? '');
        const szi = Number(pos.position?.szi ?? 0);
        if (!coin || szi === 0) continue;
        const assetIdx = perpMeta.universe.findIndex((u) => u.name === coin);
        if (assetIdx < 0) continue;
        const szDecimals = perpMeta.universe[assetIdx].szDecimals;
        const markPx = Number(perpCtxs[assetIdx]?.markPx ?? 0);
        const book = await info.l2Book({ coin }).catch(() => null);
        const bestBid = Number(book?.levels?.[0]?.[0]?.px ?? markPx);
        const bestAsk = Number(book?.levels?.[1]?.[0]?.px ?? markPx);
        const isClosingShort = szi < 0;
        const rawClosePx = isClosingShort
          ? (bestAsk > 0 ? bestAsk : markPx) * 1.012
          : (bestBid > 0 ? bestBid : markPx) * 0.988;
        const limitPx = formatHyperliquidPrice(rawClosePx, szDecimals, false);
        const closeSz = Math.abs(szi).toFixed(szDecimals);

        const firstStatus = await submitOrderSafe(exchange, {
          orders: [
            {
              a: assetIdx,
              b: isClosingShort,
              p: limitPx,
              s: closeSz,
              r: true,
              t: { limit: { tif: 'Ioc' } },
            },
          ],
          grouping: 'na',
        });
        let closeStatus: string;
        if (
          firstStatus &&
          typeof firstStatus === 'object' &&
          'filled' in firstStatus &&
          (firstStatus as { filled?: { totalSz?: string; avgPx?: string } }).filled
        ) {
          const filledObj = (firstStatus as { filled: { totalSz?: string; avgPx?: string } }).filled;
          const filledSz = Number(filledObj.totalSz ?? 0);
          const requestedSz = Number(closeSz);
          closeStatus =
            Number.isFinite(filledSz) && Math.abs(filledSz - requestedSz) <= 1e-9
              ? `filled@${filledObj.avgPx}`
              : `partial:${filledSz}/${requestedSz}@${filledObj.avgPx}`;
        } else {
          const errText =
            firstStatus && typeof firstStatus === 'object' && 'error' in firstStatus
              ? String((firstStatus as { error: unknown }).error)
              : JSON.stringify(firstStatus);
          closeStatus = `error:${errText}`;
        }
        closedPositions.push({ coin, closedSz: closeSz, status: closeStatus });
      }

      invalidateTradingCaches(network);
      const finalState = await collectTestnetArbState(mainAddress, 25, network);
      const failedCloses = closedPositions.filter((p) => !p.status.startsWith('filled@'));
      const remainingOpenOrders = finalState.openOrders.length;
      const remainingPositions = finalState.performance.openPositionsCount;
      const flattenClean =
        failedCloses.length === 0 &&
        !cancelFailure &&
        remainingOpenOrders === 0 &&
        remainingPositions === 0;
      logTradingEvent({
        action: 'testnet-arb/flatten',
        network,
        ok: flattenClean,
        canceledOrders: canceledOrdersCount,
        closedPositions,
        cancelFailure,
        remainingOpenOrders,
        remainingPositions,
      });
      void notificationService.send({
        category: 'risk',
        level: flattenClean ? 'warn' : 'critical',
        network,
        title: flattenClean ? '紧急熔断平仓完成' : '紧急熔断存在残余风险',
        message: flattenClean
          ? `已撤单 ${canceledOrdersCount} 笔，平仓 ${closedPositions.length} 个永续持仓，账户已确认归零。`
          : `残余挂单 ${remainingOpenOrders} 笔 / 残余持仓 ${remainingPositions} 个；撤单异常: ${cancelFailure ?? '无'}；未确认平仓 ${failedCloses.length}/${closedPositions.length} 个，请立即人工核查！`,
      });
      return res.json({
        ok: flattenClean,
        network,
        canceledOrdersCount,
        closedPositions,
        openOrders: finalState.openOrders,
        performance: finalState.performance,
        balances: finalState.balances,
        message: flattenClean
          ? `已撤清 ${canceledOrdersCount} 笔挂单，平仓 ${closedPositions.length} 个 ${networkLabel(network)} 永续持仓（链上零残留）。`
          : [
              cancelFailure ? `撤单异常（${cancelFailure}）` : null,
              failedCloses.length > 0
                ? `${failedCloses.length}/${closedPositions.length} 个持仓平仓未确认：${failedCloses
                    .map((p) => `${p.coin}(${p.status})`)
                    .join('；')}`
                : null,
              remainingOpenOrders > 0 || remainingPositions > 0
                ? `链上仍有 ${remainingOpenOrders} 笔挂单 / ${remainingPositions} 个持仓`
                : null,
              '请立即人工核对账户。',
            ]
              .filter(Boolean)
              .join(' '),
      });
    } catch (err) {
      logTradingEvent({
        action: 'testnet-arb/flatten',
        network,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return res.status(502).json({
        ok: false,
        network,
        error: `${networkLabel(network)} 一键撤单平仓失败：${err instanceof Error ? err.message : '未知错误'}`,
      });
    }
    });
  });

  app.post('/api/hyperliquid/testnet-arb/pair-deploy', requireTradingAuth, async (req, res) => {
    await withTradingLock(res, async () => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.body?.network ?? req.query?.network, 'testnet');
    if (blockIfMainnetTradingDisabled(network, res, 'testnet-arb/pair-deploy')) return;
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (!mainAddress || !agentKey) {
      logTradingEvent({ action: res.req.path, network, ok: false, error: 'missing_credentials' });
      return res.status(400).json({
        ok: false,
        error: '服务端未配置有效的 HL_MAIN_ADDRESS 或 HL_AGENT_PRIVATE_KEY。',
      });
    }

    const legNotionalUsd = Math.max(
      25,
      Math.min(MAX_PAIR_LEG_NOTIONAL_USD, parseFiniteParam(req.body?.legNotionalUsd, 100)),
    );
    const requestedLeverage = clampControlledLeverage(
      req.body?.leverage,
      DEFAULT_CONTROLLED_LEVERAGE,
    );
    const entryMode = req.body?.entryMode === 'ioc' ? 'ioc' : 'alo';

    try {
      const transport = new HttpTransport({ isTestnet: network === 'testnet', timeout: 8_000 });
      const info = new InfoClient({ transport });
      const wallet = privateKeyToAccount(agentKey);
      const exchange = new ExchangeClient({ wallet, transport });

      const initialState = await collectTestnetArbState(mainAddress, 25, network);
      if (initialState.balances.marginUtilizationPct >= 65) {
        logTradingEvent({
          action: 'testnet-arb/pair-deploy',
          network,
          ok: false,
          entryMode,
          error: 'margin_breaker_tripped',
          marginUtilizationPct: initialState.balances.marginUtilizationPct,
        });
        void notificationService.send({
          category: 'risk',
          level: 'warn',
          network,
          title: '65% 保证金熔断阻断双腿部署',
          message: `当前保证金占用率 ${initialState.balances.marginUtilizationPct.toFixed(1)}% 已触及 65% 红线，已拒绝双腿吃息新开仓。`,
          dedupeKey: `margin-breaker:${network}:pair`,
        });
        return res.status(422).json({
          ok: false,
          network,
          error: `当前保证金占用率 ${initialState.balances.marginUtilizationPct.toFixed(1)}% 已触及 65% 熔断红线，已阻断双腿新开仓，请先减仓或补充保证金。`,
        });
      }
      const pair = buildDeltaNeutralFundingPair(initialState.opportunities, legNotionalUsd);
      if (!pair) {
        return res.status(404).json({
          ok: false,
          error: `当前 ${networkLabel(network)} 未发现满足流动性与正负双边费率条件的 Delta 中性对冲组合。`,
        });
      }

      const legs = [pair.shortLeg, pair.longLeg];
      const preSziByCoin = new Map<string, number>();
      for (const p of initialState.performance.positions) {
        preSziByCoin.set(p.coin, p.szi);
      }

      const legResults: Array<{
        coin: string;
        side: 'short' | 'long';
        px: string;
        sz: string;
        tif: 'Alo' | 'Ioc';
        status: string;
        openedHere: boolean;
      }> = [];

      for (const leg of legs) {
        // Only skip when already positioned in the EXACT SAME direction (never skip opposite direction).
        const existingPos = initialState.performance.positions.find((p) => p.coin === leg.coin);
        const sameDirection =
          existingPos &&
          ((leg.side === 'short' && existingPos.szi < 0) ||
            (leg.side === 'long' && existingPos.szi > 0));
        if (existingPos && sameDirection && Math.abs(existingPos.positionValueUsd) >= legNotionalUsd * 0.7) {
          legResults.push({
            coin: leg.coin,
            side: leg.side,
            px: String(existingPos.entryPx),
            sz: String(Math.abs(existingPos.szi)),
            tif: entryMode === 'ioc' ? 'Ioc' : 'Alo',
            status: 'skipped:already_positioned',
            openedHere: false,
          });
          continue;
        }

        // Cancel existing resting orders for this coin before entering cleanly
        const coinOrders = initialState.openOrders.filter((o) => o.coin === leg.coin);
        if (coinOrders.length > 0) {
          await cancelOrdersResilient(
            exchange,
            coinOrders.map((o) => ({ a: leg.assetIndex, o: o.oid })),
          );
        }

        const legMaxLev = initialState.perpMeta.universe[leg.assetIndex]?.maxLeverage;
        const legLeverage = clampControlledLeverage(
          requestedLeverage,
          DEFAULT_CONTROLLED_LEVERAGE,
          legMaxLev,
        );
        await exchange
          .updateLeverage({ asset: leg.assetIndex, isCross: true, leverage: legLeverage })
          .catch(() => null);

        const freshBook = await info.l2Book({ coin: leg.coin });
        const bestBid = Number(freshBook?.levels?.[0]?.[0]?.px ?? leg.bestBid);
        const bestAsk = Number(freshBook?.levels?.[1]?.[0]?.px ?? leg.bestAsk);
        const isBuy = leg.side === 'long';

        let pxToSend: string;
        let tif: 'Alo' | 'Ioc';
        if (entryMode === 'ioc') {
          tif = 'Ioc';
          const slipPx = isBuy ? bestAsk * 1.003 : bestBid * 0.997;
          pxToSend = formatHyperliquidPrice(slipPx, leg.szDecimals, false);
        } else {
          tif = 'Alo';
          pxToSend = formatHyperliquidPrice(isBuy ? bestBid : bestAsk, leg.szDecimals, false);
        }

        const submit = (pxStr: string) =>
          submitOrderSafe(exchange, {
            orders: [
              {
                a: leg.assetIndex,
                b: isBuy,
                p: pxStr,
                s: leg.sizeStr,
                r: false,
                t: { limit: { tif } },
              },
            ],
            grouping: 'na',
          });

        let st: unknown = await submit(pxToSend);
        if (tif === 'Alo' && typeof (st as { error?: string } | null)?.error === 'string') {
          const retryFactor = isBuy ? 0.9994 : 1.0006;
          pxToSend = formatHyperliquidPrice(Number(pxToSend) * retryFactor, leg.szDecimals, false);
          st = await submit(pxToSend);
        }

        const stObj = st as
          | { resting?: { oid: number }; filled?: { oid: number; avgPx: string; totalSz: string }; error?: string }
          | null;
        if (stObj?.filled) {
          const filledSz = Number(stObj.filled.totalSz ?? 0);
          const reqSz = Number(leg.sizeStr);
          const fullEnough = Number.isFinite(filledSz) && reqSz > 0 && filledSz >= reqSz * 0.95;
          legResults.push({
            coin: leg.coin,
            side: leg.side,
            px: stObj.filled.avgPx,
            sz: stObj.filled.totalSz,
            tif,
            status: fullEnough
              ? `filled#${stObj.filled.oid}`
              : `partial:${filledSz}/${reqSz}#${stObj.filled.oid}`,
            openedHere: true,
          });
        } else if (stObj?.resting) {
          legResults.push({
            coin: leg.coin,
            side: leg.side,
            px: pxToSend,
            sz: leg.sizeStr,
            tif,
            status: `resting#${stObj.resting.oid}`,
            openedHere: true,
          });
        } else {
          legResults.push({
            coin: leg.coin,
            side: leg.side,
            px: pxToSend,
            sz: leg.sizeStr,
            tif,
            status: `rejected:${stObj?.error ?? JSON.stringify(stObj)}`,
            openedHere: false,
          });
        }
      }

      const hedgedLegs = legResults.filter(
        (l) =>
          l.status.startsWith('filled') ||
          l.status.startsWith('resting') ||
          l.status === 'skipped:already_positioned',
      );
      const newlyOpenedLegs = legResults.filter(
        (l) => l.openedHere && (l.status.startsWith('filled') || l.status.startsWith('resting') || l.status.startsWith('partial')),
      );
      // If the pair is NOT fully hedged, unwind ONLY legs opened during this request (cancel resting + close delta).
      let unwindNote = '';
      if (hedgedLegs.length < 2 && newlyOpenedLegs.length > 0) {
        const notes: string[] = [];
        for (const opened of newlyOpenedLegs) {
          const legSpec = legs.find((l) => l.coin === opened.coin);
          if (!legSpec) continue;
          // Always cancel any resting orders for this leg first
          const openNow = await info.openOrders({ user: mainAddress }).catch(() => []);
          const cancels = (Array.isArray(openNow) ? openNow : [])
            .filter((o) => o.coin === legSpec.coin)
            .map((o) => ({ a: legSpec.assetIndex, o: o.oid }));
          if (cancels.length > 0) {
            await cancelOrdersResilient(exchange, cancels);
            notes.push(`${legSpec.coin} 已撤单 ${cancels.length} 笔`);
          }
          // Close only the delta opened by this call (never wipe pre-existing size)
          const state = await info.clearinghouseState({ user: mainAddress }).catch(() => null);
          const pos = state?.assetPositions?.find((p) => p.position?.coin === legSpec.coin)?.position;
          const nowSzi = Number(pos?.szi ?? 0);
          const prevSzi = preSziByCoin.get(legSpec.coin) ?? 0;
          const deltaSzi = nowSzi - prevSzi;
          if (Math.abs(deltaSzi) > 1e-8) {
            const book = await info.l2Book({ coin: legSpec.coin }).catch(() => null);
            const isBuy = deltaSzi < 0;
            const refPx = isBuy
              ? Number(book?.levels?.[1]?.[0]?.px ?? legSpec.bestAsk) * 1.01
              : Number(book?.levels?.[0]?.[0]?.px ?? legSpec.bestBid) * 0.99;
            const requestedSz = Math.min(Math.abs(deltaSzi), Math.abs(nowSzi));
            const reqSzStr = requestedSz.toFixed(legSpec.szDecimals);
            if (refPx > 0 && Number(reqSzStr) > 0) {
              const unwindStatus = await submitOrderSafe(exchange, {
                orders: [
                  {
                    a: legSpec.assetIndex,
                    b: isBuy,
                    p: formatHyperliquidPrice(refPx, legSpec.szDecimals, false),
                    s: reqSzStr,
                    r: true,
                    t: { limit: { tif: 'Ioc' } },
                  },
                ],
                grouping: 'na',
              });
              const unwoundSz =
                unwindStatus &&
                typeof unwindStatus === 'object' &&
                'filled' in unwindStatus &&
                (unwindStatus as { filled?: { totalSz?: string } }).filled
                  ? Number((unwindStatus as { filled: { totalSz?: string } }).filled.totalSz ?? 0)
                  : 0;
              notes.push(
                Math.abs(unwoundSz - Number(reqSzStr)) <= 1e-9
                  ? `单腿 ${legSpec.coin} 已按 IOC 回滚 ${reqSzStr}`
                  : `单腿 ${legSpec.coin} 回滚不完整（${unwoundSz}/${reqSzStr}），请立即人工核对`,
              );
            }
          }
        }
        unwindNote = notes.join('；');
      }
      const pairLive = hedgedLegs.length === 2;
      invalidateTradingCaches(network);
      logTradingEvent({
        action: 'testnet-arb/pair-deploy',
        network,
        ok: pairLive,
        entryMode,
        pair: { short: pair.shortLeg.coin, long: pair.longLeg.coin },
        legs: legResults.map((l) => ({ coin: l.coin, side: l.side, status: l.status })),
        unwindNote,
      });
      void notificationService.send({
        category: pairLive ? 'execution' : 'risk',
        level: pairLive ? 'info' : 'warn',
        network,
        coin: `${pair.shortLeg.coin}/${pair.longLeg.coin}`,
        title: pairLive ? 'Delta 中性双腿布局完成' : '双腿组合部署失败已回滚',
        message: pairLive
          ? `空 ${pair.shortLeg.coin} (+${pair.shortLeg.fundingAprPct}%) + 多 ${pair.longLeg.coin} (${pair.longLeg.fundingAprPct}%)，预计日收 +$${pair.expectedDailyFundingUsd.toFixed(2)}`
          : `仅 ${hedgedLegs.length}/2 腿达成。${unwindNote}`,
      });

      const finalState = await collectTestnetArbState(mainAddress, 25, network);
      return res.json({
        ok: pairLive,
        network,
        entryMode,
        leverage: requestedLeverage,
        pair,
        legResults,
        openOrders: finalState.openOrders,
        performance: finalState.performance,
        balances: finalState.balances,
        message: pairLive
          ? `已在 ${networkLabel(network)} 部署 Delta 中性双腿吃息组合（${requestedLeverage}x）：空 ${pair.shortLeg.coin} (+${pair.shortLeg.fundingAprPct}% APR) / 多 ${pair.longLeg.coin} (${pair.longLeg.fundingAprPct}% APR)，预计每小时净收资金费 +$${pair.expectedHourlyFundingUsd.toFixed(4)}。`
          : `双腿仅 ${hedgedLegs.length}/2 达成，组合不成立。${unwindNote}。请核对账户后再决定是否重试。`,
      });
    } catch (err) {
      logTradingEvent({
        action: 'testnet-arb/pair-deploy',
        network,
        ok: false,
        entryMode,
        error: err instanceof Error ? err.message : String(err),
      });
      return res.status(502).json({
        ok: false,
        network,
        error: `${networkLabel(network)} Delta 中性对冲组合部署失败：${err instanceof Error ? err.message : '未知错误'}`,
      });
    }
    });
  });

  app.post('/api/hyperliquid/testnet-arb/harvest', requireTradingAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.body?.network ?? req.query?.network, 'testnet');
    if (blockIfMainnetTradingDisabled(network, res, 'testnet-arb/harvest')) return;
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (!mainAddress || !agentKey) {
      logTradingEvent({ action: res.req.path, network, ok: false, error: 'missing_credentials' });
      return res.status(400).json({
        ok: false,
        error: '服务端未配置有效的 HL_MAIN_ADDRESS 或 HL_AGENT_PRIVATE_KEY。',
      });
    }

    const rawCoin = typeof req.body?.coin === 'string' ? req.body.coin : 'ETH';
    const coin = sanitizeCoinSymbol(rawCoin);
    if (!coin) {
      return res.status(400).json({ ok: false, error: '无效的交易标的符号。' });
    }
    const notionalUsd = Math.max(15, Math.min(300, parseFiniteParam(req.body?.notionalUsd, 120)));
    const durationSec = Math.max(8, Math.min(45, parseFiniteParam(req.body?.durationSec, 28)));
    const requestedHarvestLev = clampControlledLeverage(
      req.body?.leverage,
      DEFAULT_CONTROLLED_LEVERAGE,
    );
    const startFlattenEpoch = flattenEpoch;

    const harvestLockKey = `${network}:${coin}`;
    if (harvestCoinsInFlight.has(harvestLockKey)) {
      return res.status(409).json({
        ok: false,
        error: `${coin} (${networkLabel(network)}) 已有收割循环在运行，请等待其结束（最长 ${durationSec}s）后再试。`,
      });
    }
    harvestCoinsInFlight.add(harvestLockKey);

    try {
      const transport = new HttpTransport({ isTestnet: network === 'testnet', timeout: 6_000 });
      const info = new InfoClient({ transport });
      const wallet = privateKeyToAccount(agentKey);
      const exchange = new ExchangeClient({ wallet, transport });

      const [perpMetaRaw, fillsBefore] = await Promise.all([
        info.metaAndAssetCtxs(),
        info.userFills({ user: mainAddress }).catch(() => null),
      ]);
      const [perpMeta] = perpMetaRaw;
      const assetIdx = perpMeta.universe.findIndex((u) => u.name === coin && !u.isDelisted);
      if (assetIdx < 0) {
        return res.status(404).json({ ok: false, error: `${networkLabel(network)} 未找到 ${coin} 永续合约。` });
      }
      const szDecimals = perpMeta.universe[assetIdx].szDecimals;
      // Snapshot the fill ids that already existed so the PnL below can never include them.
      const fillsBeforeArr = Array.isArray(fillsBefore) ? fillsBefore : null;
      const startFillIds = new Set((fillsBeforeArr ?? []).map(fillIdentity));
      const harvestStartedAtMs = Date.now();

      const harvestLeverage = clampControlledLeverage(
        requestedHarvestLev,
        DEFAULT_CONTROLLED_LEVERAGE,
        perpMeta.universe[assetIdx]?.maxLeverage,
      );
      await exchange
        .updateLeverage({ asset: assetIdx, isCross: true, leverage: harvestLeverage })
        .catch(() => null);

      const logs: string[] = [];
      const deadline = Date.now() + durationSec * 1000;
      let cycle = 0;

      while (Date.now() < deadline) {
        if (flattenEpoch !== startFlattenEpoch) {
          logs.push(`#${cycle + 1} 检测到紧急平仓指令，已立即中止收割循环`);
          break;
        }
        cycle += 1;
        const [book, state, orders] = await Promise.all([
          info.l2Book({ coin }),
          info.clearinghouseState({ user: mainAddress }),
          info.openOrders({ user: mainAddress }).catch(() => []),
        ]);
        const bestBid = Number(book?.levels?.[0]?.[0]?.px ?? 0);
        const bestAsk = Number(book?.levels?.[1]?.[0]?.px ?? 0);
        const pos = state?.assetPositions?.find((p) => p.position?.coin === coin)?.position;
        const currentSzi = Number(pos?.szi ?? 0);
        const entryPx = Number(pos?.entryPx ?? 0);
        const coinOrders = (Array.isArray(orders) ? orders : []).filter((o) => o.coin === coin);

        const plan = planInventoryAwareAloAction({
          bestBid,
          bestAsk,
          szDecimals,
          currentSzi,
          entryPx,
          targetNotionalUsd: notionalUsd,
          minNetProfitBps: 4.0,
        });
        if (!plan) {
          logs.push(`#${cycle} 盘口异常跳过`);
          await new Promise((r) => setTimeout(r, 3500));
          continue;
        }

        if (flattenEpoch !== startFlattenEpoch) {
          logs.push(`#${cycle} 检测到紧急平仓指令，已放弃本轮下单`);
          break;
        }

        if (plan.mode === 'quote_both') {
          if (coinOrders.length > 0) {
            await cancelOrdersResilient(
              exchange,
              coinOrders.map((o) => ({ a: assetIdx, o: o.oid })),
            );
          }
          if (flattenEpoch !== startFlattenEpoch) {
            logs.push(`#${cycle} 检测到紧急平仓指令，已中止挂单`);
            break;
          }
          const [bSt, sSt] = await Promise.all([
            submitOrderSafe(exchange, {
              orders: [{ a: assetIdx, b: true, p: plan.bidPx, s: plan.sz, r: false, t: { limit: { tif: 'Alo' } } }],
              grouping: 'na',
            }),
            submitOrderSafe(exchange, {
              orders: [{ a: assetIdx, b: false, p: plan.askPx, s: plan.sz, r: false, t: { limit: { tif: 'Alo' } } }],
              grouping: 'na',
            }),
          ]);
          logs.push(
            `#${cycle} 空仓挂双边 B@${plan.bidPx}(${bSt && typeof bSt === 'object' ? Object.keys(bSt)[0] : 'err'}) / S@${plan.askPx}(${sSt && typeof sSt === 'object' ? Object.keys(sSt)[0] : 'err'})`,
          );
        } else {
          const targetSideChar = plan.side === 'buy' ? 'B' : 'A';
          const alreadyMatching =
            coinOrders.length === 1 &&
            coinOrders[0].side === targetSideChar &&
            Math.abs(Number(coinOrders[0].limitPx) - Number(plan.tpPx)) / Number(plan.tpPx) < 0.0002;
          if (!alreadyMatching) {
            if (coinOrders.length > 0) {
              await cancelOrdersResilient(
                exchange,
                coinOrders.map((o) => ({ a: assetIdx, o: o.oid })),
              );
            }
            if (flattenEpoch !== startFlattenEpoch) {
              logs.push(`#${cycle} 检测到紧急平仓指令，已中止止盈挂单`);
              break;
            }
            const tpSt = await submitOrderSafe(exchange, {
              orders: [
                {
                  a: assetIdx,
                  b: plan.side === 'buy',
                  p: plan.tpPx,
                  s: plan.sz,
                  r: true,
                  t: { limit: { tif: 'Alo' } },
                },
              ],
              grouping: 'na',
            });
            logs.push(
              `#${cycle} 持仓 ${currentSzi}@${entryPx} -> 止盈 ${plan.side.toUpperCase()}@${plan.tpPx} (+${plan.lockedNetProfitBps}bps, ${tpSt && typeof tpSt === 'object' ? Object.keys(tpSt)[0] : 'err'})`,
            );
          } else {
            logs.push(`#${cycle} 持仓 ${currentSzi}@${entryPx} 等待止盈 @${plan.tpPx}`);
          }
        }

        if (Date.now() + 3500 < deadline) {
          await new Promise((r) => setTimeout(r, 3800));
        } else {
          break;
        }
      }

      // Clean up open opening orders if flat; keep ONLY profitable reduceOnly TP if still holding inventory
      const [endState, endOrders, fillsAfter] = await Promise.all([
        info.clearinghouseState({ user: mainAddress }),
        info.openOrders({ user: mainAddress }).catch(() => []),
        info.userFills({ user: mainAddress }).catch(() => []),
      ]);
      const endPos = endState?.assetPositions?.find((p) => p.position?.coin === coin)?.position;
      const endSzi = Number(endPos?.szi ?? 0);
      const endCoinOrders = (Array.isArray(endOrders) ? endOrders : []).filter((o) => o.coin === coin);
      if (flattenEpoch === startFlattenEpoch && Math.abs(endSzi) < 1e-8 && endCoinOrders.length > 0) {
        await cancelOrdersResilient(
          exchange,
          endCoinOrders.map((o) => ({ a: assetIdx, o: o.oid })),
        );
      } else if (flattenEpoch === startFlattenEpoch && Math.abs(endSzi) >= 1e-8 && endCoinOrders.length > 1) {
        // Cancel stray opening orders if inventory accumulated right before deadline
        await cancelOrdersResilient(
          exchange,
          endCoinOrders.map((o) => ({ a: assetIdx, o: o.oid })),
        );
      }
      invalidateTradingCaches(network);

      const fillsAfterArr = Array.isArray(fillsAfter) ? fillsAfter : [];
      // Diff by trade id (order-independent). If the pre-loop snapshot failed we cannot diff,
      // so fall back to a wall-clock floor rather than mis-attributing earlier fills.
      const newFills = fillsAfterArr.filter((f) => {
        if (String(f.coin ?? '') !== coin) return false;
        if (startFillIds.has(fillIdentity(f))) return false;
        return fillsBeforeArr !== null || Number(f.time ?? 0) >= harvestStartedAtMs - 5_000;
      });
      let cycleRealizedPnlUsd = 0;
      let cycleFeesUsd = 0;
      for (const f of newFills) {
        cycleRealizedPnlUsd += Number(f.closedPnl ?? 0);
        if (!f.feeToken || f.feeToken === 'USDC') cycleFeesUsd += Number(f.fee ?? 0);
      }

      const finalState = await collectTestnetArbState(mainAddress, 25, network);
      const residualInventory = Math.abs(endSzi) > 1e-8;
      const harvestOk = newFills.length > 0 || residualInventory;
      const harvestMessage = residualInventory
        ? `${coin}-USD 收割循环完成（${cycle} 轮，成交 ${newFills.length} 笔），结束时仍持有 ${endSzi} ${coin} 库存，止盈单已保留，请确认是否继续持有。`
        : newFills.length > 0
          ? `${coin}-USD ALO 价差收割循环完成（${cycle} 轮，新增成交 ${newFills.length} 笔，本轮净已实现 ${(cycleRealizedPnlUsd - cycleFeesUsd) >= 0 ? '+' : ''}$${(cycleRealizedPnlUsd - cycleFeesUsd).toFixed(4)} USDC），结束时已空仓。`
          : `${coin}-USD 在 ${durationSec}s 内未产生任何成交（${cycle} 轮），当前空仓，未收割到价差。`;
      logTradingEvent({
        action: 'testnet-arb/harvest',
        network,
        ok: harvestOk,
        coin,
        cycles: cycle,
        newFills: newFills.length,
        endSzi,
        netUsd: Number((cycleRealizedPnlUsd - cycleFeesUsd).toFixed(4)),
      });
      return res.json({
        ok: harvestOk,
        network,
        coin,
        durationSec,
        cyclesRun: cycle,
        newFillsCount: newFills.length,
        cycleRealizedPnlUsd: Number(cycleRealizedPnlUsd.toFixed(4)),
        cycleFeesUsd: Number(cycleFeesUsd.toFixed(4)),
        cycleNetUsd: Number((cycleRealizedPnlUsd - cycleFeesUsd).toFixed(4)),
        endCoinSzi: endSzi,
        endedFlat: !residualInventory,
        logs,
        openOrders: finalState.openOrders,
        performance: finalState.performance,
        balances: finalState.balances,
        message: harvestMessage,
      });
    } catch (err) {
      logTradingEvent({
        action: 'testnet-arb/harvest',
        network,
        ok: false,
        coin,
        error: err instanceof Error ? err.message : String(err),
      });
      return res.status(502).json({
        ok: false,
        network,
        error: `${networkLabel(network)} ALO 价差收割失败：${err instanceof Error ? err.message : '未知错误'}`,
      });
    } finally {
      harvestCoinsInFlight.delete(harvestLockKey);
    }
  });

  // === Server-Side Auto-Scan & Auto-Arbitrage Engine (supports Testnet & gated Mainnet) ===
  const autoArbRunner: {
    network: HyperliquidNetwork;
    running: boolean;
    cycleInFlight: boolean;
    epoch: number;
    activeCyclePromise: Promise<void> | null;
    timer: ReturnType<typeof setInterval> | null;
    startedAt: number | null;
    lastCycleAt: number | null;
    nextCycleAt: number | null;
    cycleCount: number;
    executedCount: number;
    consecutiveErrors: number;
    cooldownUntil: number | null;
    stopReason: string | null;
    config: AutoArbConfig;
    lastDecision: { action: string; coin: string | null; reason: string } | null;
    latestSnapshot: {
      opportunities: Awaited<ReturnType<typeof collectTestnetArbState>>['opportunities'];
      fundingPair: ReturnType<typeof buildDeltaNeutralFundingPair>;
      performance: Awaited<ReturnType<typeof collectTestnetArbState>>['performance'];
      openOrders: Awaited<ReturnType<typeof collectTestnetArbState>>['openOrders'];
      balances: Awaited<ReturnType<typeof collectTestnetArbState>>['balances'];
    } | null;
    logs: AutoArbLogEntry[];
  } = {
    network: 'testnet',
    running: false,
    cycleInFlight: false,
    epoch: 0,
    activeCyclePromise: null,
    timer: null,
    startedAt: null,
    lastCycleAt: null,
    nextCycleAt: null,
    cycleCount: 0,
    executedCount: 0,
    consecutiveErrors: 0,
    cooldownUntil: null,
    stopReason: null,
    config: { ...DEFAULT_AUTO_ARB_CONFIG },
    lastDecision: null,
    latestSnapshot: null,
    logs: [],
  };

  function buildAutoArbPublicSummary() {
    const now = Date.now();
    const inCooldown = Boolean(autoArbRunner.cooldownUntil && now < autoArbRunner.cooldownUntil);
    return {
      ok: true,
      autoManaged: true,
      network: autoArbRunner.network,
      running: autoArbRunner.running,
      cycleInFlight: autoArbRunner.cycleInFlight,
      mode: autoArbRunner.config.mode,
      intervalSec: autoArbRunner.config.intervalSec,
      leverage: autoArbRunner.config.leverage,
      startedAt: autoArbRunner.startedAt,
      lastCycleAt: autoArbRunner.lastCycleAt,
      nextCycleAt: inCooldown ? autoArbRunner.cooldownUntil : autoArbRunner.nextCycleAt,
      cycleCount: autoArbRunner.cycleCount,
      executedCount: autoArbRunner.executedCount,
      consecutiveErrors: autoArbRunner.consecutiveErrors,
      maxConsecutiveErrors: autoArbRunner.config.maxConsecutiveErrors,
      inCooldown,
      cooldownUntil: inCooldown ? autoArbRunner.cooldownUntil : null,
      lastDecisionAction: autoArbRunner.lastDecision?.action ?? null,
      lastDecisionCoin: autoArbRunner.lastDecision?.coin ?? null,
    };
  }

  function buildAutoArbStatusPayload() {
    const now = Date.now();
    const inCooldown = Boolean(autoArbRunner.cooldownUntil && now < autoArbRunner.cooldownUntil);
    return {
      ok: true,
      network: autoArbRunner.network,
      allowMainnetTrading: isMainnetTradingAllowed(),
      running: autoArbRunner.running,
      cycleInFlight: autoArbRunner.cycleInFlight,
      startedAt: autoArbRunner.startedAt,
      lastCycleAt: autoArbRunner.lastCycleAt,
      nextCycleAt: inCooldown ? autoArbRunner.cooldownUntil : autoArbRunner.nextCycleAt,
      cycleCount: autoArbRunner.cycleCount,
      executedCount: autoArbRunner.executedCount,
      consecutiveErrors: autoArbRunner.consecutiveErrors,
      inCooldown,
      cooldownUntil: inCooldown ? autoArbRunner.cooldownUntil : null,
      stopReason: autoArbRunner.stopReason,
      config: autoArbRunner.config,
      lastDecision: autoArbRunner.lastDecision,
      opportunities: autoArbRunner.latestSnapshot?.opportunities ?? [],
      fundingPair: autoArbRunner.latestSnapshot?.fundingPair ?? null,
      performance: autoArbRunner.latestSnapshot?.performance ?? null,
      openOrders: autoArbRunner.latestSnapshot?.openOrders ?? [],
      balances: autoArbRunner.latestSnapshot?.balances ?? null,
      logs: autoArbRunner.logs,
    };
  }

  function stopAutoArbLoop(
    reason: string,
    options: { persistStop?: boolean; manuallyStopped?: boolean } = {},
  ) {
    const { persistStop = true, manuallyStopped = false } = options;
    autoArbRunner.epoch += 1;
    if (autoArbRunner.timer) {
      clearInterval(autoArbRunner.timer);
      autoArbRunner.timer = null;
    }
    const wasRunning = autoArbRunner.running;
    autoArbRunner.running = false;
    autoArbRunner.nextCycleAt = null;
    autoArbRunner.cooldownUntil = null;
    autoArbRunner.stopReason = reason;
    if (enableAutoResume && persistStop) {
      saveTestnetAutoArbState({
        running: false,
        network: autoArbRunner.network,
        config: autoArbRunner.config,
        ...(manuallyStopped ? { manuallyStopped: true } : {}),
      });
    }
    if (wasRunning) {
      autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
        id: `auto-stop-${Date.now()}`,
        timestamp: Date.now(),
        cycle: autoArbRunner.cycleCount,
        action: 'lifecycle',
        coin: null,
        summary: reason,
      });
    }
  }

  function startAutoArbLoop(
    network: HyperliquidNetwork,
    nextConfig: AutoArbConfig,
    summaryPrefix: string,
  ) {
    if (autoArbRunner.timer) {
      clearInterval(autoArbRunner.timer);
      autoArbRunner.timer = null;
    }
    autoArbRunner.epoch += 1;
    if (autoArbRunner.network !== network) {
      autoArbRunner.latestSnapshot = null;
      autoArbRunner.lastDecision = null;
    }
    autoArbRunner.network = network;
    autoArbRunner.config = nextConfig;
    autoArbRunner.running = true;
    autoArbRunner.startedAt = Date.now();
    autoArbRunner.consecutiveErrors = 0;
    autoArbRunner.cooldownUntil = null;
    autoArbRunner.stopReason = null;
    autoArbRunner.nextCycleAt = Date.now() + nextConfig.intervalSec * 1000;
    if (enableAutoResume) {
      saveTestnetAutoArbState({
        running: true,
        network,
        config: nextConfig,
        manuallyStopped: false,
      });
    }
    autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
      id: `auto-start-${Date.now()}`,
      timestamp: Date.now(),
      cycle: autoArbRunner.cycleCount,
      action: 'lifecycle',
      coin: null,
      summary: `${summaryPrefix} ${networkLabel(network)} 自动引擎（模式：${nextConfig.mode} · 杠杆 ${nextConfig.leverage}x · 周期 ${nextConfig.intervalSec}s · 单腿 $${nextConfig.notionalUsd} · 敞口上限 $${nextConfig.maxTotalExposureUsd}）。`,
    });

    autoArbRunner.timer = setInterval(() => {
      if (!autoArbRunner.running) return;
      void runAutoArbCycle('timer');
    }, nextConfig.intervalSec * 1000);
    autoArbRunner.timer.unref?.();

    void runAutoArbCycle('start');
  }

  activeShutdownHooks.add(() => {
    stopAutoArbLoop('服务优雅停机，自动引擎定时器已清理。', { persistStop: false });
  });

  async function runAutoArbCycle(trigger: 'timer' | 'start' | 'manual'): Promise<void> {
    if (trigger === 'timer' && autoArbRunner.cooldownUntil) {
      if (Date.now() < autoArbRunner.cooldownUntil) {
        return;
      }
      // Cooldown elapsed — resume automatically without manual trigger!
      autoArbRunner.cooldownUntil = null;
      autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
        id: `auto-recover-${Date.now()}`,
        timestamp: Date.now(),
        cycle: autoArbRunner.cycleCount,
        action: 'lifecycle',
        coin: null,
        summary: '临时冷却已结束，自动引擎已自动恢复巡检。',
      });
    }
    if (autoArbRunner.cycleInFlight || tradingActionInFlight) {
      autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
        id: `auto-busy-${Date.now()}`,
        timestamp: Date.now(),
        cycle: autoArbRunner.cycleCount,
        action: 'skip',
        coin: null,
        summary: '另一笔交易操作正在执行，跳过本次自动巡检。',
      });
      return;
    }

    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    const cfg = autoArbRunner.config;
    const runNetwork = autoArbRunner.network;
    if (!mainAddress || (cfg.mode !== 'scan_only' && !agentKey)) {
      stopAutoArbLoop('未检测到有效的 HL_MAIN_ADDRESS 或 HL_AGENT_PRIVATE_KEY，已停止自动引擎。');
      return;
    }

    const runEpoch = autoArbRunner.epoch;
    autoArbRunner.cycleInFlight = true;
    tradingActionInFlight = true;
    autoArbRunner.cycleCount += 1;
    const cycleNo = autoArbRunner.cycleCount;

    const cycleWork = (async () => {
    try {
      if (runNetwork === 'mainnet' && cfg.mode !== 'scan_only' && !isMainnetTradingAllowed()) {
        stopAutoArbLoop('主网实盘开关 ALLOW_MAINNET_TRADING 未开启，自动引擎已安全停止。');
        return;
      }
      const state = await collectTestnetArbState(mainAddress, cfg.notionalUsd, runNetwork);
      // Abort before placing any orders or mutating state if stop/start/network switch occurred mid-fetch.
      if (autoArbRunner.epoch !== runEpoch) return;

      const pairLegNotional = Math.max(25, Math.min(500, cfg.notionalUsd * 2));
      const allowedSet = cfg.allowedCoins.length > 0 ? new Set(cfg.allowedCoins) : null;
      const allowedOppsForPair = allowedSet
        ? state.opportunities.filter((o) => allowedSet.has(o.coin.toUpperCase()))
        : state.opportunities;
      const fundingPair = buildDeltaNeutralFundingPair(allowedOppsForPair, pairLegNotional);
      const perpMetaLookup: Record<string, { assetIndex: number; szDecimals: number }> = {};
      state.perpMeta.universe.forEach((u, idx) => {
        if (u?.name && !u.isDelisted) {
          perpMetaLookup[u.name] = { assetIndex: idx, szDecimals: u.szDecimals };
        }
      });

      const decision = selectAutoArbAction({
        network: runNetwork,
        config: cfg,
        opportunities: state.opportunities,
        fundingPair,
        positions: state.performance.positions,
        openOrders: state.openOrders,
        perpAccountValueUsd: state.balances.effectiveMarginCollateralUsd,
        marginUtilizationPct: state.balances.marginUtilizationPct,
        perpMetaLookup,
      });

      // Avoid racing an in-flight manual harvest on the same coin
      const decisionCoin =
        decision.action === 'skip'
          ? decision.topCoin
          : decision.action === 'deploy_funding_pair'
            ? `${decision.pair.shortLeg.coin}/${decision.pair.longLeg.coin}`
            : decision.coin;

      if (
        decision.action !== 'skip' &&
        decision.action !== 'deploy_funding_pair' &&
        harvestCoinsInFlight.has(`${runNetwork}:${decision.coin}`)
      ) {
        autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
          id: `auto-harvest-busy-${Date.now()}`,
          timestamp: Date.now(),
          cycle: cycleNo,
          action: 'skip',
          coin: decision.coin,
          summary: `${decision.coin} 正在手动收割中，跳过本轮自动操作。`,
        });
        return;
      }

      autoArbRunner.lastDecision = {
        action: decision.action,
        coin: decisionCoin,
        reason: decision.reason,
      };

      let finalState = state;
      let logDetail: string | undefined;
      let orderActuallySubmitted = false;

      if (decision.action !== 'skip' && agentKey) {
        const transport = new HttpTransport({ isTestnet: runNetwork === 'testnet', timeout: 6_000 });
        const info = new InfoClient({ transport });
        const wallet = privateKeyToAccount(agentKey);
        const exchange = new ExchangeClient({ wallet, transport });

        const formatOrderStatusTag = (st: unknown): string => {
          if (!st || typeof st !== 'object') return 'err:unknown';
          if ('resting' in st) return 'resting';
          if ('filled' in st) return 'filled';
          if ('error' in st) return `err:${String((st as { error?: unknown }).error ?? 'rejected').slice(0, 80)}`;
          return Object.keys(st)[0] || 'err';
        };

        if (decision.action === 'manage_inventory') {
          const freshBook = await info.l2Book({ coin: decision.coin });
          if (autoArbRunner.epoch !== runEpoch) return;
          const bestBid = Number(freshBook?.levels?.[0]?.[0]?.px ?? 0);
          const bestAsk = Number(freshBook?.levels?.[1]?.[0]?.px ?? 0);
          const plan = planInventoryAwareAloAction({
            bestBid,
            bestAsk,
            szDecimals: decision.szDecimals,
            currentSzi: decision.currentSzi,
            entryPx: decision.entryPx,
            targetNotionalUsd: cfg.notionalUsd,
            minNetProfitBps: Math.max(2.5, cfg.minNetCaptureBps),
          });
          if (plan && plan.mode === 'take_profit') {
            const coinOrders = state.openOrders.filter((o) => o.coin === decision.coin);
            const targetSideChar = plan.side === 'buy' ? 'B' : 'A';
            const alreadyResting =
              coinOrders.length === 1 &&
              coinOrders[0].side === targetSideChar &&
              Math.abs(Number(coinOrders[0].limitPx) - Number(plan.tpPx)) / Number(plan.tpPx) < 0.0005;
            if (!alreadyResting) {
              if (coinOrders.length > 0) {
                await cancelOrdersResilient(
                  exchange,
                  coinOrders.map((o) => ({ a: decision.assetIndex, o: o.oid })),
                );
              }
              if (autoArbRunner.epoch !== runEpoch) return;
              const tpStatus = await submitOrderSafe(exchange, {
                orders: [
                  {
                    a: decision.assetIndex,
                    b: plan.side === 'buy',
                    p: plan.tpPx,
                    s: plan.sz,
                    r: true,
                    t: { limit: { tif: 'Alo' } },
                  },
                ],
                grouping: 'na',
              });
              const accepted =
                Boolean(tpStatus && typeof tpStatus === 'object' && ('resting' in tpStatus || 'filled' in tpStatus));
              if (accepted) {
                autoArbRunner.executedCount += 1;
                orderActuallySubmitted = true;
              }
              const tag = formatOrderStatusTag(tpStatus);
              logTradingEvent({
                action: 'auto-arb/manage_inventory',
                network: runNetwork,
                ok: accepted,
                coin: decision.coin,
                side: plan.side,
                px: plan.tpPx,
                sz: plan.sz,
                status: tag,
              });
              logDetail = `Reduce-Only ${plan.side.toUpperCase()} ${plan.sz} @ ${plan.tpPx} (+${plan.lockedNetProfitBps} bps, ${tag})`;
            } else {
              logDetail = `已有匹配止盈单 @ ${plan.tpPx}，保持挂单等待成交`;
            }
          }
        } else if (decision.action === 'quote_alo') {
          const allActiveCoins = Array.from(
            new Set([decision.coin, ...(decision.preserveFlatCoins ?? [])]),
          );
          let targetOpp = decision.opportunity;
          let targetBestBid = targetOpp.bestBid;
          let targetBestAsk = targetOpp.bestAsk;
          let targetFreshQuotes = buildSafeAloSpreadQuotes({
            bestBid: targetOpp.bestBid,
            bestAsk: targetOpp.bestAsk,
            markPx: targetOpp.markPx,
            oraclePx: targetOpp.oraclePx,
            szDecimals: targetOpp.szDecimals,
            targetNotionalUsd: cfg.notionalUsd,
            targetGrossSpreadBps: targetOpp.grossCaptureBps,
            oracleBasisBps: targetOpp.oracleBasisBps,
          });
          let shouldExecuteQuote = false;
          let keptQuotesSummary = '';

          const evaluateCoinQuote = async (candOpp: typeof decision.opportunity) => {
            const freshBook = await info.l2Book({ coin: candOpp.coin }).catch(() => null);
            if (autoArbRunner.epoch !== runEpoch) return null;
            const bestBid = Number(freshBook?.levels?.[0]?.[0]?.px ?? candOpp.bestBid);
            const bestAsk = Number(freshBook?.levels?.[1]?.[0]?.px ?? candOpp.bestAsk);
            const freshQuotes = buildSafeAloSpreadQuotes({
              bestBid,
              bestAsk,
              markPx: candOpp.markPx,
              oraclePx: candOpp.oraclePx,
              szDecimals: candOpp.szDecimals,
              targetNotionalUsd: cfg.notionalUsd,
              targetGrossSpreadBps: candOpp.grossCaptureBps,
              oracleBasisBps: candOpp.oracleBasisBps,
            });
            const keepCheck =
              freshQuotes && freshQuotes.netCaptureAfterMakerFeesBps >= cfg.minNetCaptureBps
                ? shouldKeepExistingAloQuotes({
                    coin: candOpp.coin,
                    openOrders: state.openOrders,
                    targetBidPx: Number(freshQuotes.quoteBidPx),
                    targetAskPx: Number(freshQuotes.quoteAskPx),
                    bestBid,
                    bestAsk,
                  })
                : { keep: false };
            return { candOpp, bestBid, bestAsk, freshQuotes, keepCheck };
          };

          const leadCheck = await evaluateCoinQuote(decision.opportunity);
          if (!leadCheck) return;
          if (
            leadCheck.freshQuotes &&
            leadCheck.freshQuotes.netCaptureAfterMakerFeesBps >= cfg.minNetCaptureBps &&
            !leadCheck.keepCheck.keep
          ) {
            targetOpp = leadCheck.candOpp;
            targetBestBid = leadCheck.bestBid;
            targetBestAsk = leadCheck.bestAsk;
            targetFreshQuotes = leadCheck.freshQuotes;
            shouldExecuteQuote = true;
          } else if (leadCheck.keepCheck.keep) {
            keptQuotesSummary = `${leadCheck.candOpp.coin}(B@${leadCheck.keepCheck.existingBidPx}/S@${leadCheck.keepCheck.existingAskPx})`;
            for (const extraC of decision.preserveFlatCoins ?? []) {
              const extraOpp = state.opportunities.find((o) => o.coin === extraC);
              if (!extraOpp) continue;
              const extraCheck = await evaluateCoinQuote(extraOpp);
              if (!extraCheck) return;
              if (
                extraCheck.freshQuotes &&
                extraCheck.freshQuotes.netCaptureAfterMakerFeesBps >= cfg.minNetCaptureBps &&
                !extraCheck.keepCheck.keep
              ) {
                targetOpp = extraCheck.candOpp;
                targetBestBid = extraCheck.bestBid;
                targetBestAsk = extraCheck.bestAsk;
                targetFreshQuotes = extraCheck.freshQuotes;
                shouldExecuteQuote = true;
                break;
              }
            }
          }

          if (!shouldExecuteQuote) {
            const allKeepSet = new Set(allActiveCoins);
            const orphanCancels = selectStaleFlatOrdersToCancel(
              state.openOrders,
              state.performance.positions,
              perpMetaLookup,
              allKeepSet,
            );
            if (orphanCancels.length > 0) {
              await cancelOrdersResilient(exchange, orphanCancels);
            }
            if (keptQuotesSummary) {
              logDetail =
                allActiveCoins.length > 1
                  ? `维持 ${allActiveCoins.join('/')} 共 ${allActiveCoins.length} 组双边 ALO 盘口优先排队（首推 ${keptQuotesSummary}）`
                  : `维持现有双边 ALO 挂单 ${keptQuotesSummary}，保持盘口优先排队`;
            } else {
              logDetail = `最新盘口净点差不足 ${cfg.minNetCaptureBps} bps，已跳过本轮报价`;
            }
          } else if (
            targetFreshQuotes &&
            targetFreshQuotes.netCaptureAfterMakerFeesBps >= cfg.minNetCaptureBps
          ) {
            const preserveOtherCoins = new Set(
              allActiveCoins.filter((c) => c !== targetOpp.coin),
            );
            // Cancel stale opening orders ONLY on targetOpp (or non-qualifying flat coins),
            // preserving resting TP orders on open positions and healthy quotes on other flat coins.
            const staleCancels = selectStaleFlatOrdersToCancel(
              state.openOrders,
              state.performance.positions,
              perpMetaLookup,
              preserveOtherCoins,
            );
            if (staleCancels.length > 0) {
              await cancelOrdersResilient(exchange, staleCancels);
            }
            const perpUniv = state.perpMeta.universe[targetOpp.assetIndex];
            const targetLev = clampControlledLeverage(
              cfg.leverage,
              DEFAULT_CONTROLLED_LEVERAGE,
              perpUniv?.maxLeverage,
            );
            await exchange
              .updateLeverage({ asset: targetOpp.assetIndex, isCross: true, leverage: targetLev })
              .catch(() => null);
            if (autoArbRunner.epoch !== runEpoch) return;

            let acceptedLegs = 0;
            const submitAloLeg = async (isBuy: boolean, pxStr: string) => {
              let sendPx = pxStr;
              let st = await submitOrderSafe(exchange, {
                orders: [
                  {
                    a: targetOpp.assetIndex,
                    b: isBuy,
                    p: sendPx,
                    s: targetFreshQuotes!.quoteSz,
                    r: false,
                    t: { limit: { tif: 'Alo' } },
                  },
                ],
                grouping: 'na',
              });
              const maybeErr = (st as { error?: string } | null)?.error;
              if (typeof maybeErr === 'string' && /post only/i.test(maybeErr)) {
                const factor = isBuy ? 0.9994 : 1.0006;
                sendPx = formatHyperliquidPrice(Number(sendPx) * factor, targetOpp.szDecimals, false);
                st = await submitOrderSafe(exchange, {
                  orders: [
                    {
                      a: targetOpp.assetIndex,
                      b: isBuy,
                      p: sendPx,
                      s: targetFreshQuotes!.quoteSz,
                      r: false,
                      t: { limit: { tif: 'Alo' } },
                    },
                  ],
                  grouping: 'na',
                });
              }
              if (st && typeof st === 'object' && ('resting' in st || 'filled' in st)) {
                acceptedLegs += 1;
              }
              const tag = formatOrderStatusTag(st);
              return `${isBuy ? 'B' : 'S'}@${sendPx}(${tag})`;
            };
            const bidTag = await submitAloLeg(true, targetFreshQuotes.quoteBidPx);
            const askTag = await submitAloLeg(false, targetFreshQuotes.quoteAskPx);
            if (acceptedLegs > 0) {
              autoArbRunner.executedCount += 1;
              orderActuallySubmitted = true;
            }
            logTradingEvent({
              action: 'auto-arb/quote_alo',
              network: runNetwork,
              ok: acceptedLegs === 2,
              coin: targetOpp.coin,
              leverage: targetLev,
              acceptedLegs,
              bidTag,
              askTag,
              sz: targetFreshQuotes.quoteSz,
              bestBid: targetBestBid,
              bestAsk: targetBestAsk,
            });
            logDetail = `${targetOpp.coin} ${bidTag} / ${askTag} · 数量 ${targetFreshQuotes.quoteSz} (约 $${targetFreshQuotes.quoteNotionalUsd} · ${targetLev}x)`;
          }
        } else if (decision.action === 'deploy_funding_pair') {
          const { shortLeg, longLeg } = decision.pair;
          const shortLev = clampControlledLeverage(
            cfg.leverage,
            DEFAULT_CONTROLLED_LEVERAGE,
            state.perpMeta.universe[shortLeg.assetIndex]?.maxLeverage,
          );
          const longLev = clampControlledLeverage(
            cfg.leverage,
            DEFAULT_CONTROLLED_LEVERAGE,
            state.perpMeta.universe[longLeg.assetIndex]?.maxLeverage,
          );
          await Promise.all([
            exchange
              .updateLeverage({ asset: shortLeg.assetIndex, isCross: true, leverage: shortLev })
              .catch(() => null),
            exchange
              .updateLeverage({ asset: longLeg.assetIndex, isCross: true, leverage: longLev })
              .catch(() => null),
          ]);
          if (autoArbRunner.epoch !== runEpoch) return;
          // Refresh both L2 books right before ALO submission and retry with 6 bps passive backoff on Post-Only rejection.
          const [shortBook, longBook] = await Promise.all([
            info.l2Book({ coin: shortLeg.coin }).catch(() => null),
            info.l2Book({ coin: longLeg.coin }).catch(() => null),
          ]);
          if (autoArbRunner.epoch !== runEpoch) return;
          const freshShortPx = formatHyperliquidPrice(
            Number(shortBook?.levels?.[1]?.[0]?.px ?? shortLeg.aloEntryPx),
            shortLeg.szDecimals,
            false,
          );
          const freshLongPx = formatHyperliquidPrice(
            Number(longBook?.levels?.[0]?.[0]?.px ?? longLeg.aloEntryPx),
            longLeg.szDecimals,
            false,
          );
          const submitPairLeg = async (
            leg: typeof shortLeg,
            isBuy: boolean,
            initialPx: string,
          ): Promise<{ st: unknown; px: string }> => {
            let px = initialPx;
            let st = await submitOrderSafe(exchange, {
              orders: [
                {
                  a: leg.assetIndex,
                  b: isBuy,
                  p: px,
                  s: leg.sizeStr,
                  r: false,
                  t: { limit: { tif: 'Alo' } },
                },
              ],
              grouping: 'na',
            });
            const maybeErr = (st as { error?: string } | null)?.error;
            if (typeof maybeErr === 'string' && /post only/i.test(maybeErr)) {
              px = formatHyperliquidPrice(
                Number(px) * (isBuy ? 0.9994 : 1.0006),
                leg.szDecimals,
                false,
              );
              st = await submitOrderSafe(exchange, {
                orders: [
                  {
                    a: leg.assetIndex,
                    b: isBuy,
                    p: px,
                    s: leg.sizeStr,
                    r: false,
                    t: { limit: { tif: 'Alo' } },
                  },
                ],
                grouping: 'na',
              });
            }
            return { st, px };
          };
          const [{ st: sSt, px: sPx }, { st: lSt, px: lPx }] = await Promise.all([
            submitPairLeg(shortLeg, false, freshShortPx),
            submitPairLeg(longLeg, true, freshLongPx),
          ]);
          const sLive = Boolean(sSt && typeof sSt === 'object' && ('resting' in sSt || 'filled' in sSt));
          const lLive = Boolean(lSt && typeof lSt === 'object' && ('resting' in lSt || 'filled' in lSt));
          let unwindNote = '';
          // If only 1 leg rested/filled, immediately cancel or unwind it to prevent naked single-leg exposure
          if (sLive !== lLive) {
            const survivingLeg = sLive ? shortLeg : longLeg;
            const stObj = (sLive ? sSt : lSt) as {
              resting?: { oid: number };
              filled?: { oid: number; totalSz?: string };
            } | null;
            if (stObj?.resting?.oid) {
              await cancelOrdersResilient(exchange, [
                { a: survivingLeg.assetIndex, o: stObj.resting.oid },
              ]);
              unwindNote = `（单腿已自动撤销 ${survivingLeg.coin}）`;
            } else if (stObj?.filled) {
              const filledSz = Number(stObj.filled.totalSz ?? survivingLeg.sizeStr);
              const closeBuy = survivingLeg.side === 'short';
              const freshBook = survivingLeg === shortLeg ? shortBook : longBook;
              const freshBid = Number(freshBook?.levels?.[0]?.[0]?.px ?? 0);
              const freshAsk = Number(freshBook?.levels?.[1]?.[0]?.px ?? 0);
              const bestRef = closeBuy
                ? freshAsk > 0 ? freshAsk : survivingLeg.bestAsk
                : freshBid > 0 ? freshBid : survivingLeg.bestBid;
              const refPx = closeBuy ? bestRef * 1.01 : bestRef * 0.99;
              if (Number.isFinite(filledSz) && filledSz > 0 && refPx > 0) {
                const unwindRes = await submitOrderSafe(exchange, {
                  orders: [
                    {
                      a: survivingLeg.assetIndex,
                      b: closeBuy,
                      p: formatHyperliquidPrice(refPx, survivingLeg.szDecimals, false),
                      s: filledSz.toFixed(survivingLeg.szDecimals),
                      r: true,
                      t: { limit: { tif: 'Ioc' } },
                    },
                  ],
                  grouping: 'na',
                });
                const unwoundOk = Boolean(unwindRes && typeof unwindRes === 'object' && 'filled' in unwindRes);
                unwindNote = unwoundOk
                  ? `（单腿 ${survivingLeg.coin} 已按 IOC 回滚）`
                  : `（严重警告：单腿 ${survivingLeg.coin} 已成交且 IOC 回滚未确认，请立即核对）`;
                if (!unwoundOk) {
                  void notificationService.send({
                    category: 'risk',
                    level: 'critical',
                    network: runNetwork,
                    coin: survivingLeg.coin,
                    title: '自动引擎单腿回滚未确认告警',
                    message: `${survivingLeg.coin} 单腿已成交且回滚未确认，请立即人工检查仓位并必要时执行熔断平仓。`,
                  });
                }
              }
            }
          }
          if (sLive && lLive) {
            autoArbRunner.executedCount += 1;
            orderActuallySubmitted = true;
          }
          const sTag = formatOrderStatusTag(sSt);
          const lTag = formatOrderStatusTag(lSt);
          logTradingEvent({
            action: 'auto-arb/deploy_funding_pair',
            network: runNetwork,
            ok: sLive && lLive,
            pair: { short: shortLeg.coin, long: longLeg.coin },
            legs: [
              { coin: shortLeg.coin, side: 'short', px: sPx, status: sTag },
              { coin: longLeg.coin, side: 'long', px: lPx, status: lTag },
            ],
            unwindNote,
          });
          logDetail = `空 ${shortLeg.coin}@${sPx}(${sTag}) + 多 ${longLeg.coin}@${lPx}(${lTag})${unwindNote}`;
        }

        invalidateTradingCaches(runNetwork);
        finalState = await collectTestnetArbState(mainAddress, cfg.notionalUsd, runNetwork);
      }

      if (autoArbRunner.epoch !== runEpoch) return;

      const finalPair = buildDeltaNeutralFundingPair(
        allowedSet
          ? finalState.opportunities.filter((o) => allowedSet.has(o.coin.toUpperCase()))
          : finalState.opportunities,
        pairLegNotional,
      );
      autoArbRunner.latestSnapshot = {
        opportunities: finalState.opportunities,
        fundingPair: finalPair,
        performance: finalState.performance,
        openOrders: finalState.openOrders,
        balances: finalState.balances,
      };
      autoArbRunner.consecutiveErrors = 0;
      autoArbRunner.cooldownUntil = null;
      autoArbRunner.lastCycleAt = Date.now();
      autoArbRunner.nextCycleAt = autoArbRunner.running
        ? autoArbRunner.lastCycleAt + cfg.intervalSec * 1000
        : null;

      autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
        id: `auto-${cycleNo}-${Date.now()}`,
        timestamp: Date.now(),
        cycle: cycleNo,
        action: decision.action === 'skip' && cfg.mode === 'scan_only' ? 'scan' : decision.action,
        coin: autoArbRunner.lastDecision.coin,
        summary: `${trigger === 'manual' ? '[单次] ' : ''}${decision.reason}`,
        ...(logDetail ? { detail: logDetail } : {}),
      });

      const topOpp = finalState.opportunities.find((o) => o.executable);
      const notifPrefs = notificationService.getPreferences();
      if (topOpp && topOpp.netCaptureAfterMakerFeesBps >= notifPrefs.minOpportunityBps) {
        void notificationService.send({
          category: 'opportunity',
          level: 'info',
          network: runNetwork,
          coin: topOpp.coin,
          title: `扫描发现高优套利机会 (+${topOpp.netCaptureAfterMakerFeesBps} bps)`,
          message: `${topOpp.strategyLabel} · Oracle 基差 ${topOpp.oracleBasisBps} bps · 年化费率 ${topOpp.fundingAprPct}% · 建议 ALO ${topOpp.quoteBidPx} / ${topOpp.quoteAskPx}`,
          dedupeKey: `opp:${runNetwork}:${topOpp.coin}`,
        });
      }
      if (orderActuallySubmitted) {
        void notificationService.send({
          category: 'execution',
          level: 'info',
          network: runNetwork,
          coin: autoArbRunner.lastDecision.coin,
          title: `自动引擎执行：${decision.action}`,
          message: logDetail ? `${decision.reason}（${logDetail}）` : decision.reason,
        });
      }
    } catch (err) {
      if (autoArbRunner.epoch !== runEpoch) return;
      autoArbRunner.consecutiveErrors += 1;
      autoArbRunner.lastCycleAt = Date.now();
      const errMsg = err instanceof Error ? err.message : '未知网络或签名异常';
      autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
        id: `auto-err-${cycleNo}-${Date.now()}`,
        timestamp: Date.now(),
        cycle: cycleNo,
        action: 'error',
        coin: null,
        summary: `第 #${cycleNo} 轮执行异常（连续 ${autoArbRunner.consecutiveErrors}/${cfg.maxConsecutiveErrors} 次）：${errMsg}`,
      });
      const cooldownMs = computeAutoArbCooldownMs(
        autoArbRunner.consecutiveErrors,
        cfg.maxConsecutiveErrors,
      );
      if (cooldownMs > 0) {
        const cooldownSec = Math.round(cooldownMs / 1000);
        autoArbRunner.cooldownUntil = Date.now() + cooldownMs;
        autoArbRunner.nextCycleAt = autoArbRunner.cooldownUntil;
        const coolMsg = `连续 ${autoArbRunner.consecutiveErrors} 次异常，进入 ${cooldownSec}s 自动冷却，随后自动恢复巡检（无需人工重启）。最后异常：${errMsg}`;
        autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
          id: `auto-cooldown-${cycleNo}-${Date.now()}`,
          timestamp: Date.now(),
          cycle: cycleNo,
          action: 'lifecycle',
          coin: null,
          summary: coolMsg,
        });
        if (autoArbRunner.consecutiveErrors === cfg.maxConsecutiveErrors) {
          void notificationService.send({
            category: 'risk',
            level: 'warn',
            network: runNetwork,
            title: '自动套利引擎进入临时冷却（将自动恢复）',
            message: coolMsg,
          });
        }
      }
    } finally {
      autoArbRunner.cycleInFlight = false;
      autoArbRunner.activeCyclePromise = null;
      tradingActionInFlight = false;
    }
    })();

    autoArbRunner.activeCyclePromise = cycleWork;
    await cycleWork;
  }

  // Non-sensitive public summary so the UI shows live autonomous status without requiring token unlock.
  app.get('/api/hyperliquid/testnet-arb/auto/summary', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(buildAutoArbPublicSummary());
  });

  app.get('/api/hyperliquid/testnet-arb/auto/status', requireTradingAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.json(buildAutoArbStatusPayload());
  });

  app.post('/api/hyperliquid/testnet-arb/auto/start', requireTradingAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.body?.network ?? req.query?.network, 'testnet');
    const nextConfig = sanitizeAutoArbConfig(req.body as Record<string, unknown>);
    if (
      nextConfig.mode !== 'scan_only' &&
      blockIfMainnetTradingDisabled(network, res, 'testnet-arb/auto/start')
    ) {
      return;
    }
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (!mainAddress || (nextConfig.mode !== 'scan_only' && !agentKey)) {
      return res.status(400).json({
        ok: false,
        error: `服务端未配置有效的 HL_MAIN_ADDRESS 或 HL_AGENT_PRIVATE_KEY，无法启动 ${networkLabel(network)} 自动引擎。`,
      });
    }

    startAutoArbLoop(network, nextConfig, '已启动');

    return res.json({
      ...buildAutoArbStatusPayload(),
      message: `${networkLabel(network)} 自动扫描与套利引擎已启动（每 ${nextConfig.intervalSec}s 自动巡检）。`,
    });
  });

  if (enableAutoResume) {
    const bootPolicy = loadTestnetAutoArbBootPolicy();
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (
      bootPolicy.shouldStart &&
      mainAddress &&
      (bootPolicy.config.mode === 'scan_only' || agentKey)
    ) {
      const label =
        bootPolicy.reason === 'resume' ? '服务重启自动恢复' : '服务启动全自动托管';
      startAutoArbLoop('testnet', bootPolicy.config, label);
    }
  }

  app.post('/api/hyperliquid/testnet-arb/auto/stop', requireTradingAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const runNetwork = autoArbRunner.network;
    const cancelOpenOrders = Boolean(req.body?.cancelOpenOrders);
    stopAutoArbLoop(
      cancelOpenOrders
        ? `用户手动停止并撤销全部 ${networkLabel(runNetwork)} 挂单。`
        : `用户手动停止 ${networkLabel(runNetwork)} 自动扫描套利引擎。`,
      { manuallyStopped: true },
    );

    let canceledCount = 0;
    let cancelError: string | null = null;
    if (cancelOpenOrders && runNetwork === 'mainnet' && !isMainnetTradingAllowed()) {
      cancelError = '服务端未开启 ALLOW_MAINNET_TRADING=true，无法执行主网撤单（自动引擎已停止）。';
    } else if (cancelOpenOrders) {
      // Wait up to 5s for any in-flight cycle to unwind cleanly before canceling so we never silently skip cancel.
      if (autoArbRunner.activeCyclePromise) {
        await Promise.race([
          autoArbRunner.activeCyclePromise.catch(() => undefined),
          new Promise((r) => setTimeout(r, 5_000)),
        ]);
      }
      const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
      const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
      if (!mainAddress || !agentKey) {
        cancelError = '服务端未配置有效的账户凭证，未能撤单。';
      } else if (tradingActionInFlight) {
        cancelError = '另一笔交易操作仍在执行中，撤单未能立即完成，请稍后使用紧急熔断全撤。';
      } else {
        tradingActionInFlight = true;
        try {
          const transport = new HttpTransport({ isTestnet: runNetwork === 'testnet', timeout: 6_000 });
          const info = new InfoClient({ transport });
          const wallet = privateKeyToAccount(agentKey);
          const exchange = new ExchangeClient({ wallet, transport });
          const [perpMetaRaw, orders] = await Promise.all([
            info.metaAndAssetCtxs(),
            info.openOrders({ user: mainAddress }),
          ]);
          const [perpMeta] = perpMetaRaw;
          const idxByCoin = new Map<string, number>();
          perpMeta.universe.forEach((u, idx) => idxByCoin.set(u.name, idx));
          const cancels = (Array.isArray(orders) ? orders : [])
            .map((o) => {
              const a = idxByCoin.get(o.coin);
              return a !== undefined ? { a, o: o.oid } : null;
            })
            .filter((x): x is { a: number; o: number } => x !== null);
          const cancelRes = await cancelOrdersResilient(exchange, cancels);
          canceledCount = cancelRes.canceledCount;
          if (cancelRes.errors.length > 0) {
            cancelError = cancelRes.errors.join('；');
          }
          invalidateTradingCaches(runNetwork);
          autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
            id: `auto-cancel-${Date.now()}`,
            timestamp: Date.now(),
            cycle: autoArbRunner.cycleCount,
            action: cancelError ? 'error' : 'lifecycle',
            coin: null,
            summary: cancelError
              ? `停止时部分撤单异常（已撤 ${canceledCount} 笔）：${cancelError}`
              : `紧急撤单完成：已撤销 ${canceledCount} 笔 ${networkLabel(runNetwork)} 挂单。`,
          });
        } catch (err) {
          cancelError = err instanceof Error ? err.message : '未知错误';
          autoArbRunner.logs = appendAutoArbLog(autoArbRunner.logs, {
            id: `auto-cancel-err-${Date.now()}`,
            timestamp: Date.now(),
            cycle: autoArbRunner.cycleCount,
            action: 'error',
            coin: null,
            summary: `停止时撤单异常：${cancelError}`,
          });
        } finally {
          tradingActionInFlight = false;
        }
      }
    }

    return res.json({
      ...buildAutoArbStatusPayload(),
      ok: !cancelError,
      canceledCount,
      ...(cancelError ? { error: cancelError } : {}),
      message: cancelError
        ? `自动引擎已停止，但撤单未完全确认：${cancelError}`
        : cancelOpenOrders
          ? `自动引擎已停止，并撤销了 ${canceledCount} 笔 ${networkLabel(runNetwork)} 活动挂单。`
          : '自动扫描套利引擎已停止。',
    });
  });

  app.post('/api/hyperliquid/testnet-arb/auto/tick', requireTradingAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (autoArbRunner.running || autoArbRunner.cycleInFlight) {
      return res.status(409).json({
        ok: false,
        error: '自动引擎正在后台运行或巡检中，请先停止自动循环后再执行单次巡检。',
      });
    }
    const network = parseNetwork(req.body?.network ?? req.query?.network, autoArbRunner.network);
    const nextConfig =
      req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0
        ? sanitizeAutoArbConfig({
            ...autoArbRunner.config,
            ...(req.body as Record<string, unknown>),
          })
        : autoArbRunner.config;
    if (
      nextConfig.mode !== 'scan_only' &&
      blockIfMainnetTradingDisabled(network, res, 'testnet-arb/auto/tick')
    ) {
      return;
    }
    const mainAddress = normalizeEthAddress(process.env.HL_MAIN_ADDRESS);
    const agentKey = normalizePrivateKeyHex(process.env.HL_AGENT_PRIVATE_KEY);
    if (!mainAddress || (nextConfig.mode !== 'scan_only' && !agentKey)) {
      return res.status(400).json({
        ok: false,
        error: `服务端未配置有效的 HL_MAIN_ADDRESS 或 HL_AGENT_PRIVATE_KEY，无法执行 ${networkLabel(network)} 单次巡检。`,
      });
    }
    if (autoArbRunner.network !== network) {
      autoArbRunner.network = network;
      autoArbRunner.latestSnapshot = null;
      autoArbRunner.lastDecision = null;
    }
    autoArbRunner.config = nextConfig;
    await runAutoArbCycle('manual');
    return res.json({
      ...buildAutoArbStatusPayload(),
      message:
        autoArbRunner.lastDecision?.reason ??
        `已完成单次 ${networkLabel(network)} 自动扫描与策略评估。`,
    });
  });

  // === Server-Side Webhook Notification Status, Preferences & Live Test ===
  app.get('/api/notifications/status', requireTradingAuth, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      ok: true,
      ...notificationService.getStatus(),
    });
  });

  app.post('/api/notifications/config', requireTradingAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const nextPrefs = notificationService.updatePreferences(
      req.body as Record<string, unknown>,
    );
    return res.json({
      ok: true,
      ...notificationService.getStatus(),
      preferences: nextPrefs,
      message: '通知推送规则已更新。',
    });
  });

  app.post('/api/notifications/test', requireTradingAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const network = parseNetwork(req.body?.network ?? req.query?.network, 'testnet');
    const entry = await notificationService.send({
      category: 'test',
      level: 'info',
      network,
      title: 'Webhook 通知通道测试',
      message: `来自 HyperQuant Lab（${networkLabel(network)}）的测试推送，当前时间 ${new Date().toISOString()}。`,
    });
    const delivered = Boolean(entry?.delivered);
    return res.status(delivered ? 200 : 400).json({
      ok: delivered,
      entry,
      ...notificationService.getStatus(),
      error: delivered ? undefined : (entry?.error ?? '测试消息发送失败'),
      message: delivered
        ? `测试消息已通过 ${entry?.provider.toUpperCase()} Webhook 发送成功。`
        : undefined,
    });
  });

  app.post('/api/ai/strategy-advice', async (req, res) => {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return res.status(503).json({
        error: '当前未配置 GEMINI_API_KEY，请在 Settings > Secrets 中添加密钥以启用 AI 深度诊断。',
      });
    }

    const { params, kpis, peerBenchmark, quantitativeSummary, suggestions } = req.body ?? {};
    if (
      !params ||
      typeof params !== 'object' ||
      !kpis ||
      typeof kpis !== 'object' ||
      !sanitizeCoinSymbol((params as Record<string, unknown>).coin)
    ) {
      return res.status(400).json({ error: '缺少有效的策略参数、交易标的或回测指标数据。' });
    }

    const serializedParams = JSON.stringify(params).slice(0, 4000);
    const serializedKpis = JSON.stringify(kpis).slice(0, 4000);
    const serializedPeer = JSON.stringify(peerBenchmark ?? {}).slice(0, 2000);
    const serializedSuggestions = JSON.stringify(suggestions ?? []).slice(0, 3000);

    try {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          },
        },
      });

      const prompt = [
        '你是一位资深加密永续合约量化交易策略顾问，擅长 Hyperliquid 资金费率套利、Avellaneda-Stoikov 做市（inventorySkewGamma、quoteSpreadBps、maxInventoryPct）与中性网格（gridRangePct、gridCount）。',
        '请结合以下当前回测指标（特别是最大回撤 maxDrawdownPct、胜率 winRatePct、夏普比率 sharpeRatio、手续费与滑点磨损）与历史同类策略基准表现，给出精炼、可执行的参数调优建议（全部使用简体中文，保持客观简洁，不输出多余寒暄）：',
        `策略参数: ${serializedParams}`,
        `回测指标: ${serializedKpis}`,
        `同类历史基准: ${serializedPeer}`,
        `定量诊断摘要: ${String(quantitativeSummary ?? '').slice(0, 1200)}`,
        `候选参数调整方向: ${serializedSuggestions}`,
      ].join('\n');

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            '你是机构级量化策略诊断助手。请严格输出符合 JSON Schema 的简体中文诊断，每条建议控制在 60 字以内，明确提及具体参数名（如 inventorySkewGamma、quoteSpreadBps、gridRangePct、minFundingAprThreshold）。',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              summary: {
                type: Type.STRING,
                description: '一句话总结当前策略的最大回撤与胜率相对历史同类的定位。',
              },
              keyDiagnosis: {
                type: Type.STRING,
                description: '指出造成回撤偏高、胜率偏低或扣费损耗的核心参数原因。',
              },
              recommendations: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    rationale: { type: Type.STRING },
                    expectedImpact: { type: Type.STRING },
                  },
                },
              },
            },
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      if (!rawText) {
        return res.status(502).json({ error: 'AI 模型返回内容为空，请稍后重试。' });
      }
      const parsed = JSON.parse(rawText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return res.status(502).json({ error: 'AI 模型返回格式异常，请稍后重试。' });
      }
      const record = parsed as Record<string, unknown>;
      const recommendations = Array.isArray(record.recommendations)
        ? record.recommendations
            .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
            .map((item) => ({
              title: String(item.title ?? ''),
              rationale: String(item.rationale ?? ''),
              expectedImpact: String(item.expectedImpact ?? ''),
            }))
        : [];
      return res.json({
        summary: String(record.summary ?? ''),
        keyDiagnosis: String(record.keyDiagnosis ?? ''),
        recommendations,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '未知错误';
      return res.status(502).json({
        error: `AI 深度诊断调用失败：${msg}。请检查 Settings > Secrets 中的 API Key 配置后重试。`,
      });
    }
  });

  // Catch unmatched /api/* routes with clean JSON 404 (never fall through to SPA HTML)
  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  // Structured JSON error handler (e.g. invalid JSON payload)
  app.use(
    (
      err: Error & { status?: number; type?: string },
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (res.headersSent) return next(err);
      if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: '请求体 JSON 格式无效。' });
      }
      if (req.path.startsWith('/api')) {
        return res.status(err.status || 500).json({ error: '服务内部异常，请稍后重试。' });
      }
      return next(err);
    },
  );

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      '/assets',
      express.static(path.join(distPath, 'assets'), {
        maxAge: '1y',
        immutable: true,
      }),
    );
    app.use(
      express.static(distPath, {
        index: false,
        maxAge: '1h',
      }),
    );
    app.get('*', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app;
}

export interface RunningServer {
  app: express.Express;
  server: Server;
}

/**
 * Builds the app and binds it. Returns the live `http.Server` so callers (tests) can bind
 * PORT=0 to get an ephemeral port and shut it down deterministically.
 */
export async function startServer(): Promise<RunningServer> {
  const app = await createApp({ enableAutoResume: true });
  const port = resolveServerPort(process.argv, process.env);
  const server = await new Promise<Server>((resolve, reject) => {
    const instance = app.listen(port, '0.0.0.0', () => resolve(instance));
    instance.once('error', reject);
  });
  server.on('close', () => {
    for (const cleanup of activeShutdownHooks) {
      cleanup();
    }
    activeShutdownHooks.clear();
  });
  const actualPort = (server.address() as AddressInfo | null)?.port ?? port;
  console.log(`HyperQuant Lab server running on http://0.0.0.0:${actualPort}`);
  return { app, server };
}

function registerProcessHandlers(server: Server) {
  const gracefulShutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down HTTP server gracefully...`);
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 8_000).unref();
  };

  process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.on('SIGINT', () => gracefulShutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    console.error('Unhandled Promise Rejection:', reason);
  });
}

// Only bind a port when this file is the process entrypoint: importing it (route tests,
// tooling) must have no listen side effect.
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === __filename) {
  startServer()
    .then(({ server }) => registerProcessHandlers(server))
    .catch((err) => {
      console.error('Failed to start HyperQuant Lab server:', err);
      process.exit(1);
    });
}
