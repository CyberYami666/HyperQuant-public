import { formatHyperliquidPrice } from './testnetProbe';

export interface TestnetArbCandidateInput {
  coin: string;
  assetIndex: number;
  szDecimals: number;
  maxLeverage: number;
  markPx: number;
  oraclePx: number;
  fundingHourly: number;
  dayNtlVlmUsd: number;
  openInterestUsd: number;
  bestBid: number;
  bestAsk: number;
  spotPairDisplay: string | null;
  spotDayNtlVlmUsd: number;
  spotMidPx: number;
}

export interface TestnetArbOpportunity {
  coin: string;
  assetIndex: number;
  szDecimals: number;
  strategyKind: 'oracle_basis_maker' | 'maker_spread_capture';
  strategyLabel: string;
  executable: boolean;
  spotArbViable: boolean;
  spotArbReason: string;
  markPx: number;
  oraclePx: number;
  bestBid: number;
  bestAsk: number;
  bookSpreadBps: number;
  oracleBasisBps: number;
  fundingAprPct: number;
  dayNtlVlmUsd: number;
  quoteBidPx: string;
  quoteAskPx: string;
  quoteSz: string;
  quoteNotionalUsd: number;
  grossCaptureBps: number;
  netCaptureAfterMakerFeesBps: number;
  expectedProfitPerCycleUsd: number;
  biasDirection: 'short_skew' | 'neutral';
  score: number;
  rationale: string;
}

export interface ArbitragePerformanceSummary {
  totalRealizedPnlUsd: number;
  totalFeesUsd: number;
  netRealizedUsd: number;
  totalFundingUsd: number;
  fillsCount: number;
  openOrdersCount: number;
  openPositionsCount: number;
  totalUnrealizedPnlUsd: number;
  positions: Array<{
    coin: string;
    szi: number;
    entryPx: number;
    unrealizedPnlUsd: number;
    positionValueUsd: number;
  }>;
  recentFills: Array<{
    coin: string;
    side: string;
    px: number;
    sz: number;
    closedPnlUsd: number;
    feeUsd: number;
    time: number;
  }>;
}

const MAKER_FEE_ROUND_TRIP_BPS = 3.0; // Hyperliquid Tier 0: 1.5 bps maker * 2 sides
export const MAX_SINGLE_LEG_NOTIONAL_USD = 1000;
export const MAX_PAIR_LEG_NOTIONAL_USD = 1000;
export const MIN_CONTROLLED_LEVERAGE = 1;
export const MAX_CONTROLLED_LEVERAGE = 5;
export const DEFAULT_CONTROLLED_LEVERAGE = 4;

export const BASELINE_ARB_SCAN_COINS = [
  'BTC',
  'ETH',
  'SOL',
  'HYPE',
  'PURR',
  'ARB',
  'OP',
  'AVAX',
  'BNB',
  'SUI',
  'DOGE',
  'XRP',
] as const;

export function selectDynamicArbScanCoins(input: {
  perpUniverse: Array<{ name?: string; isDelisted?: boolean }>;
  perpCtxs: Array<{ dayNtlVlm?: string | number } | undefined>;
  positionCoins?: string[];
  openOrderCoins?: string[];
  extraCoin?: string;
  maxCoins?: number;
}): string[] {
  const {
    perpUniverse,
    perpCtxs,
    positionCoins = [],
    openOrderCoins = [],
    extraCoin,
    maxCoins = 28,
  } = input;

  const limit = Math.max(1, Math.min(48, Math.round(maxCoins)));
  const activeUniverse = new Map<string, number>();
  for (let i = 0; i < perpUniverse.length; i += 1) {
    const u = perpUniverse[i];
    if (!u?.name || u.isDelisted) continue;
    const vol = Number(perpCtxs[i]?.dayNtlVlm ?? 0);
    activeUniverse.set(u.name, Number.isFinite(vol) ? vol : 0);
  }

  const picked: string[] = [];
  const seen = new Set<string>();
  const addIfActive = (coin?: string | null) => {
    if (!coin || picked.length >= limit) return;
    const clean = coin.trim();
    if (!clean || seen.has(clean) || !activeUniverse.has(clean)) return;
    seen.add(clean);
    picked.push(clean);
  };

  addIfActive(extraCoin);
  for (const c of positionCoins) addIfActive(c);
  for (const c of openOrderCoins) addIfActive(c);

  const byVolume = Array.from(activeUniverse.entries())
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name);
  for (const c of byVolume) {
    if (picked.length >= limit) break;
    addIfActive(c);
  }
  for (const c of BASELINE_ARB_SCAN_COINS) {
    if (picked.length >= limit) break;
    addIfActive(c);
  }

  return picked;
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  const limit = Math.max(1, Math.min(items.length || 1, Math.round(concurrency)));
  let nextIdx = 0;
  const workers = Array.from({ length: limit }, async () => {
    while (true) {
      const i = nextIdx;
      nextIdx += 1;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

export function clampControlledLeverage(
  raw: unknown,
  fallback = DEFAULT_CONTROLLED_LEVERAGE,
  assetMaxLeverage?: number | null,
): number {
  const parsed =
    raw === null || raw === undefined || typeof raw === 'boolean' || (typeof raw === 'string' && raw.trim() === '')
      ? fallback
      : Number(raw);
  const safeRequested = Number.isFinite(parsed) ? Math.round(parsed) : fallback;
  const assetCap =
    typeof assetMaxLeverage === 'number' && Number.isFinite(assetMaxLeverage) && assetMaxLeverage >= 1
      ? Math.floor(assetMaxLeverage)
      : MAX_CONTROLLED_LEVERAGE;
  const hardCap = Math.max(MIN_CONTROLLED_LEVERAGE, Math.min(MAX_CONTROLLED_LEVERAGE, assetCap));
  return Math.max(MIN_CONTROLLED_LEVERAGE, Math.min(hardCap, safeRequested));
}

function computeTickSize(midPx: number, szDecimals: number): number {
  if (!Number.isFinite(midPx) || midPx <= 0) return 0.01;
  // Hyperliquid accepts integer prices unconditionally (even >= 100,000 where 5 sig figs would be step 10).
  if (midPx >= 100_000) return 1;
  const maxDecimals = Math.max(0, 6 - Math.max(0, szDecimals));
  const mag = Math.floor(Math.log10(midPx));
  const sigStep = 10 ** (mag - 4);
  const decimalStep = 10 ** -maxDecimals;
  return Math.max(sigStep, decimalStep);
}

export function buildSafeAloSpreadQuotes(input: {
  bestBid: number;
  bestAsk: number;
  markPx: number;
  oraclePx: number;
  szDecimals: number;
  targetNotionalUsd?: number;
  targetGrossSpreadBps?: number;
  oracleBasisBps?: number;
}): {
  quoteBidPx: string;
  quoteAskPx: string;
  quoteSz: string;
  quoteNotionalUsd: number;
  grossCaptureBps: number;
  netCaptureAfterMakerFeesBps: number;
  expectedProfitPerCycleUsd: number;
} | null {
  const {
    bestBid,
    bestAsk,
    markPx,
    oraclePx,
    szDecimals,
    targetNotionalUsd = 25,
    targetGrossSpreadBps = 9,
    oracleBasisBps = 0,
  } = input;

  if (bestBid <= 0 || bestAsk <= 0 || bestAsk <= bestBid) return null;
  const mid = (bestBid + bestAsk) / 2;
  const tick = computeTickSize(mid, szDecimals);

  // Skew center gently toward oracle when markPx deviates meaningfully (>25 bps),
  // capped tightly (±4 bps) so one leg never creeps to 1 tick from crossing the opposite side.
  const rawSkewRatio =
    oraclePx > 0 && Math.abs(oracleBasisBps) > 25
      ? Math.max(-0.0004, Math.min(0.0004, ((oraclePx - mid) / mid) * 0.15))
      : 0;
  const skewedMid = mid * (1 + rawSkewRatio);
  const halfSpread = Math.max(tick * 2, skewedMid * (targetGrossSpreadBps / 20_000));

  // Keep quotes competitive at top-of-book while strictly passive:
  // never step within 1 tick of the opposite side on wide books (reduces Post-Only rejections).
  const bookWidth = bestAsk - bestBid;
  const maxStepInside = bookWidth >= tick * 4 ? Math.floor(bookWidth / 3 / tick) * tick : 0;
  const safeMaxBid = Math.min(bestAsk - tick, bestBid + maxStepInside);
  const safeMinAsk = Math.max(bestBid + tick, bestAsk - maxStepInside);

  let bidCandidate = Math.min(skewedMid - halfSpread, safeMaxBid);
  let askCandidate = Math.max(skewedMid + halfSpread, safeMinAsk);

  // If book is tight, ensure at least 1 tick away from opposite side
  if (bidCandidate >= bestAsk) bidCandidate = bestAsk - tick;
  if (askCandidate <= bestBid) askCandidate = bestBid + tick;
  if (bidCandidate <= 0 || askCandidate <= bidCandidate) return null;

  const quoteBidPx = formatHyperliquidPrice(bidCandidate, szDecimals, false);
  const quoteAskPx = formatHyperliquidPrice(askCandidate, szDecimals, false);
  const bidNum = Number(quoteBidPx);
  const askNum = Number(quoteAskPx);
  if (!Number.isFinite(bidNum) || !Number.isFinite(askNum) || askNum <= bidNum) return null;
  if (bidNum >= bestAsk || askNum <= bestBid) return null;

  const decimals = Math.max(0, szDecimals);
  const step = 10 ** -decimals;
  const effectiveNotional = Math.max(15, Math.min(MAX_SINGLE_LEG_NOTIONAL_USD, targetNotionalUsd));
  const minSteps = Math.ceil(effectiveNotional / mid / step);
  const rawSz = Math.max(1, minSteps) * step;
  const quoteSz = rawSz.toFixed(decimals);
  const actualNotional = Number((Number(quoteSz) * mid).toFixed(2));
  if (actualNotional > Math.max(effectiveNotional * 1.35, MAX_SINGLE_LEG_NOTIONAL_USD * 1.15)) {
    return null;
  }

  const grossCaptureBps = Number((((askNum - bidNum) / mid) * 10_000).toFixed(2));
  const netCaptureAfterMakerFeesBps = Number((grossCaptureBps - MAKER_FEE_ROUND_TRIP_BPS).toFixed(2));
  const expectedProfitPerCycleUsd = Number(
    ((actualNotional * netCaptureAfterMakerFeesBps) / 10_000).toFixed(4),
  );

  return {
    quoteBidPx,
    quoteAskPx,
    quoteSz,
    quoteNotionalUsd: actualNotional,
    grossCaptureBps,
    netCaptureAfterMakerFeesBps,
    expectedProfitPerCycleUsd,
  };
}

export function rankTestnetArbitrageOpportunities(
  candidates: TestnetArbCandidateInput[],
  targetNotionalUsd = 25,
  network: 'mainnet' | 'testnet' = 'testnet',
): TestnetArbOpportunity[] {
  const results: TestnetArbOpportunity[] = [];
  const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';

  for (const c of candidates) {
    if (c.markPx <= 0 || c.bestBid <= 0 || c.bestAsk <= 0 || c.bestAsk <= c.bestBid) continue;
    if (c.dayNtlVlmUsd < 5_000) continue;

    const mid = (c.bestBid + c.bestAsk) / 2;
    const bookSpreadBps = Number((((c.bestAsk - c.bestBid) / mid) * 10_000).toFixed(2));
    const oracleBasisBps =
      c.oraclePx > 0 ? Number((((c.markPx - c.oraclePx) / c.oraclePx) * 10_000).toFixed(1)) : 0;
    const fundingAprPct = Number((c.fundingHourly * 24 * 365 * 100).toFixed(2));

    const spotArbViable =
      Boolean(c.spotPairDisplay) &&
      c.spotDayNtlVlmUsd >= 1_000 &&
      c.spotMidPx > 0 &&
      Math.abs((c.spotMidPx - c.markPx) / c.markPx) < 0.15;

    const spotArbReason = !c.spotPairDisplay
      ? `${netLabel} 无对应现货 USDC 交易对`
      : c.spotDayNtlVlmUsd < 1_000
        ? `${netLabel} 现货 ${c.spotPairDisplay} 24h 成交仅 $${Math.round(c.spotDayNtlVlmUsd)}，盘口价格失真`
        : Math.abs((c.spotMidPx - c.markPx) / c.markPx) >= 0.15
          ? `${netLabel} 现货 (${c.spotMidPx}) 与永续 (${c.markPx}) 价格严重脱锚`
          : '现货与永续双腿流动性可用';

    // Target gross spread right at top-of-book when spread already clears 3 bps maker fees,
    // avoiding pushing passive orders deep behind the book where they rarely fill.
    const desiredGrossBps = Math.max(6.5, Math.min(16, Math.max(bookSpreadBps + 1, 7.5)));
    const quotes = buildSafeAloSpreadQuotes({
      bestBid: c.bestBid,
      bestAsk: c.bestAsk,
      markPx: c.markPx,
      oraclePx: c.oraclePx,
      szDecimals: c.szDecimals,
      targetNotionalUsd,
      targetGrossSpreadBps: desiredGrossBps,
      oracleBasisBps,
    });
    if (!quotes) continue;

    const hasShortBasisCarry = oracleBasisBps >= 35 && fundingAprPct > 0;
    const hasLongBasisCarry = oracleBasisBps <= -35 && fundingAprPct < 0;
    const hasBasisCarry = hasShortBasisCarry || hasLongBasisCarry;
    const strategyKind: TestnetArbOpportunity['strategyKind'] = hasBasisCarry
      ? 'oracle_basis_maker'
      : 'maker_spread_capture';
    const strategyLabel = hasBasisCarry ? '预言机基差 + ALO 双向做市' : 'ALO 纯挂单价差收割';
    const biasDirection: TestnetArbOpportunity['biasDirection'] = hasShortBasisCarry
      ? 'short_skew'
      : 'neutral';

    const volumeScore = Math.min(40, Math.log10(Math.max(1000, c.dayNtlVlmUsd)) * 6.5);
    const spreadScore = Math.max(0, Math.min(35, quotes.netCaptureAfterMakerFeesBps * 3.2));
    const basisCarryScore = hasBasisCarry
      ? Math.min(25, Math.abs(oracleBasisBps) * 0.12 + Math.abs(fundingAprPct) * 0.5)
      : 0;
    const score = Number((volumeScore + spreadScore + basisCarryScore).toFixed(1));

    const rationaleParts = [
      `24h 成交 $${Math.round(c.dayNtlVlmUsd).toLocaleString('en-US')}`,
      `双向 ALO 毛点差 ${quotes.grossCaptureBps} bps（扣双边 Maker 3.0 bps 净赚 +${quotes.netCaptureAfterMakerFeesBps} bps）`,
    ];
    if (hasShortBasisCarry) {
      rationaleParts.push(
        `永续较 Oracle 溢价 +${oracleBasisBps} bps 且空头收息 +${fundingAprPct}% APR`,
      );
    } else if (hasLongBasisCarry) {
      rationaleParts.push(
        `永续较 Oracle 折价 ${oracleBasisBps} bps 且多头收息 ${fundingAprPct}% APR`,
      );
    }

    results.push({
      coin: c.coin,
      assetIndex: c.assetIndex,
      szDecimals: c.szDecimals,
      strategyKind,
      strategyLabel,
      executable: quotes.netCaptureAfterMakerFeesBps > 0 && c.dayNtlVlmUsd >= 20_000,
      spotArbViable,
      spotArbReason,
      markPx: c.markPx,
      oraclePx: c.oraclePx,
      bestBid: c.bestBid,
      bestAsk: c.bestAsk,
      bookSpreadBps,
      oracleBasisBps,
      fundingAprPct,
      dayNtlVlmUsd: Math.round(c.dayNtlVlmUsd),
      ...quotes,
      biasDirection,
      score,
      rationale: rationaleParts.join(' · '),
    });
  }

  return results.sort((a, b) => b.score - a.score);
}

export function summarizeArbitragePerformance(input: {
  perpPositions?: Array<{
    position?: {
      coin?: string;
      szi?: string;
      entryPx?: string;
      unrealizedPnl?: string;
      positionValue?: string;
    };
  }>;
  fills?: Array<{
    coin?: string;
    side?: string;
    px?: string;
    sz?: string;
    closedPnl?: string;
    fee?: string;
    feeToken?: string;
    time?: number;
  }>;
  openOrdersCount?: number;
  fundingUpdates?: Array<{
    delta?: {
      type?: string;
      usdc?: string;
    };
  }>;
}): ArbitragePerformanceSummary {
  const positions = (input.perpPositions ?? [])
    .map((p) => {
      const szi = Number(p.position?.szi ?? 0);
      return {
        coin: String(p.position?.coin ?? ''),
        szi,
        entryPx: Number(p.position?.entryPx ?? 0),
        unrealizedPnlUsd: Number(p.position?.unrealizedPnl ?? 0),
        positionValueUsd: Number(p.position?.positionValue ?? 0),
      };
    })
    .filter((p) => p.coin && p.szi !== 0);

  const perpFills = (input.fills ?? []).filter((f) => {
    const coin = String(f.coin ?? '');
    return Boolean(coin) && !coin.startsWith('@') && !coin.includes('/');
  });
  let totalRealizedPnlUsd = 0;
  let totalFeesUsd = 0;
  // Hyperliquid documents no ordering for userFills, so sort by time instead of trusting the
  // array order: "recent" must mean newest by timestamp, not "wherever the API put it".
  const recentFills = [...perpFills]
    .sort((a, b) => Number(b.time ?? 0) - Number(a.time ?? 0))
    .slice(0, 15)
    .map((f) => {
    const closedPnlUsd = Number(f.closedPnl ?? 0);
    const feeUsd = !f.feeToken || f.feeToken === 'USDC' ? Number(f.fee ?? 0) : 0;
    return {
      coin: String(f.coin ?? ''),
      side: String(f.side ?? ''),
      px: Number(f.px ?? 0),
      sz: Number(f.sz ?? 0),
      closedPnlUsd,
      feeUsd,
      time: Number(f.time ?? 0),
    };
  });

  for (const f of perpFills) {
    totalRealizedPnlUsd += Number(f.closedPnl ?? 0);
    if (!f.feeToken || f.feeToken === 'USDC') {
      totalFeesUsd += Number(f.fee ?? 0);
    }
  }

  let totalFundingUsd = 0;
  for (const u of input.fundingUpdates ?? []) {
    if (u.delta?.type === 'funding') {
      totalFundingUsd += Number(u.delta.usdc ?? 0);
    }
  }

  const totalUnrealizedPnlUsd = positions.reduce((sum, p) => sum + p.unrealizedPnlUsd, 0);
  const netRealizedUsd = totalRealizedPnlUsd - totalFeesUsd + totalFundingUsd;

  return {
    totalRealizedPnlUsd: Number(totalRealizedPnlUsd.toFixed(4)),
    totalFeesUsd: Number(totalFeesUsd.toFixed(4)),
    netRealizedUsd: Number(netRealizedUsd.toFixed(4)),
    totalFundingUsd: Number(totalFundingUsd.toFixed(4)),
    fillsCount: perpFills.length,
    openOrdersCount: input.openOrdersCount ?? 0,
    openPositionsCount: positions.length,
    totalUnrealizedPnlUsd: Number(totalUnrealizedPnlUsd.toFixed(4)),
    positions,
    recentFills,
  };
}

export interface DeltaNeutralPairLeg {
  coin: string;
  assetIndex: number;
  szDecimals: number;
  side: 'short' | 'long';
  markPx: number;
  oraclePx: number;
  bestBid: number;
  bestAsk: number;
  fundingAprPct: number;
  fundingHourlyBps: number;
  oracleBasisBps: number;
  aloEntryPx: string;
  sizeStr: string;
  notionalUsd: number;
}

export interface DeltaNeutralFundingPair {
  shortLeg: DeltaNeutralPairLeg;
  longLeg: DeltaNeutralPairLeg;
  legNotionalUsd: number;
  totalNotionalUsd: number;
  combinedFundingHourlyBps: number;
  combinedFundingAprPct: number;
  expectedHourlyFundingUsd: number;
  expectedDailyFundingUsd: number;
  combinedBasisConvergenceBps: number;
  roundTripMakerFeeUsd: number;
  breakEvenHours: number;
  rationale: string;
}

function buildPairLeg(
  opp: TestnetArbOpportunity,
  side: 'short' | 'long',
  legNotionalUsd: number,
): DeltaNeutralPairLeg | null {
  if (opp.bestBid <= 0 || opp.bestAsk <= 0 || opp.bestAsk <= opp.bestBid) return null;
  const mid = (opp.bestBid + opp.bestAsk) / 2;
  const tick = computeTickSize(mid, opp.szDecimals);
  // Join top-of-book on our passive side (strictly non-crossing for ALO)
  const rawPx =
    side === 'short'
      ? Math.max(opp.bestBid + tick, opp.bestAsk)
      : Math.min(opp.bestAsk - tick, opp.bestBid);
  const aloEntryPx = formatHyperliquidPrice(rawPx, opp.szDecimals, false);
  const pxNum = Number(aloEntryPx);
  if (!Number.isFinite(pxNum) || pxNum <= 0) return null;
  if (side === 'short' && pxNum <= opp.bestBid) return null;
  if (side === 'long' && pxNum >= opp.bestAsk) return null;

  const decimals = Math.max(0, opp.szDecimals);
  const step = 10 ** -decimals;
  const clampedNotional = Math.max(20, Math.min(MAX_PAIR_LEG_NOTIONAL_USD, legNotionalUsd));
  const steps = Math.max(1, Math.round(clampedNotional / pxNum / step));
  const rawSz = steps * step;
  const sizeStr = rawSz.toFixed(decimals);
  const notionalUsd = Number((Number(sizeStr) * pxNum).toFixed(2));
  if (notionalUsd < 11 || notionalUsd > Math.max(clampedNotional * 1.35, MAX_PAIR_LEG_NOTIONAL_USD * 1.15)) {
    return null;
  }

  const fundingHourlyBps = Number(((opp.fundingAprPct / 100 / 8760) * 10_000).toFixed(2));

  return {
    coin: opp.coin,
    assetIndex: opp.assetIndex,
    szDecimals: opp.szDecimals,
    side,
    markPx: opp.markPx,
    oraclePx: opp.oraclePx,
    bestBid: opp.bestBid,
    bestAsk: opp.bestAsk,
    fundingAprPct: opp.fundingAprPct,
    fundingHourlyBps,
    oracleBasisBps: opp.oracleBasisBps,
    aloEntryPx,
    sizeStr,
    notionalUsd,
  };
}

export function buildDeltaNeutralFundingPair(
  opportunities: TestnetArbOpportunity[],
  legNotionalUsd = 100,
): DeltaNeutralFundingPair | null {
  const liquid = opportunities.filter((o) => o.executable && o.dayNtlVlmUsd >= 50_000);
  if (liquid.length < 2) return null;

  // Hyperliquid's standard baseline funding is +10.95% APR (0.00125%/h).
  // Evaluate all liquid non-negative-short / negative-long pairs whose net combined funding
  // spread clears >= 40% APR (so e.g. Short BTC +10.95% / Long SOL -250% is not dropped).
  const shortCandidates = liquid
    .filter((o) => o.fundingAprPct >= 0)
    .sort(
      (a, b) =>
        b.fundingAprPct +
        Math.max(0, b.oracleBasisBps) * 0.4 +
        Math.log10(Math.max(10_000, b.dayNtlVlmUsd)) * 2 -
        (a.fundingAprPct +
          Math.max(0, a.oracleBasisBps) * 0.4 +
          Math.log10(Math.max(10_000, a.dayNtlVlmUsd)) * 2),
    );

  const longCandidates = liquid
    .filter((o) => o.fundingAprPct <= -10)
    .sort(
      (a, b) =>
        Math.abs(b.fundingAprPct) +
        Math.max(0, -b.oracleBasisBps) * 0.4 +
        Math.log10(Math.max(10_000, b.dayNtlVlmUsd)) * 2 -
        (Math.abs(a.fundingAprPct) +
          Math.max(0, -a.oracleBasisBps) * 0.4 +
          Math.log10(Math.max(10_000, a.dayNtlVlmUsd)) * 2),
    );

  let bestPair: { shortOpp: TestnetArbOpportunity; longOpp: TestnetArbOpportunity; score: number } | null = null;
  for (const s of shortCandidates) {
    for (const l of longCandidates) {
      if (s.coin === l.coin) continue;
      const combinedApr = Math.max(0, s.fundingAprPct) + Math.max(0, -l.fundingAprPct);
      if (combinedApr < 40) continue;
      const basisBonus = Math.max(0, s.oracleBasisBps) * 0.3 + Math.max(0, -l.oracleBasisBps) * 0.3;
      const liqBonus = Math.log10(Math.min(s.dayNtlVlmUsd, l.dayNtlVlmUsd)) * 5;
      const score = combinedApr + basisBonus + liqBonus;
      if (!bestPair || score > bestPair.score) {
        bestPair = { shortOpp: s, longOpp: l, score };
      }
    }
  }
  if (!bestPair) return null;

  const shortLeg = buildPairLeg(bestPair.shortOpp, 'short', legNotionalUsd);
  const longLeg = buildPairLeg(bestPair.longOpp, 'long', legNotionalUsd);
  if (!shortLeg || !longLeg) return null;
  const maxLeg = Math.max(shortLeg.notionalUsd, longLeg.notionalUsd);
  if (maxLeg <= 0 || Math.abs(shortLeg.notionalUsd - longLeg.notionalUsd) / maxLeg > 0.25) {
    return null;
  }

  const totalNotionalUsd = Number((shortLeg.notionalUsd + longLeg.notionalUsd).toFixed(2));
  // Short earns positive funding; Long earns negative funding
  const shortHourlyEarnUsd = (shortLeg.notionalUsd * Math.max(0, shortLeg.fundingHourlyBps)) / 10_000;
  const longHourlyEarnUsd = (longLeg.notionalUsd * Math.max(0, -longLeg.fundingHourlyBps)) / 10_000;
  const expectedHourlyFundingUsd = Number((shortHourlyEarnUsd + longHourlyEarnUsd).toFixed(4));
  const expectedDailyFundingUsd = Number((expectedHourlyFundingUsd * 24).toFixed(2));
  const combinedFundingHourlyBps = Number(
    (Math.max(0, shortLeg.fundingHourlyBps) + Math.max(0, -longLeg.fundingHourlyBps)).toFixed(2),
  );
  const combinedFundingAprPct = Number(
    (Math.max(0, shortLeg.fundingAprPct) + Math.max(0, -longLeg.fundingAprPct)).toFixed(1),
  );
  const combinedBasisConvergenceBps = Number(
    (Math.max(0, shortLeg.oracleBasisBps) + Math.max(0, -longLeg.oracleBasisBps)).toFixed(1),
  );
  // Both legs open + close at 1.5 bps maker each = 3.0 bps on total notional
  const roundTripMakerFeeUsd = Number(((totalNotionalUsd * MAKER_FEE_ROUND_TRIP_BPS) / 10_000).toFixed(4));
  const breakEvenHours =
    expectedHourlyFundingUsd > 0
      ? Number((roundTripMakerFeeUsd / expectedHourlyFundingUsd).toFixed(2))
      : 999;

  return {
    shortLeg,
    longLeg,
    legNotionalUsd: Number(((shortLeg.notionalUsd + longLeg.notionalUsd) / 2).toFixed(2)),
    totalNotionalUsd,
    combinedFundingHourlyBps,
    combinedFundingAprPct,
    expectedHourlyFundingUsd,
    expectedDailyFundingUsd,
    combinedBasisConvergenceBps,
    roundTripMakerFeeUsd,
    breakEvenHours,
    rationale: `做空 ${shortLeg.coin} (+${shortLeg.fundingAprPct}% APR / +${shortLeg.oracleBasisBps} bps 溢价) 对冲 做多 ${longLeg.coin} (${longLeg.fundingAprPct}% APR / ${longLeg.oracleBasisBps} bps 折价)，双腿叠加每小时吃息 +$${expectedHourlyFundingUsd.toFixed(4)}（约 ${breakEvenHours}h 覆盖双边 Maker 手续费）。`,
  };
}

export type InventoryAwareAloPlan =
  | {
      mode: 'quote_both';
      bidPx: string;
      askPx: string;
      sz: string;
      notionalUsd: number;
      grossSpreadBps: number;
      netSpreadBps: number;
    }
  | {
      mode: 'take_profit';
      side: 'buy' | 'sell';
      tpPx: string;
      sz: string;
      reduceOnly: true;
      lockedNetProfitBps: number;
    };

export function planInventoryAwareAloAction(input: {
  bestBid: number;
  bestAsk: number;
  szDecimals: number;
  currentSzi: number;
  entryPx: number;
  targetNotionalUsd?: number;
  minNetProfitBps?: number;
}): InventoryAwareAloPlan | null {
  const {
    bestBid,
    bestAsk,
    szDecimals,
    currentSzi,
    entryPx,
    targetNotionalUsd = 45,
    minNetProfitBps = 4.0,
  } = input;

  if (bestBid <= 0 || bestAsk <= 0 || bestAsk <= bestBid) return null;
  const mid = (bestBid + bestAsk) / 2;
  const tick = computeTickSize(mid, szDecimals);
  const decimals = Math.max(0, szDecimals);

  if (Math.abs(currentSzi) > 1e-8 && entryPx > 0) {
    const tpSz = Math.abs(currentSzi).toFixed(decimals);
    if (Number(tpSz) > 0) {
      const isLong = currentSzi > 0;
      const requiredGrossRatio = (MAKER_FEE_ROUND_TRIP_BPS + minNetProfitBps) / 10_000;
      const rawTp = isLong
        ? Math.max(bestBid + tick, entryPx * (1 + requiredGrossRatio))
        : Math.min(bestAsk - tick, entryPx * (1 - requiredGrossRatio));
      const tpPx = formatHyperliquidPrice(rawTp, szDecimals, false);
      const tpNum = Number(tpPx);
      if (!Number.isFinite(tpNum) || tpNum <= 0) return null;
      if (isLong && tpNum <= bestBid) return null;
      if (!isLong && tpNum >= bestAsk) return null;

      const grossEdgeBps = isLong
        ? ((tpNum - entryPx) / entryPx) * 10_000
        : ((entryPx - tpNum) / entryPx) * 10_000;

      return {
        mode: 'take_profit',
        side: isLong ? 'sell' : 'buy',
        tpPx,
        sz: tpSz,
        reduceOnly: true,
        lockedNetProfitBps: Number((grossEdgeBps - MAKER_FEE_ROUND_TRIP_BPS).toFixed(2)),
      };
    }
  }

  const targetGrossBps = Math.max(MAKER_FEE_ROUND_TRIP_BPS + minNetProfitBps + 1, 8.0);
  const halfSpread = Math.max(tick, mid * (targetGrossBps / 20_000));
  const rawBid = Math.min(bestBid, mid - halfSpread);
  const rawAsk = Math.max(bestAsk, mid + halfSpread);
  const bidPx = formatHyperliquidPrice(Math.min(rawBid, bestAsk - tick), szDecimals, false);
  const askPx = formatHyperliquidPrice(Math.max(rawAsk, bestBid + tick), szDecimals, false);
  const bidNum = Number(bidPx);
  const askNum = Number(askPx);
  if (!Number.isFinite(bidNum) || !Number.isFinite(askNum) || askNum <= bidNum) return null;
  if (bidNum >= bestAsk || askNum <= bestBid) return null;

  const step = 10 ** -decimals;
  const clampedNotional = Math.max(15, Math.min(MAX_SINGLE_LEG_NOTIONAL_USD, targetNotionalUsd));
  const steps = Math.max(1, Math.ceil(clampedNotional / mid / step));
  const sz = (steps * step).toFixed(decimals);
  const notionalUsd = Number((Number(sz) * mid).toFixed(2));
  if (notionalUsd > Math.max(clampedNotional * 1.35, MAX_SINGLE_LEG_NOTIONAL_USD * 1.15)) {
    return null;
  }
  const grossSpreadBps = Number((((askNum - bidNum) / mid) * 10_000).toFixed(2));
  const netSpreadBps = Number((grossSpreadBps - MAKER_FEE_ROUND_TRIP_BPS).toFixed(2));

  return {
    mode: 'quote_both',
    bidPx,
    askPx,
    sz,
    notionalUsd,
    grossSpreadBps,
    netSpreadBps,
  };
}

