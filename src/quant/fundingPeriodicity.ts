import { calcFundingApr } from './engine';
import type { HourlyFundingPoint } from './types';

export interface FundingTrendPoint {
  index: number;
  timestamp: number;
  fundingRate: number;
  rateBpsPerHour: number;
  aprPct: number;
  ma12AprPct: number;
  utcHour: number;
}

export interface IntradayFundingBucket {
  id: string;
  label: string;
  hourStart: number;
  hourEnd: number;
  avgAprPct: number;
  avgBpsPerHour: number;
  positiveSharePct: number;
  sampleCount: number;
  isPeakWindow: boolean;
}

export interface FundingPeriodicityReport {
  points: FundingTrendPoint[];
  buckets: IntradayFundingBucket[];
  avgAprPct: number;
  latestAprPct: number;
  peakAprPct: number;
  troughAprPct: number;
  positiveSharePct: number;
  longestPositiveStreakHours: number;
  peakBucket: IntradayFundingBucket | null;
  troughBucket: IntradayFundingBucket | null;
  cycleAmplitudeAprPct: number;
  cycleInsight: string;
}

const BUCKET_DEFS = [
  { id: '00-04', label: '00–04 UTC', hourStart: 0, hourEnd: 4 },
  { id: '04-08', label: '04–08 UTC', hourStart: 4, hourEnd: 8 },
  { id: '08-12', label: '08–12 UTC', hourStart: 8, hourEnd: 12 },
  { id: '12-16', label: '12–16 UTC', hourStart: 12, hourEnd: 16 },
  { id: '16-20', label: '16–20 UTC', hourStart: 16, hourEnd: 20 },
  { id: '20-24', label: '20–24 UTC', hourStart: 20, hourEnd: 24 },
] as const;

export function analyzeFundingPeriodicity(
  fundingHistory: HourlyFundingPoint[],
): FundingPeriodicityReport {
  if (!fundingHistory || fundingHistory.length === 0) {
    return {
      points: [],
      buckets: BUCKET_DEFS.map((b) => ({
        ...b,
        avgAprPct: 0,
        avgBpsPerHour: 0,
        positiveSharePct: 0,
        sampleCount: 0,
        isPeakWindow: false,
      })),
      avgAprPct: 0,
      latestAprPct: 0,
      peakAprPct: 0,
      troughAprPct: 0,
      positiveSharePct: 0,
      longestPositiveStreakHours: 0,
      peakBucket: null,
      troughBucket: null,
      cycleAmplitudeAprPct: 0,
      cycleInsight: '暂无历史资金费率数据可供周期性分析。',
    };
  }

  const aprs = fundingHistory.map((pt) => calcFundingApr(pt.fundingRate));
  const points: FundingTrendPoint[] = fundingHistory.map((pt, idx) => {
    const winStart = Math.max(0, idx - 11);
    let winSum = 0;
    for (let j = winStart; j <= idx; j++) {
      winSum += aprs[j];
    }
    const ma12AprPct = winSum / (idx - winStart + 1);
    const utcHour = new Date(pt.timestamp).getUTCHours();

    return {
      index: idx,
      timestamp: pt.timestamp,
      fundingRate: pt.fundingRate,
      rateBpsPerHour: Number((pt.fundingRate * 10_000).toFixed(4)),
      aprPct: Number(aprs[idx].toFixed(2)),
      ma12AprPct: Number(ma12AprPct.toFixed(2)),
      utcHour,
    };
  });

  let sumApr = 0;
  let peakAprPct = -Infinity;
  let troughAprPct = Infinity;
  let positiveCount = 0;
  let currStreak = 0;
  let longestPositiveStreakHours = 0;

  for (const pt of points) {
    sumApr += pt.aprPct;
    if (pt.aprPct > peakAprPct) peakAprPct = pt.aprPct;
    if (pt.aprPct < troughAprPct) troughAprPct = pt.aprPct;
    if (pt.aprPct > 0) {
      positiveCount += 1;
      currStreak += 1;
      if (currStreak > longestPositiveStreakHours) longestPositiveStreakHours = currStreak;
    } else {
      currStreak = 0;
    }
  }

  const avgAprPct = Number((sumApr / points.length).toFixed(2));
  const latestAprPct = points[points.length - 1].aprPct;
  const positiveSharePct = Number(((positiveCount / points.length) * 100).toFixed(1));

  // Build 4-hour intraday UTC session buckets to surface cyclical arbitrage patterns
  const rawBuckets = BUCKET_DEFS.map((def) => {
    const matching = points.filter((p) => p.utcHour >= def.hourStart && p.utcHour < def.hourEnd);
    const n = matching.length;
    const bAvgApr = n > 0 ? matching.reduce((acc, p) => acc + p.aprPct, 0) / n : 0;
    const bAvgBps = n > 0 ? matching.reduce((acc, p) => acc + p.rateBpsPerHour, 0) / n : 0;
    const bPosShare = n > 0 ? (matching.filter((p) => p.aprPct > 0).length / n) * 100 : 0;
    return {
      ...def,
      avgAprPct: Number(bAvgApr.toFixed(2)),
      avgBpsPerHour: Number(bAvgBps.toFixed(3)),
      positiveSharePct: Number(bPosShare.toFixed(1)),
      sampleCount: n,
      isPeakWindow: false,
    };
  });

  const nonEmptyBuckets = rawBuckets.filter((b) => b.sampleCount > 0);
  let peakBucket: IntradayFundingBucket | null = null;
  let troughBucket: IntradayFundingBucket | null = null;

  if (nonEmptyBuckets.length > 0) {
    peakBucket = nonEmptyBuckets.reduce((best, curr) =>
      curr.avgAprPct > best.avgAprPct ? curr : best,
    );
    troughBucket = nonEmptyBuckets.reduce((worst, curr) =>
      curr.avgAprPct < worst.avgAprPct ? curr : worst,
    );
    peakBucket.isPeakWindow = true;
  }

  const cycleAmplitudeAprPct =
    peakBucket && troughBucket
      ? Number((peakBucket.avgAprPct - troughBucket.avgAprPct).toFixed(2))
      : 0;

  let cycleInsight = '';
  if (positiveSharePct >= 75 && peakBucket) {
    cycleInsight = `近 ${points.length}h 正费率占比 ${positiveSharePct}%（最长连续正费率 ${longestPositiveStreakHours}h），${peakBucket.label} 均值最高（${peakBucket.avgAprPct >= 0 ? '+' : ''}${peakBucket.avgAprPct.toFixed(1)}% APR），具备持续期现套利底仓条件。`;
  } else if (positiveSharePct >= 45 && peakBucket && troughBucket) {
    cycleInsight = `费率呈明显潮汐周期（时段极差 ${cycleAmplitudeAprPct.toFixed(1)}% APR）：${peakBucket.label} 溢价偏强、${troughBucket.label} 偏弱，建议结合开平仓阈值择时捕获波段。`;
  } else {
    cycleInsight = `近 ${points.length}h 正费率仅占 ${positiveSharePct}%，费率偏冷或转负阶段较多，建议等待 12h 均线上穿开仓门槛后再部署期现套利。`;
  }

  return {
    points,
    buckets: rawBuckets,
    avgAprPct,
    latestAprPct,
    peakAprPct: Number(peakAprPct.toFixed(2)),
    troughAprPct: Number(troughAprPct.toFixed(2)),
    positiveSharePct,
    longestPositiveStreakHours,
    peakBucket,
    troughBucket,
    cycleAmplitudeAprPct,
    cycleInsight,
  };
}
