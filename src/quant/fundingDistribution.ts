import { calcFundingApr } from './engine';
import type { BacktestPoint } from './types';

export type FundingRegime = 'capture' | 'positive_low' | 'negative';

export interface FundingSeriesItem {
  index: number;
  timestamp: number;
  fundingRate: number; // 1h decimal
  fundingBps1h: number; // 1h bps (fundingRate * 10000)
  fundingApr: number; // annualized %
  regime: FundingRegime;
  stressTag?: BacktestPoint['stressTag'];
}

export interface FundingCaptureWindow {
  startIndex: number;
  endIndex: number;
  startTimestamp: number;
  endTimestamp: number;
  hours: number;
  avgApr: number;
  peakApr: number;
  cumulativeBps: number;
}

export interface FundingDistributionBin {
  id: string;
  label: string;
  minApr: number;
  maxApr: number;
  count: number;
  sharePct: number;
  tone: FundingRegime;
}

export interface FundingHistoryAnalysis {
  series: FundingSeriesItem[];
  totalHours: number;
  entryThresholdApr: number;
  exitThresholdApr: number;
  meanApr: number;
  medianApr: number;
  stdDevApr: number;
  minApr: number;
  maxApr: number;
  p90Apr: number;
  positiveHours: number;
  positiveSharePct: number;
  negativeHours: number;
  captureHours: number;
  captureSharePct: number;
  captureWindows: FundingCaptureWindow[];
  bestWindow: FundingCaptureWindow | null;
  distributionBins: FundingDistributionBin[];
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function percentileSorted(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  const weight = idx - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

function classifyRegime(fundingApr: number, entryThresholdApr: number): FundingRegime {
  if (fundingApr <= 0) return 'negative';
  if (fundingApr >= entryThresholdApr) return 'capture';
  return 'positive_low';
}

function buildDistributionBins(
  aprs: number[],
  entryThresholdApr: number,
): FundingDistributionBin[] {
  if (aprs.length === 0) return [];

  const minApr = Math.min(...aprs);
  const maxApr = Math.max(...aprs);

  // Build 6 clean adaptive buckets that separate negative, sub-threshold, and capturable positive regimes
  const edges: number[] = [];
  const hasNegative = minApr < 0;
  const effectiveThreshold = Math.max(2, entryThresholdApr);

  if (hasNegative) {
    const negFloor = Math.min(-5, Math.floor(minApr / 5) * 5);
    edges.push(negFloor, 0);
  } else {
    edges.push(0);
  }

  // Add intermediate positive edges relative to entryThresholdApr and maxApr
  const upperCeiling = Math.max(effectiveThreshold * 2, Math.ceil(maxApr / 5) * 5, 20);
  const halfThreshold = Math.max(1, Math.round(effectiveThreshold / 2));

  const candidatePositiveEdges = [
    halfThreshold,
    effectiveThreshold,
    Math.round(effectiveThreshold + (upperCeiling - effectiveThreshold) * 0.33),
    Math.round(effectiveThreshold + (upperCeiling - effectiveThreshold) * 0.66),
    upperCeiling,
  ];

  for (const edge of candidatePositiveEdges) {
    if (edge > edges[edges.length - 1]) {
      edges.push(edge);
    }
  }

  // Ensure the last edge covers maxApr even in extreme spikes
  if (edges[edges.length - 1] < maxApr) {
    edges[edges.length - 1] = Math.ceil(maxApr);
  }

  // Keep at most 6 bins for crisp horizontal density
  while (edges.length > 7) {
    // Drop the closest interior edge above threshold first
    edges.splice(edges.length - 2, 1);
  }

  const bins: FundingDistributionBin[] = [];
  const total = aprs.length;

  for (let i = 0; i < edges.length - 1; i++) {
    const low = edges[i];
    const high = edges[i + 1];
    const isFirst = i === 0;
    const isLast = i === edges.length - 2;

    const count = aprs.filter((v) => {
      if (isFirst && isLast) return true;
      if (isFirst) return v < high;
      if (isLast) return v >= low;
      return v >= low && v < high;
    }).length;

    const midpoint = (low + high) / 2;
    const tone: FundingRegime =
      high <= 0
        ? 'negative'
        : low >= entryThresholdApr || midpoint >= entryThresholdApr
          ? 'capture'
          : 'positive_low';

    const label =
      high <= 0
        ? '≤ 0%'
        : isLast
          ? `≥ ${low}%`
          : `${low}–${high}%`;

    bins.push({
      id: `bin-${i}`,
      label,
      minApr: low,
      maxApr: high,
      count,
      sharePct: round2((count / total) * 100),
      tone,
    });
  }

  return bins;
}

export function analyzeFundingHistory(
  points: BacktestPoint[],
  entryThresholdApr: number,
  exitThresholdApr = 0,
): FundingHistoryAnalysis {
  if (points.length === 0) {
    return {
      series: [],
      totalHours: 0,
      entryThresholdApr,
      exitThresholdApr,
      meanApr: 0,
      medianApr: 0,
      stdDevApr: 0,
      minApr: 0,
      maxApr: 0,
      p90Apr: 0,
      positiveHours: 0,
      positiveSharePct: 0,
      negativeHours: 0,
      captureHours: 0,
      captureSharePct: 0,
      captureWindows: [],
      bestWindow: null,
      distributionBins: [],
    };
  }

  const series: FundingSeriesItem[] = points.map((p, index) => {
    const fundingApr = calcFundingApr(p.fundingRate);
    return {
      index,
      timestamp: p.timestamp,
      fundingRate: p.fundingRate,
      fundingBps1h: round2(p.fundingRate * 10000),
      fundingApr: round2(fundingApr),
      regime: classifyRegime(fundingApr, entryThresholdApr),
      stressTag: p.stressTag,
    };
  });

  const aprs = series.map((s) => s.fundingApr);
  const sorted = [...aprs].sort((a, b) => a - b);
  const totalHours = series.length;

  const meanAprRaw = aprs.reduce((acc, v) => acc + v, 0) / totalHours;
  const variance =
    aprs.reduce((acc, v) => acc + (v - meanAprRaw) ** 2, 0) / totalHours;
  const stdDevApr = Math.sqrt(variance);

  const positiveHours = series.filter((s) => s.fundingApr > 0).length;
  const negativeHours = series.filter((s) => s.fundingApr <= 0).length;
  const captureHours = series.filter((s) => s.regime === 'capture').length;

  // Detect contiguous funding capture opportunity windows
  const captureWindows: FundingCaptureWindow[] = [];
  let start = -1;
  for (let i = 0; i <= series.length; i++) {
    const inCapture = i < series.length && series[i].regime === 'capture';
    if (inCapture && start === -1) {
      start = i;
    } else if (!inCapture && start !== -1) {
      const end = i - 1;
      const slice = series.slice(start, i);
      const hours = slice.length;
      const avgApr = slice.reduce((acc, s) => acc + s.fundingApr, 0) / hours;
      const peakApr = Math.max(...slice.map((s) => s.fundingApr));
      const cumulativeBps = slice.reduce((acc, s) => acc + s.fundingBps1h, 0);
      captureWindows.push({
        startIndex: start,
        endIndex: end,
        startTimestamp: slice[0].timestamp,
        endTimestamp: slice[slice.length - 1].timestamp,
        hours,
        avgApr: round2(avgApr),
        peakApr: round2(peakApr),
        cumulativeBps: round2(cumulativeBps),
      });
      start = -1;
    }
  }

  // Pick strongest opportunity window by cumulative carry yield (hours * avgApr)
  const bestWindow =
    captureWindows.length > 0
      ? [...captureWindows].sort(
          (a, b) => b.cumulativeBps - a.cumulativeBps || b.hours - a.hours,
        )[0]
      : null;

  return {
    series,
    totalHours,
    entryThresholdApr,
    exitThresholdApr,
    meanApr: round2(meanAprRaw),
    medianApr: round2(percentileSorted(sorted, 0.5)),
    stdDevApr: round2(stdDevApr),
    minApr: round2(sorted[0]),
    maxApr: round2(sorted[sorted.length - 1]),
    p90Apr: round2(percentileSorted(sorted, 0.9)),
    positiveHours,
    positiveSharePct: round2((positiveHours / totalHours) * 100),
    negativeHours,
    captureHours,
    captureSharePct: round2((captureHours / totalHours) * 100),
    captureWindows,
    bestWindow,
    distributionBins: buildDistributionBins(aprs, entryThresholdApr),
  };
}
