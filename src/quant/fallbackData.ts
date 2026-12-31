import type {
  AssetHistoryResponse,
  HlpVaultSummary,
  HourlyCandle,
  HourlyFundingPoint,
  OverviewResponse,
  PerpMarket,
  SpotCarryPair,
} from './types';

export const FALLBACK_PERP_MARKETS: PerpMarket[] = [
  {
    coin: 'BTC',
    szDecimals: 5,
    maxLeverage: 40,
    markPx: 64654.0,
    oraclePx: 64671.0,
    midPx: 64653.5,
    prevDayPx: 64210.0,
    change24hPct: 0.69,
    funding1h: 0.0000125,
    fundingApr: 10.95,
    premiumBps: -2.63,
    basisBps: -2.63,
    openInterestUsd: 2621451830,
    dayNtlVlm: 3726222840,
    impactSpreadBps: 0.15,
  },
  {
    coin: 'ETH',
    szDecimals: 4,
    maxLeverage: 25,
    markPx: 2384.5,
    oraclePx: 2383.9,
    midPx: 2384.4,
    prevDayPx: 2352.0,
    change24hPct: 1.38,
    funding1h: 0.0000182,
    fundingApr: 15.94,
    premiumBps: 2.52,
    basisBps: 2.52,
    openInterestUsd: 1184200000,
    dayNtlVlm: 1845100000,
    impactSpreadBps: 0.42,
  },
  {
    coin: 'SOL',
    szDecimals: 2,
    maxLeverage: 20,
    markPx: 142.85,
    oraclePx: 142.74,
    midPx: 142.84,
    prevDayPx: 138.9,
    change24hPct: 2.84,
    funding1h: 0.0000265,
    fundingApr: 23.21,
    premiumBps: 7.71,
    basisBps: 7.71,
    openInterestUsd: 642800000,
    dayNtlVlm: 915400000,
    impactSpreadBps: 0.84,
  },
  {
    coin: 'HYPE',
    szDecimals: 2,
    maxLeverage: 10,
    markPx: 21.46,
    oraclePx: 21.42,
    midPx: 21.455,
    prevDayPx: 20.38,
    change24hPct: 5.3,
    funding1h: 0.000044,
    fundingApr: 38.54,
    premiumBps: 18.67,
    basisBps: 18.67,
    openInterestUsd: 492300000,
    dayNtlVlm: 742100000,
    impactSpreadBps: 1.4,
  },
  {
    coin: 'SUI',
    szDecimals: 1,
    maxLeverage: 10,
    markPx: 1.842,
    oraclePx: 1.84,
    midPx: 1.8418,
    prevDayPx: 1.795,
    change24hPct: 2.62,
    funding1h: 0.000031,
    fundingApr: 27.16,
    premiumBps: 10.87,
    basisBps: 10.87,
    openInterestUsd: 138400000,
    dayNtlVlm: 214000000,
    impactSpreadBps: 1.63,
  },
  {
    coin: 'PURR',
    szDecimals: 0,
    maxLeverage: 5,
    markPx: 0.0902,
    oraclePx: 0.0899,
    midPx: 0.09015,
    prevDayPx: 0.0944,
    change24hPct: -4.45,
    funding1h: 0.000052,
    fundingApr: 45.55,
    premiumBps: 33.37,
    basisBps: 33.37,
    openInterestUsd: 18200000,
    dayNtlVlm: 12400000,
    impactSpreadBps: 4.43,
  },
  {
    coin: 'ARB',
    szDecimals: 1,
    maxLeverage: 10,
    markPx: 0.614,
    oraclePx: 0.6142,
    midPx: 0.61405,
    prevDayPx: 0.621,
    change24hPct: -1.13,
    funding1h: -0.000009,
    fundingApr: -7.88,
    premiumBps: -3.26,
    basisBps: -3.26,
    openInterestUsd: 64500000,
    dayNtlVlm: 82100000,
    impactSpreadBps: 1.95,
  },
  {
    coin: 'DOGE',
    szDecimals: 0,
    maxLeverage: 10,
    markPx: 0.1684,
    oraclePx: 0.1682,
    midPx: 0.16838,
    prevDayPx: 0.1612,
    change24hPct: 4.47,
    funding1h: 0.000038,
    fundingApr: 33.29,
    premiumBps: 11.89,
    basisBps: 11.89,
    openInterestUsd: 215000000,
    dayNtlVlm: 389000000,
    impactSpreadBps: 1.19,
  },
];

export const FALLBACK_SPOT_CARRY: SpotCarryPair[] = [
  {
    perpCoin: 'HYPE',
    spotCoin: 'HYPE',
    spotPairName: 'HYPE/USDC',
    spotPx: 21.42,
    perpPx: 21.46,
    basisBps: 18.67,
    funding1h: 0.000044,
    grossFundingApr: 38.54,
    roundTripCostBps: 12.0,
    breakevenDays: 1.14,
    netApr30d: 37.08,
    spotDayNtlVlm: 265000000,
    perpOpenInterestUsd: 492300000,
  },
  {
    perpCoin: 'SOL',
    spotCoin: 'USOL',
    spotPairName: 'USOL/USDC',
    spotPx: 142.72,
    perpPx: 142.85,
    basisBps: 9.11,
    funding1h: 0.0000265,
    grossFundingApr: 23.21,
    roundTripCostBps: 12.0,
    breakevenDays: 1.89,
    netApr30d: 21.75,
    spotDayNtlVlm: 48200000,
    perpOpenInterestUsd: 642800000,
  },
  {
    perpCoin: 'ETH',
    spotCoin: 'UETH',
    spotPairName: 'UETH/USDC',
    spotPx: 2383.8,
    perpPx: 2384.5,
    basisBps: 2.94,
    funding1h: 0.0000182,
    grossFundingApr: 15.94,
    roundTripCostBps: 12.0,
    breakevenDays: 2.75,
    netApr30d: 14.48,
    spotDayNtlVlm: 84500000,
    perpOpenInterestUsd: 1184200000,
  },
  {
    perpCoin: 'BTC',
    spotCoin: 'UBTC',
    spotPairName: 'UBTC/USDC',
    spotPx: 64668.0,
    perpPx: 64654.0,
    basisBps: -2.16,
    funding1h: 0.0000125,
    grossFundingApr: 10.95,
    roundTripCostBps: 12.0,
    breakevenDays: 4.0,
    netApr30d: 9.49,
    spotDayNtlVlm: 142000000,
    perpOpenInterestUsd: 2621451830,
  },
  {
    perpCoin: 'PURR',
    spotCoin: 'PURR',
    spotPairName: 'PURR/USDC',
    spotPx: 0.0899,
    perpPx: 0.0902,
    basisBps: 33.37,
    funding1h: 0.000052,
    grossFundingApr: 45.55,
    roundTripCostBps: 12.0,
    breakevenDays: 0.96,
    netApr30d: 44.09,
    spotDayNtlVlm: 917945,
    perpOpenInterestUsd: 18200000,
  },
];

export const FALLBACK_HLP_VAULT: HlpVaultSummary = {
  name: 'Hyperliquidity Provider (HLP)',
  vaultAddress: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303',
  apr: 18.7,
  tvlUsd: 384500000,
  isClosed: false,
  allowDeposits: true,
  lockupDays: 4,
  leaderCommissionPct: 0,
  isFallback: true,
  portfolioSeries: Array.from({ length: 30 }, (_, idx) => {
    const baseTime = 1792000000000 + idx * 86400 * 1000;
    const pnl = 48200000 + idx * 195000 + Math.sin(idx * 0.7) * 240000;
    return {
      timestamp: baseTime,
      accountValue: 379000000 + idx * 185000 + Math.sin(idx * 0.7) * 240000,
      pnl,
    };
  }),
};

export const FALLBACK_OVERVIEW: OverviewResponse = {
  source: 'snapshot_fallback',
  fetchedAt: 1794816000000,
  perpMarkets: FALLBACK_PERP_MARKETS,
  spotCarryPairs: FALLBACK_SPOT_CARRY,
  hlpVault: FALLBACK_HLP_VAULT,
};

export function buildDeterministicAssetHistory(coin: string, basePrice = 21.46): AssetHistoryResponse {
  const matched = FALLBACK_PERP_MARKETS.find((m) => m.coin === coin);
  const anchorPx = matched ? matched.markPx : basePrice;
  const anchorFunding = matched ? matched.funding1h : 0.000025;
  const hours = 168;
  const startTs = 1794211200000;

  const candles: HourlyCandle[] = [];
  const fundingHistory: HourlyFundingPoint[] = [];
  let px = anchorPx * 0.975;

  // Preserve exact HYPE baseline for existing deterministic tests; give other coins distinct phases
  const coinHash =
    coin === 'HYPE'
      ? 0
      : Array.from(coin).reduce((acc, ch, idx) => acc + ch.charCodeAt(0) * (idx + 7), 0);
  const pricePhase = coin === 'HYPE' ? 0 : (coinHash % 17) * 0.37;
  const fundPhase = coin === 'HYPE' ? 0 : (coinHash % 23) * 0.43;
  const volFreq = coin === 'HYPE' ? 0.7 : 0.55 + (coinHash % 5) * 0.11;
  const basisVolBeta = coin === 'HYPE' ? 0 : (((coinHash % 7) - 3) / 6) * 0.45;

  for (let i = 0; i < hours; i++) {
    const t = startTs + i * 3600 * 1000;
    const wave =
      Math.sin(i * 0.31 + pricePhase) * 0.0042 +
      Math.cos(i * 0.13 + pricePhase * 0.6) * 0.0024 +
      0.00015;
    const open = px;
    const close = Number((open * (1 + wave)).toFixed(anchorPx < 1 ? 5 : 2));
    const volBurst = Math.abs(Math.sin(i * volFreq + pricePhase * 0.5));
    const rangeAbs = Math.abs(close - open) + open * (0.0028 + volBurst * 0.0022);
    const high = Number((Math.max(open, close) + rangeAbs * 0.55).toFixed(anchorPx < 1 ? 5 : 2));
    const low = Number((Math.min(open, close) - rangeAbs * 0.55).toFixed(anchorPx < 1 ? 5 : 2));
    const volume = Number((12000 + Math.abs(Math.cos(i * 0.4 + pricePhase)) * 28000).toFixed(2));
    candles.push({ timestamp: t, open, high, low, close, volume });

    const fundingRate = Number(
      (
        anchorFunding *
        (0.65 +
          0.6 * Math.sin(i * 0.19 + fundPhase) +
          0.25 * Math.cos(i * 0.07 + fundPhase * 0.8) +
          basisVolBeta * (volBurst - 0.5))
      ).toFixed(8),
    );
    fundingHistory.push({
      timestamp: t,
      fundingRate,
      premium: Number((fundingRate * 7.8).toFixed(7)),
    });
    px = close;
  }

  const spreadFrac = (matched?.impactSpreadBps ?? 1.2) / 10000;
  const pxDecimals = px < 1 ? 5 : px < 100 ? 3 : 2;
  const minHalfForTick = Math.pow(10, -pxDecimals) / Math.max(px, 1e-6);
  const half = Math.max(0.0001, spreadFrac / 2, minHalfForTick);
  const bids = Array.from({ length: 12 }, (_, i) => {
    const levelPx = Number((px * (1 - half * (i + 1) * (1 + i * 0.08))).toFixed(pxDecimals));
    const sz = Number(((24000 / px) * (1 + i * 0.45)).toFixed(2));
    return { px: levelPx, sz, ntl: Number((levelPx * sz).toFixed(2)) };
  });
  const asks = Array.from({ length: 12 }, (_, i) => {
    const levelPx = Number((px * (1 + half * (i + 1) * (1 + i * 0.08))).toFixed(pxDecimals));
    const sz = Number(((21000 / px) * (1 + i * 0.5)).toFixed(2));
    return { px: levelPx, sz, ntl: Number((levelPx * sz).toFixed(2)) };
  });

  const top5BidUsd = bids.slice(0, 5).reduce((acc, l) => acc + l.ntl, 0);
  const top5AskUsd = asks.slice(0, 5).reduce((acc, l) => acc + l.ntl, 0);

  return {
    source: 'snapshot_fallback',
    coin,
    fetchedAt: startTs + hours * 3600 * 1000,
    orderBook: {
      coin,
      timestamp: startTs + hours * 3600 * 1000,
      midPx: px,
      spreadBps: Number((((asks[0].px - bids[0].px) / px) * 10000).toFixed(2)),
      top5BidUsd,
      top5AskUsd,
      imbalance: Number(((top5BidUsd - top5AskUsd) / (top5BidUsd + top5AskUsd)).toFixed(3)),
      bids,
      asks,
    },
    candles,
    fundingHistory,
  };
}

export function buildDeterministicAssetHistoryForRange(
  coin: string,
  startTime: number,
  endTime: number,
  basePrice = 21.46,
): {
  source: 'snapshot_fallback';
  coin: string;
  startTime: number;
  endTime: number;
  fetchedAt: number;
  candles: HourlyCandle[];
  fundingHistory: HourlyFundingPoint[];
} {
  const matched = FALLBACK_PERP_MARKETS.find((m) => m.coin === coin);
  const anchorPx = matched ? matched.markPx : basePrice;
  const anchorFunding = matched ? matched.funding1h : 0.000025;
  const alignedStart = Math.floor(startTime / 3_600_000) * 3_600_000;
  const alignedEnd = Math.floor(endTime / 3_600_000) * 3_600_000;
  const hours = Math.max(24, Math.min(744, Math.round((alignedEnd - alignedStart) / 3_600_000) + 1));

  const coinHash = Array.from(coin).reduce((acc, ch, idx) => acc + ch.charCodeAt(0) * (idx + 7), 0);
  const pricePhase = (coinHash % 17) * 0.37;
  const fundPhase = (coinHash % 23) * 0.43;
  const volFreq = 0.55 + (coinHash % 5) * 0.11;

  const candles: HourlyCandle[] = [];
  const fundingHistory: HourlyFundingPoint[] = [];
  let px = anchorPx * 0.96;

  for (let i = 0; i < hours; i++) {
    const t = alignedStart + i * 3_600_000;
    const hourSeed = Math.floor(t / 3_600_000) % 2000;
    const wave =
      Math.sin(hourSeed * 0.31 + pricePhase) * 0.0044 +
      Math.cos(hourSeed * 0.13 + pricePhase * 0.6) * 0.0026 +
      0.00008;
    const open = px;
    const close = Number((open * (1 + wave)).toFixed(anchorPx < 1 ? 5 : 2));
    const volBurst = Math.abs(Math.sin(hourSeed * volFreq + pricePhase * 0.5));
    const rangeAbs = Math.abs(close - open) + open * (0.0028 + volBurst * 0.0024);
    const high = Number((Math.max(open, close) + rangeAbs * 0.55).toFixed(anchorPx < 1 ? 5 : 2));
    const low = Number((Math.min(open, close) - rangeAbs * 0.55).toFixed(anchorPx < 1 ? 5 : 2));
    const volume = Number((12000 + Math.abs(Math.cos(hourSeed * 0.4 + pricePhase)) * 28000).toFixed(2));
    candles.push({ timestamp: t, open, high, low, close, volume });

    // Multi-day funding regime shifts so different historical windows produce genuinely different funding distributions
    const regimeShift = Math.sin(hourSeed * 0.035 + fundPhase) * 0.55;
    const fundingRate = Number(
      (
        anchorFunding *
        (0.6 +
          regimeShift +
          0.55 * Math.sin(hourSeed * 0.19 + fundPhase) +
          0.25 * Math.cos(hourSeed * 0.07 + fundPhase * 0.8))
      ).toFixed(8),
    );
    fundingHistory.push({
      timestamp: t,
      fundingRate,
      premium: Number((fundingRate * 7.8).toFixed(7)),
    });
    px = close;
  }

  return {
    source: 'snapshot_fallback',
    coin,
    startTime: alignedStart,
    endTime: alignedStart + (hours - 1) * 3_600_000,
    fetchedAt: Date.now(),
    candles,
    fundingHistory,
  };
}
