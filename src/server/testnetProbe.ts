export interface TestnetProbeMarket {
  coin: string;
  perpFound: boolean;
  assetIndex: number | null;
  szDecimals: number | null;
  maxLeverage: number | null;
  markPx: number;
  bestBid: number;
  bestAsk: number;
  spreadBps: number;
  fundingAprPct: number;
  dayNtlVlmUsd: number;
  fundingSamplesCount: number;
  spotPairDisplay: string | null;
  spotApiName: string | null;
  spotAssetId: number | null;
  spotMidPx: number | null;
  spotDayNtlVlmUsd: number;
  spotBookOk: boolean;
  samplePerpLimitPx: string | null;
  sampleOrderSz: string | null;
  status: 'ready' | 'perp_only_or_spot_illiquid' | 'unavailable';
  diagnostics: string[];
}

export interface TestnetProbeReport {
  source: 'hyperliquid_testnet' | 'hyperliquid_mainnet' | 'error';
  network?: 'mainnet' | 'testnet';
  checkedAt: number;
  latencyMs: number;
  market: TestnetProbeMarket;
}

/**
 * Formats an order price using Hyperliquid's official tick/decimal precision rules:
 * - Integers are accepted as-is
 * - Otherwise <= 5 significant digits AND <= (isSpot ? 8 : 6) - szDecimals decimal places
 * - Never emits scientific notation (e.g. "1.2345e+5")
 */
export function formatHyperliquidPrice(
  price: number,
  szDecimals: number,
  isSpot = false,
): string {
  if (!Number.isFinite(price) || price <= 0) return '0';
  if (Number.isInteger(price)) return String(price);
  const maxDecimals = Math.max(0, (isSpot ? 8 : 6) - Math.max(0, szDecimals));
  const sigRounded = Number(price.toPrecision(5));
  const clamped = Number(sigRounded.toFixed(maxDecimals));
  const fixed = clamped.toFixed(maxDecimals);
  // Only trim zeros that belong to the fractional part: "3500" must never become "35".
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

export function buildTestnetProbeMarket(input: {
  coin: string;
  perpMeta: { universe: Array<{ name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean }> };
  perpCtxs: Array<Record<string, unknown>>;
  spotMeta: {
    tokens: Array<{ name: string; index: number; szDecimals?: number }>;
    universe: Array<{ tokens: number[]; name: string; index: number }>;
  } | null;
  spotCtxs: Array<Record<string, unknown>> | null;
  bookRaw: { levels?: Array<Array<{ px: string; sz: string }>> } | null;
  fundingRaw: Array<{ time: number; fundingRate: string; premium: string }> | null;
}): TestnetProbeMarket {
  const { coin, perpMeta, perpCtxs, spotMeta, spotCtxs, bookRaw, fundingRaw } = input;
  const idx = perpMeta.universe.findIndex((u) => u.name === coin && !u.isDelisted);
  if (idx < 0 || !perpCtxs[idx]) {
    return {
      coin,
      perpFound: false,
      assetIndex: null,
      szDecimals: null,
      maxLeverage: null,
      markPx: 0,
      bestBid: 0,
      bestAsk: 0,
      spreadBps: 0,
      fundingAprPct: 0,
      dayNtlVlmUsd: 0,
      fundingSamplesCount: 0,
      spotPairDisplay: null,
      spotApiName: null,
      spotAssetId: null,
      spotMidPx: null,
      spotDayNtlVlmUsd: 0,
      spotBookOk: false,
      samplePerpLimitPx: null,
      sampleOrderSz: null,
      status: 'unavailable',
      diagnostics: [`Hyperliquid Testnet 未找到活跃永续合约 ${coin}`],
    };
  }

  const u = perpMeta.universe[idx];
  const ctx = perpCtxs[idx];
  const markPx = Number(ctx.markPx ?? 0);
  const funding1h = Number(ctx.funding ?? 0);
  const fundingAprPct = Number((funding1h * 24 * 365 * 100).toFixed(2));
  const dayNtlVlmUsd = Math.round(Number(ctx.dayNtlVlm ?? 0));

  const bestBid = Number(bookRaw?.levels?.[0]?.[0]?.px ?? 0);
  const bestAsk = Number(bookRaw?.levels?.[1]?.[0]?.px ?? 0);
  const midPx = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : markPx;
  const spreadBps =
    midPx > 0 && bestAsk >= bestBid && bestBid > 0
      ? Number((((bestAsk - bestBid) / midPx) * 10000).toFixed(2))
      : 0;

  let spotPairDisplay: string | null = null;
  let spotApiName: string | null = null;
  let spotAssetId: number | null = null;
  let spotMidPx: number | null = null;
  let spotDayNtlVlmUsd = 0;

  if (spotMeta && spotCtxs) {
    const tokenByIndex = new Map(spotMeta.tokens.map((t) => [t.index, t]));
    for (let i = 0; i < spotMeta.universe.length; i += 1) {
      const sp = spotMeta.universe[i];
      if (!sp || sp.tokens.length < 2) continue;
      const base = tokenByIndex.get(sp.tokens[0])?.name;
      const quote = tokenByIndex.get(sp.tokens[1])?.name;
      if (quote === 'USDC' && (base === coin || base === `U${coin}`)) {
        spotPairDisplay = `${base}/${quote}`;
        spotApiName = sp.name;
        spotAssetId = 10000 + sp.index;
        const sctx = spotCtxs[i];
        const parsedMid = Number(sctx?.midPx ?? sctx?.markPx ?? 0);
        spotMidPx = Number.isFinite(parsedMid) && parsedMid > 0 ? parsedMid : null;
        spotDayNtlVlmUsd = Math.round(Number(sctx?.dayNtlVlm ?? 0));
        break;
      }
    }
  }

  // Spot orderbook is sane when spot exists, has non-zero volume or mid within 25% of perp markPx
  const spotPriceAligned =
    spotMidPx !== null &&
    markPx > 0 &&
    Math.abs(spotMidPx - markPx) / markPx <= 0.25;
  const spotBookOk = Boolean(spotApiName && spotPriceAligned && spotDayNtlVlmUsd >= 1000);

  const sampleRefPx = bestBid > 0 ? bestBid * 0.92 : markPx * 0.92;
  const samplePerpLimitPx =
    sampleRefPx > 0 ? formatHyperliquidPrice(sampleRefPx, u.szDecimals, false) : null;
  const rawSz = sampleRefPx > 0 ? Math.max(15 / sampleRefPx, 10 ** -u.szDecimals) : 0;
  const sampleOrderSz = rawSz > 0 ? rawSz.toFixed(u.szDecimals) : null;

  const diagnostics: string[] = [];
  if (bestBid <= 0 || bestAsk <= 0) {
    diagnostics.push('Testnet 永续盘口当前缺少双边报价');
  } else if (spreadBps > 50) {
    diagnostics.push(`Testnet 永续盘口点差偏宽 (${spreadBps} bps)，做市或高频挂单建议改用 ETH/BTC`);
  }
  if (!spotApiName) {
    diagnostics.push(`Testnet 未上线 ${coin} 现货对，期现套利测试请切换至做市/网格或换用 ETH/BTC`);
  } else if (!spotBookOk) {
    diagnostics.push(
      `Testnet 现货 ${spotPairDisplay} (${spotApiName}) 当前 24h 成交 $${spotDayNtlVlmUsd} 且价格偏离永续，期现套利双腿实盘前需在主网确认现货流动性`,
    );
  }
  if (dayNtlVlmUsd < 50_000) {
    diagnostics.push(`Testnet 永续 24h 成交额仅 $${dayNtlVlmUsd.toLocaleString()}，建议使用 ETH/BTC 进行稳定性联调`);
  }

  const status: TestnetProbeMarket['status'] =
    bestBid > 0 && bestAsk > 0 && dayNtlVlmUsd >= 50_000 && spotBookOk
      ? 'ready'
      : bestBid > 0 && bestAsk > 0
        ? 'perp_only_or_spot_illiquid'
        : 'unavailable';

  return {
    coin,
    perpFound: true,
    assetIndex: idx,
    szDecimals: u.szDecimals,
    maxLeverage: u.maxLeverage,
    markPx,
    bestBid,
    bestAsk,
    spreadBps,
    fundingAprPct,
    dayNtlVlmUsd,
    fundingSamplesCount: Array.isArray(fundingRaw) ? fundingRaw.length : 0,
    spotPairDisplay,
    spotApiName,
    spotAssetId,
    spotMidPx,
    spotDayNtlVlmUsd,
    spotBookOk,
    samplePerpLimitPx,
    sampleOrderSz,
    status,
    diagnostics,
  };
}
