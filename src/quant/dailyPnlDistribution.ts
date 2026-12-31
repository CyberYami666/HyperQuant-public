import type { BacktestPoint } from './types';

export type DailySampleMode = 'rolling_24h' | 'calendar_day';
export type FatTailRiskLevel = 'normal' | 'moderate' | 'elevated';

export interface DailyPnlSample {
  id: string;
  startTimestamp: number;
  endTimestamp: number;
  pnlUsd: number;
  returnPct: number;
}

export interface DailyDistributionBin {
  id: string;
  minPct: number;
  maxPct: number;
  midPct: number;
  label: string;
  count: number;
  empiricalPct: number; // % of samples in this bin
  normalExpectedPct: number; // Gaussian expected % in this bin
  deviationPct: number; // empiricalPct - normalExpectedPct
  avgPnlUsd: number;
  isLeftTail: boolean;
  isRightTail: boolean;
  hasFatTailExcess: boolean;
}

export interface DailyPnlDistributionAnalysis {
  mode: DailySampleMode;
  samples: DailyPnlSample[];
  sampleCount: number;
  meanPct: number;
  stdDevPct: number;
  skewness: number;
  excessKurtosis: number;
  minPct: number;
  maxPct: number;
  empiricalVar95Pct: number; // 5th percentile return (typically negative or lower bound)
  normalVar95Pct: number; // mean - 1.6449 * stdDev
  leftTailOutliers: number; // count < mean - 2*stdDev
  rightTailOutliers: number; // count > mean + 2*stdDev
  totalTailOutliers: number;
  expectedTwoSigmaOutliers: number; // 4.55% of sampleCount
  fatTailLevel: FatTailRiskLevel;
  fatTailLabel: string;
  fatTailSummary: string;
  bins: DailyDistributionBin[];
  normalCurvePoints: Array<{ xPct: number; expectedPct: number }>;
  binWidthPct: number;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

/**
 * Abramowitz & Stegun 7.1.26 approximation for erf(x), accurate to ~1.5e-7.
 */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const poly =
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t);
  return sign * (1 - poly * Math.exp(-ax * ax));
}

export function normalCdf(x: number, mean: number, stdDev: number): number {
  if (stdDev <= 1e-9) return x >= mean ? 1 : 0;
  const z = (x - mean) / (stdDev * Math.SQRT2);
  return 0.5 * (1 + erf(z));
}

export function normalPdf(x: number, mean: number, stdDev: number): number {
  if (stdDev <= 1e-9) return 0;
  const z = (x - mean) / stdDev;
  return Math.exp(-0.5 * z * z) / (stdDev * Math.sqrt(2 * Math.PI));
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const w = idx - lo;
  return sorted[lo] * (1 - w) + sorted[hi] * w;
}

export function extractDailyPnlSamples(
  points: BacktestPoint[],
  initialCapitalUsd: number,
  mode: DailySampleMode = 'rolling_24h',
): DailyPnlSample[] {
  if (points.length === 0) return [];
  const safeCap = Math.max(100, initialCapitalUsd);

  if (mode === 'calendar_day' || points.length < 24) {
    const chunkSize = Math.min(24, points.length);
    const out: DailyPnlSample[] = [];
    for (let i = 0; i < points.length; i += chunkSize) {
      const slice = points.slice(i, i + chunkSize);
      if (slice.length < 4 && out.length > 0) break;
      const startEq = i > 0 ? points[i - 1].equityUsd : safeCap;
      const endEq = slice[slice.length - 1].equityUsd;
      const pnlUsd = endEq - startEq;
      const returnPct = startEq > 0 ? (pnlUsd / startEq) * 100 : 0;
      out.push({
        id: `day-${out.length + 1}`,
        startTimestamp: slice[0].timestamp,
        endTimestamp: slice[slice.length - 1].timestamp,
        pnlUsd: round2(pnlUsd),
        returnPct: round3(returnPct),
      });
    }
    return out;
  }

  // Rolling 24-hour daily P&L windows across the hourly equity series
  const windowHours = 24;
  const out: DailyPnlSample[] = [];
  for (let end = windowHours - 1; end < points.length; end++) {
    const startIdx = end - windowHours + 1;
    const startEq = startIdx > 0 ? points[startIdx - 1].equityUsd : safeCap;
    const endEq = points[end].equityUsd;
    const pnlUsd = endEq - startEq;
    const returnPct = startEq > 0 ? (pnlUsd / startEq) * 100 : 0;
    out.push({
      id: `roll-${end}`,
      startTimestamp: points[startIdx].timestamp,
      endTimestamp: points[end].timestamp,
      pnlUsd: round2(pnlUsd),
      returnPct: round3(returnPct),
    });
  }
  return out;
}

export function analyzeDailyPnlDistribution(
  points: BacktestPoint[],
  initialCapitalUsd: number,
  mode: DailySampleMode = 'rolling_24h',
): DailyPnlDistributionAnalysis {
  const samples = extractDailyPnlSamples(points, initialCapitalUsd, mode);
  const n = samples.length;

  if (n === 0) {
    return {
      mode,
      samples: [],
      sampleCount: 0,
      meanPct: 0,
      stdDevPct: 0,
      skewness: 0,
      excessKurtosis: 0,
      minPct: 0,
      maxPct: 0,
      empiricalVar95Pct: 0,
      normalVar95Pct: 0,
      leftTailOutliers: 0,
      rightTailOutliers: 0,
      totalTailOutliers: 0,
      expectedTwoSigmaOutliers: 0,
      fatTailLevel: 'normal',
      fatTailLabel: '样本不足',
      fatTailSummary: '暂无足够回测数据计算每日盈亏分布与肥尾风险。',
      bins: [],
      normalCurvePoints: [],
      binWidthPct: 0,
    };
  }

  const values = samples.map((s) => s.returnPct);
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((acc, v) => acc + v, 0) / n;
  const variance = values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / Math.max(1, n);
  const stdDev = Math.sqrt(variance);

  let skewness = 0;
  let excessKurtosis = 0;
  if (stdDev > 1e-7 && n >= 3) {
    const m3 = values.reduce((acc, v) => acc + ((v - mean) / stdDev) ** 3, 0) / n;
    const m4 = values.reduce((acc, v) => acc + ((v - mean) / stdDev) ** 4, 0) / n;
    skewness = m3;
    excessKurtosis = m4 - 3;
  }

  const minPct = sorted[0];
  const maxPct = sorted[n - 1];
  const empiricalVar95Pct = percentileSorted(sorted, 0.05);
  const normalVar95Pct = mean - 1.64485 * stdDev;

  const leftThreshold = mean - 2 * stdDev;
  const rightThreshold = mean + 2 * stdDev;
  const leftTailOutliers = stdDev > 1e-7 ? values.filter((v) => v < leftThreshold).length : 0;
  const rightTailOutliers = stdDev > 1e-7 ? values.filter((v) => v > rightThreshold).length : 0;
  const totalTailOutliers = leftTailOutliers + rightTailOutliers;
  const expectedTwoSigmaOutliers = round2(n * 0.0455);

  // Build histogram bins spanning [minBound, maxBound]
  const binCount = n >= 20 ? 11 : Math.max(5, Math.min(7, n));
  const rawSpan = maxPct - minPct;
  const effectiveStd = Math.max(stdDev, 0.05);
  const spanMin = rawSpan > 1e-6 ? Math.min(minPct, mean - 2.6 * effectiveStd) : mean - 0.5;
  const spanMax = rawSpan > 1e-6 ? Math.max(maxPct, mean + 2.6 * effectiveStd) : mean + 0.5;
  const pad = Math.max((spanMax - spanMin) * 0.04, 0.02);
  const domainMin = spanMin - pad;
  const domainMax = spanMax + pad;
  const binWidthPct = (domainMax - domainMin) / binCount;

  const bins: DailyDistributionBin[] = [];
  for (let i = 0; i < binCount; i++) {
    const lo = domainMin + i * binWidthPct;
    const hi = i === binCount - 1 ? domainMax + 1e-6 : domainMin + (i + 1) * binWidthPct;
    const mid = (lo + hi) / 2;
    const matched = samples.filter((s) =>
      i === binCount - 1 ? s.returnPct >= lo && s.returnPct <= hi : s.returnPct >= lo && s.returnPct < hi,
    );
    const count = matched.length;
    const empiricalPct = (count / n) * 100;
    const normalProb =
      stdDev > 1e-7
        ? normalCdf(hi, mean, stdDev) - normalCdf(lo, mean, stdDev)
        : lo <= mean && mean < hi
          ? 1
          : 0;
    const normalExpectedPct = normalProb * 100;
    const deviationPct = empiricalPct - normalExpectedPct;
    const avgPnlUsd =
      count > 0 ? matched.reduce((acc, s) => acc + s.pnlUsd, 0) / count : 0;
    const isLeftTail = stdDev > 1e-7 && mid < mean - 1.25 * stdDev;
    const isRightTail = stdDev > 1e-7 && mid > mean + 1.25 * stdDev;
    const hasFatTailExcess = isLeftTail && count > 0 && deviationPct > 1.2;

    bins.push({
      id: `daily-bin-${i}`,
      minPct: round3(lo),
      maxPct: round3(hi),
      midPct: round3(mid),
      label: `${mid >= 0 ? '+' : ''}${mid.toFixed(2)}%`,
      count,
      empiricalPct: round2(empiricalPct),
      normalExpectedPct: round2(normalExpectedPct),
      deviationPct: round2(deviationPct),
      avgPnlUsd: round2(avgPnlUsd),
      isLeftTail,
      isRightTail,
      hasFatTailExcess,
    });
  }

  // Smooth Gaussian curve sampled across the same horizontal domain, scaled to bin probability mass (%)
  const curveSteps = 48;
  const normalCurvePoints: Array<{ xPct: number; expectedPct: number }> = [];
  for (let s = 0; s <= curveSteps; s++) {
    const xPct = domainMin + (s / curveSteps) * (domainMax - domainMin);
    const pdf = stdDev > 1e-7 ? normalPdf(xPct, mean, stdDev) : 0;
    const expectedPct = pdf * binWidthPct * 100;
    normalCurvePoints.push({
      xPct: round3(xPct),
      expectedPct: round2(expectedPct),
    });
  }

  // Classify fat-tail risk using excess kurtosis, left skew, and 95% VaR excess over normal
  const varExcessGap = normalVar95Pct - empiricalVar95Pct; // positive => actual 5% left tail is worse than Gaussian
  let fatTailLevel: FatTailRiskLevel = 'normal';
  let fatTailLabel = '接近正态分布';
  let fatTailSummary =
    '收益分布形态与高斯正态预期基本吻合，未观测到显著左尾集中失真。';

  if (
    excessKurtosis >= 1.5 ||
    (skewness <= -0.65 && varExcessGap > 0.04) ||
    leftTailOutliers >= Math.max(3, Math.ceil(expectedTwoSigmaOutliers * 1.4))
  ) {
    fatTailLevel = 'elevated';
    fatTailLabel = '显著肥尾风险';
    fatTailSummary = `超额峰度 ${excessKurtosis.toFixed(2)}、偏度 ${skewness.toFixed(2)}，左尾极端亏损频率高于正态分布预期，建议收紧杠杆或开启止损熔断。`;
  } else if (
    excessKurtosis >= 0.5 ||
    skewness <= -0.3 ||
    varExcessGap > 0.02 ||
    // Compare with what a normal distribution would produce. A fixed ">= 2" flagged
    // platykurtic samples (fewer tail events than expected) as fat-tailed.
    leftTailOutliers >= Math.max(2, Math.ceil(expectedTwoSigmaOutliers * 0.5))
  ) {
    fatTailLevel = 'moderate';
    fatTailLabel = '轻度厚尾偏差';
    fatTailSummary = `收益分布存在轻度负偏或厚尾特征（峰度 ${excessKurtosis.toFixed(2)}），极端插针期实际回撤可能略大于正态 VaR 估算。`;
  }

  return {
    mode,
    samples,
    sampleCount: n,
    meanPct: round3(mean),
    stdDevPct: round3(stdDev),
    skewness: round2(skewness),
    excessKurtosis: round2(excessKurtosis),
    minPct: round3(minPct),
    maxPct: round3(maxPct),
    empiricalVar95Pct: round3(empiricalVar95Pct),
    normalVar95Pct: round3(normalVar95Pct),
    leftTailOutliers,
    rightTailOutliers,
    totalTailOutliers,
    expectedTwoSigmaOutliers,
    fatTailLevel,
    fatTailLabel,
    fatTailSummary,
    bins,
    normalCurvePoints,
    binWidthPct: round3(binWidthPct),
  };
}
