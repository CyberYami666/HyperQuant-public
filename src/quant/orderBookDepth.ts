import type { HourlyCandle, OrderBookLevel, OrderBookSnapshot } from './types';

export type OrderBookTradeSide = 'both' | 'buy' | 'sell';

export interface DepthDistributionPoint {
  px: number;
  levelUsd: number;
  cumulativeUsd: number;
  distanceBps: number; // negative for bids, positive for asks
}

export interface HistoricalVolumeProfile {
  hoursSampled: number;
  avgHourlyVolumeUsd: number;
  medianHourlyVolumeUsd: number;
  p20HourlyVolumeUsd: number;
  p80HourlyVolumeUsd: number;
  volumeCv: number;
  avgHourlyRangeBps: number;
  p80HourlyRangeBps: number;
  deepSessionDepthScale: number; // > 1 during high-volume periods
  thinSessionDepthScale: number; // < 1 during low-volume volatile periods
}

export interface VolumeTierSlippageBand {
  orderSizeUsd: number;
  label: string;
  minSlippageBps: number; // lower bound (deep / P80 liquidity session)
  expectedSlippageBps: number; // current L2 book VWAP + volume-calibrated tail
  maxSlippageBps: number; // upper bound (thin / P20 liquidity + volatile session)
  expectedCostUsd: number;
  maxCostUsd: number;
  pctOfAvgHourlyVolume: number;
  exhaustsVisibleBook: boolean;
  liquidityGrade: '充裕' | '适中' | '偏紧' | '高冲击';
}

export interface OrderBookDepthAnalysis {
  coin: string;
  midPx: number;
  spreadBps: number;
  bidDepth: DepthDistributionPoint[]; // ordered best-bid -> deepest-bid
  askDepth: DepthDistributionPoint[]; // ordered best-ask -> deepest-ask
  totalBidDepthUsd: number;
  totalAskDepthUsd: number;
  totalVisibleDepthUsd: number;
  maxCumDepthUsd: number;
  maxDistanceBps: number;
  depthImbalancePct: number; // -100 to +100
  volumeProfile: HistoricalVolumeProfile;
  slippageTiers: VolumeTierSlippageBand[];
}

export const ORDER_SIZE_TIERS: Array<{ usd: number; label: string }> = [
  { usd: 5_000, label: '$5k' },
  { usd: 25_000, label: '$25k' },
  { usd: 100_000, label: '$100k' },
  { usd: 250_000, label: '$250k' },
  { usd: 500_000, label: '$500k' },
  { usd: 1_000_000, label: '$1M' },
];

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return 0;
  const idx = clamp((sortedAsc.length - 1) * p, 0, sortedAsc.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedAsc[lo];
  const frac = idx - lo;
  return sortedAsc[lo] * (1 - frac) + sortedAsc[hi] * frac;
}

export function computeHistoricalVolumeProfile(
  candles: HourlyCandle[],
  fallbackDayNtlVlm?: number,
): HistoricalVolumeProfile {
  const hourlyNotional = candles
    .map((c) => c.volume * c.close)
    .filter((v) => Number.isFinite(v) && v > 0);
  const hourlyRangesBps = candles
    .filter((c) => c.close > 0 && c.high >= c.low)
    .map((c) => ((c.high - c.low) / c.close) * 10_000);

  if (hourlyNotional.length === 0) {
    const fallbackHourly = Math.max(250_000, (fallbackDayNtlVlm ?? 12_000_000) / 24);
    return {
      hoursSampled: 0,
      avgHourlyVolumeUsd: Number(fallbackHourly.toFixed(0)),
      medianHourlyVolumeUsd: Number(fallbackHourly.toFixed(0)),
      p20HourlyVolumeUsd: Number((fallbackHourly * 0.55).toFixed(0)),
      p80HourlyVolumeUsd: Number((fallbackHourly * 1.55).toFixed(0)),
      volumeCv: 0.45,
      avgHourlyRangeBps: 85,
      p80HourlyRangeBps: 130,
      deepSessionDepthScale: 1.25,
      thinSessionDepthScale: 0.65,
    };
  }

  const sortedVol = [...hourlyNotional].sort((a, b) => a - b);
  const avgHourlyVolumeUsd =
    hourlyNotional.reduce((acc, v) => acc + v, 0) / hourlyNotional.length;
  const medianHourlyVolumeUsd = Math.max(1, percentile(sortedVol, 0.5));
  const p20HourlyVolumeUsd = Math.max(1, percentile(sortedVol, 0.2));
  const p80HourlyVolumeUsd = Math.max(medianHourlyVolumeUsd, percentile(sortedVol, 0.8));

  const variance =
    hourlyNotional.reduce((acc, v) => acc + Math.pow(v - avgHourlyVolumeUsd, 2), 0) /
    hourlyNotional.length;
  const volumeCv = avgHourlyVolumeUsd > 0 ? Math.sqrt(variance) / avgHourlyVolumeUsd : 0.4;

  const sortedRanges = [...hourlyRangesBps].sort((a, b) => a - b);
  const avgHourlyRangeBps =
    hourlyRangesBps.length > 0
      ? hourlyRangesBps.reduce((acc, r) => acc + r, 0) / hourlyRangesBps.length
      : 80;
  const p80HourlyRangeBps =
    sortedRanges.length > 0 ? percentile(sortedRanges, 0.8) : avgHourlyRangeBps * 1.4;

  // Higher historical volume dispersion -> wider depth expansion/contraction envelope
  const deepSessionDepthScale = Number(
    clamp(Math.sqrt(p80HourlyVolumeUsd / medianHourlyVolumeUsd), 1.15, 2.1).toFixed(3),
  );
  const thinSessionDepthScale = Number(
    clamp(Math.sqrt(p20HourlyVolumeUsd / medianHourlyVolumeUsd), 0.35, 0.82).toFixed(3),
  );

  return {
    hoursSampled: hourlyNotional.length,
    avgHourlyVolumeUsd: Number(avgHourlyVolumeUsd.toFixed(0)),
    medianHourlyVolumeUsd: Number(medianHourlyVolumeUsd.toFixed(0)),
    p20HourlyVolumeUsd: Number(p20HourlyVolumeUsd.toFixed(0)),
    p80HourlyVolumeUsd: Number(p80HourlyVolumeUsd.toFixed(0)),
    volumeCv: Number(volumeCv.toFixed(2)),
    avgHourlyRangeBps: Number(avgHourlyRangeBps.toFixed(1)),
    p80HourlyRangeBps: Number(p80HourlyRangeBps.toFixed(1)),
    deepSessionDepthScale,
    thinSessionDepthScale,
  };
}

/**
 * Walks one side of the L2 order book for `orderUsd`, scaling visible liquidity by
 * `depthScale` (to model deep vs thin historical volume regimes) and extending beyond
 * the deepest visible level using a square-root Kyle/Almgren-Chriss market impact tail
 * calibrated to historical hourly volume & realized range volatility.
 */
export function walkOrderBookSlippageBps(params: {
  levels: OrderBookLevel[];
  midPx: number;
  orderUsd: number;
  side: 'buy' | 'sell';
  depthScale: number;
  volMultiplier: number;
  avgHourlyVolumeUsd: number;
  avgHourlyRangeBps: number;
}): { slippageBps: number; exhaustsVisibleBook: boolean } {
  const {
    levels,
    midPx,
    orderUsd,
    side,
    depthScale,
    volMultiplier,
    avgHourlyVolumeUsd,
    avgHourlyRangeBps,
  } = params;

  if (midPx <= 0 || orderUsd <= 0 || levels.length === 0) {
    return { slippageBps: 0, exhaustsVisibleBook: true };
  }

  const ordered = [...levels]
    .filter((l) => l.px > 0 && l.ntl > 0)
    .sort((a, b) => (side === 'buy' ? a.px - b.px : b.px - a.px));

  if (ordered.length === 0) {
    return { slippageBps: 0, exhaustsVisibleBook: true };
  }

  let remainingUsd = orderUsd;
  let weightedSlipBpsSum = 0;
  let lastDistBps = Math.max(0.2, Math.abs(((ordered[0].px - midPx) / midPx) * 10_000));
  let visibleScaledDepthUsd = 0;

  for (const lvl of ordered) {
    const distBps = Math.max(0.05, Math.abs(((lvl.px - midPx) / midPx) * 10_000));
    lastDistBps = distBps;
    const availUsd = lvl.ntl * depthScale;
    visibleScaledDepthUsd += availUsd;

    if (remainingUsd <= 0) continue;
    const fillUsd = Math.min(remainingUsd, availUsd);
    // In volatile regimes, effective spread widens modestly even inside visible levels
    const adjustedDistBps = distBps * (1 + (volMultiplier - 1) * 0.45);
    weightedSlipBpsSum += fillUsd * adjustedDistBps;
    remainingUsd -= fillUsd;
  }

  const exhaustsVisibleBook = orderUsd > visibleScaledDepthUsd;

  if (remainingUsd > 0) {
    // Beyond visible L2 depth: smooth square-root market impact anchored to hourly volume & realized volatility
    const safeHourlyVol = Math.max(100_000, avgHourlyVolumeUsd);
    const participationRatio = remainingUsd / (safeHourlyVol * Math.max(0.25, depthScale));
    // Almgren-Chriss style temporary impact: ~Y * sigma_h * sqrt(Q / V_h)
    const sigmaBps = Math.max(25, avgHourlyRangeBps * 0.65);
    const tailExtraBps = Math.min(450, sigmaBps * volMultiplier * Math.sqrt(participationRatio) * 1.4);
    const tailAvgSlipBps = lastDistBps * (1 + (volMultiplier - 1) * 0.45) + tailExtraBps * 0.65;
    weightedSlipBpsSum += remainingUsd * tailAvgSlipBps;
  }

  const vwapSlippageBps = Math.min(600, weightedSlipBpsSum / orderUsd);
  return {
    slippageBps: Number(Math.max(0.05, vwapSlippageBps).toFixed(2)),
    exhaustsVisibleBook,
  };
}

function classifyLiquidityGrade(expectedSlippageBps: number): VolumeTierSlippageBand['liquidityGrade'] {
  if (expectedSlippageBps <= 3.5) return '充裕';
  if (expectedSlippageBps <= 12) return '适中';
  if (expectedSlippageBps <= 30) return '偏紧';
  return '高冲击';
}

export function analyzeOrderBookDepthAndSlippage(
  orderBook: OrderBookSnapshot,
  candles: HourlyCandle[],
  side: OrderBookTradeSide = 'both',
  dayNtlVlm?: number,
): OrderBookDepthAnalysis {
  const sortedBids = [...orderBook.bids]
    .filter((l) => l.px > 0 && l.ntl > 0)
    .sort((a, b) => b.px - a.px);
  const sortedAsks = [...orderBook.asks]
    .filter((l) => l.px > 0 && l.ntl > 0)
    .sort((a, b) => a.px - b.px);

  const midPx =
    orderBook.midPx > 0
      ? orderBook.midPx
      : sortedBids[0] && sortedAsks[0]
        ? (sortedBids[0].px + sortedAsks[0].px) / 2
        : 1;

  let cumBid = 0;
  const bidDepth: DepthDistributionPoint[] = sortedBids.map((lvl) => {
    cumBid += lvl.ntl;
    return {
      px: lvl.px,
      levelUsd: Number(lvl.ntl.toFixed(2)),
      cumulativeUsd: Number(cumBid.toFixed(2)),
      distanceBps: Number((((lvl.px - midPx) / midPx) * 10_000).toFixed(2)),
    };
  });

  let cumAsk = 0;
  const askDepth: DepthDistributionPoint[] = sortedAsks.map((lvl) => {
    cumAsk += lvl.ntl;
    return {
      px: lvl.px,
      levelUsd: Number(lvl.ntl.toFixed(2)),
      cumulativeUsd: Number(cumAsk.toFixed(2)),
      distanceBps: Number((((lvl.px - midPx) / midPx) * 10_000).toFixed(2)),
    };
  });

  const totalBidDepthUsd = Number(cumBid.toFixed(2));
  const totalAskDepthUsd = Number(cumAsk.toFixed(2));
  const totalVisibleDepthUsd = Number((totalBidDepthUsd + totalAskDepthUsd).toFixed(2));
  const maxCumDepthUsd = Math.max(totalBidDepthUsd, totalAskDepthUsd, 1);
  const maxDistanceBps = Math.max(
    1,
    ...bidDepth.map((p) => Math.abs(p.distanceBps)),
    ...askDepth.map((p) => Math.abs(p.distanceBps)),
  );
  const depthImbalancePct =
    totalVisibleDepthUsd > 0
      ? Number((((totalBidDepthUsd - totalAskDepthUsd) / totalVisibleDepthUsd) * 100).toFixed(1))
      : 0;

  const volumeProfile = computeHistoricalVolumeProfile(candles, dayNtlVlm);
  const volShockRatio = clamp(
    volumeProfile.p80HourlyRangeBps / Math.max(10, volumeProfile.avgHourlyRangeBps),
    1.18,
    1.95,
  );

  const evalSideScenario = (
    orderUsd: number,
    targetSide: 'buy' | 'sell',
    depthScale: number,
    volMultiplier: number,
  ) =>
    walkOrderBookSlippageBps({
      levels: targetSide === 'buy' ? sortedAsks : sortedBids,
      midPx,
      orderUsd,
      side: targetSide,
      depthScale,
      volMultiplier,
      avgHourlyVolumeUsd: volumeProfile.avgHourlyVolumeUsd,
      avgHourlyRangeBps: volumeProfile.avgHourlyRangeBps,
    });

  const evalCombined = (orderUsd: number, depthScale: number, volMultiplier: number) => {
    if (side === 'buy') return evalSideScenario(orderUsd, 'buy', depthScale, volMultiplier);
    if (side === 'sell') return evalSideScenario(orderUsd, 'sell', depthScale, volMultiplier);
    const buyRes = evalSideScenario(orderUsd, 'buy', depthScale, volMultiplier);
    const sellRes = evalSideScenario(orderUsd, 'sell', depthScale, volMultiplier);
    return {
      slippageBps: Number(((buyRes.slippageBps + sellRes.slippageBps) / 2).toFixed(2)),
      exhaustsVisibleBook: buyRes.exhaustsVisibleBook || sellRes.exhaustsVisibleBook,
    };
  };

  const slippageTiers: VolumeTierSlippageBand[] = ORDER_SIZE_TIERS.map((tier) => {
    const lowRes = evalCombined(tier.usd, volumeProfile.deepSessionDepthScale, 0.85);
    const midRes = evalCombined(tier.usd, 1.0, 1.0);
    const highRes = evalCombined(tier.usd, volumeProfile.thinSessionDepthScale, volShockRatio);

    const minSlip = Math.min(lowRes.slippageBps, midRes.slippageBps);
    const maxSlip = Math.max(highRes.slippageBps, midRes.slippageBps);
    const expectedSlip = midRes.slippageBps;

    return {
      orderSizeUsd: tier.usd,
      label: tier.label,
      minSlippageBps: Number(minSlip.toFixed(2)),
      expectedSlippageBps: Number(expectedSlip.toFixed(2)),
      maxSlippageBps: Number(maxSlip.toFixed(2)),
      expectedCostUsd: Number((tier.usd * (expectedSlip / 10_000)).toFixed(2)),
      maxCostUsd: Number((tier.usd * (maxSlip / 10_000)).toFixed(2)),
      pctOfAvgHourlyVolume: Number(
        ((tier.usd / Math.max(1, volumeProfile.avgHourlyVolumeUsd)) * 100).toFixed(2),
      ),
      exhaustsVisibleBook: midRes.exhaustsVisibleBook,
      liquidityGrade: classifyLiquidityGrade(expectedSlip),
    };
  });

  return {
    coin: orderBook.coin,
    midPx,
    spreadBps: orderBook.spreadBps,
    bidDepth,
    askDepth,
    totalBidDepthUsd,
    totalAskDepthUsd,
    totalVisibleDepthUsd,
    maxCumDepthUsd,
    maxDistanceBps: Number(maxDistanceBps.toFixed(2)),
    depthImbalancePct,
    volumeProfile,
    slippageTiers,
  };
}
