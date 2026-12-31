import type { BacktestParams, BacktestResult } from './types';

export interface DualAxisAlignedPoint {
  index: number;
  timestamp: number;
  equityAUsd: number;
  equityBUsd: number;
  returnAPct: number;
  returnBPct: number;
  drawdownAPct: number;
  drawdownBPct: number;
  diffUsd: number; // B - A
  diffReturnPct: number; // returnB - returnA
}

export interface AxisDomain {
  min: number;
  max: number;
  ticks: number[];
}

export interface DualBacktestComparison {
  points: DualAxisAlignedPoint[];
  leftAxisEquity: AxisDomain;
  rightAxisEquity: AxisDomain;
  sharedAxisEquity: AxisDomain;
  leftAxisReturn: AxisDomain;
  rightAxisReturn: AxisDomain;
  finalDiffUsd: number;
  finalDiffReturnPct: number;
  sharpeDiff: number;
  apyDiff: number;
  maxDrawdownDiff: number;
  slippageDiffUsd: number;
  hoursBOutperformsA: number;
  outperformSharePct: number;
  maxPositiveSpreadUsd: number;
  maxNegativeSpreadUsd: number;
}

function buildTicks(min: number, max: number, count = 4): AxisDomain {
  const safeSpan = Math.max(max - min, 1e-4);
  const padMin = min - safeSpan * 0.08;
  const padMax = max + safeSpan * 0.08;
  const span = Math.max(padMax - padMin, 1e-4);
  const ticks: number[] = [];
  for (let i = 0; i < count; i++) {
    const frac = i / (count - 1);
    ticks.push(padMax - frac * span);
  }
  return { min: padMin, max: padMax, ticks };
}

export function createDefaultComparisonParamsB(paramsA: BacktestParams): BacktestParams {
  const nextLev = paramsA.leverage >= 4 ? Math.max(1, paramsA.leverage - 2) : Math.min(5, paramsA.leverage + 2);
  const nextSlip = paramsA.slippageBps <= 4 ? 8 : 2;
  return {
    ...paramsA,
    leverage: nextLev,
    slippageBps: nextSlip,
    enableDepthImpactModel: !paramsA.enableDepthImpactModel,
    depthImpactRefVolumeUsd: paramsA.depthImpactRefVolumeUsd ?? 50_000,
    depthImpactSpreadExpansionBps: paramsA.depthImpactSpreadExpansionBps ?? 15,
    depthImpactExponent: paramsA.depthImpactExponent ?? 1.0,
  };
}

export function buildDualBacktestComparison(
  resultA: BacktestResult,
  resultB: BacktestResult,
): DualBacktestComparison {
  const len = Math.min(resultA.points.length, resultB.points.length);
  const initA = Math.max(1, resultA.kpis.initialCapitalUsd || 1);
  const initB = Math.max(1, resultB.kpis.initialCapitalUsd || 1);

  const points: DualAxisAlignedPoint[] = [];
  let hoursBOutperformsA = 0;
  let maxPositiveSpreadUsd = 0;
  let maxNegativeSpreadUsd = 0;

  for (let i = 0; i < len; i++) {
    const ptA = resultA.points[i];
    const ptB = resultB.points[i];
    const retA = ((ptA.equityUsd - initA) / initA) * 100;
    const retB = ((ptB.equityUsd - initB) / initB) * 100;
    const diffUsd = ptB.equityUsd - ptA.equityUsd;
    const diffReturnPct = retB - retA;

    if (retB > retA) hoursBOutperformsA += 1;
    if (diffUsd > maxPositiveSpreadUsd) maxPositiveSpreadUsd = diffUsd;
    if (diffUsd < maxNegativeSpreadUsd) maxNegativeSpreadUsd = diffUsd;

    points.push({
      index: i,
      timestamp: ptA.timestamp,
      equityAUsd: ptA.equityUsd,
      equityBUsd: ptB.equityUsd,
      returnAPct: Number(retA.toFixed(3)),
      returnBPct: Number(retB.toFixed(3)),
      drawdownAPct: ptA.drawdownPct,
      drawdownBPct: ptB.drawdownPct,
      diffUsd: Number(diffUsd.toFixed(2)),
      diffReturnPct: Number(diffReturnPct.toFixed(3)),
    });
  }

  const eqA = points.map((p) => p.equityAUsd);
  const eqB = points.map((p) => p.equityBUsd);
  const retA = points.map((p) => p.returnAPct);
  const retB = points.map((p) => p.returnBPct);

  const minA = eqA.length ? Math.min(...eqA, initA * 0.998) : initA * 0.99;
  const maxA = eqA.length ? Math.max(...eqA, initA * 1.002) : initA * 1.01;
  const minB = eqB.length ? Math.min(...eqB, initB * 0.998) : initB * 0.99;
  const maxB = eqB.length ? Math.max(...eqB, initB * 1.002) : initB * 1.01;

  const minRetA = retA.length ? Math.min(...retA, -0.1) : -1;
  const maxRetA = retA.length ? Math.max(...retA, 0.1) : 1;
  const minRetB = retB.length ? Math.min(...retB, -0.1) : -1;
  const maxRetB = retB.length ? Math.max(...retB, 0.1) : 1;

  const last = points[points.length - 1];

  return {
    points,
    leftAxisEquity: buildTicks(minA, maxA),
    rightAxisEquity: buildTicks(minB, maxB),
    sharedAxisEquity: buildTicks(Math.min(minA, minB), Math.max(maxA, maxB)),
    leftAxisReturn: buildTicks(minRetA, maxRetA),
    rightAxisReturn: buildTicks(minRetB, maxRetB),
    finalDiffUsd: last ? last.diffUsd : 0,
    finalDiffReturnPct: last ? Number((resultB.kpis.netReturnPct - resultA.kpis.netReturnPct).toFixed(2)) : 0,
    sharpeDiff: Number((resultB.kpis.sharpeRatio - resultA.kpis.sharpeRatio).toFixed(2)),
    apyDiff: Number((resultB.kpis.annualizedApy - resultA.kpis.annualizedApy).toFixed(2)),
    maxDrawdownDiff: Number((resultB.kpis.maxDrawdownPct - resultA.kpis.maxDrawdownPct).toFixed(2)),
    slippageDiffUsd: Number((resultB.kpis.totalSlippageUsd - resultA.kpis.totalSlippageUsd).toFixed(2)),
    hoursBOutperformsA,
    outperformSharePct: len > 0 ? Number(((hoursBOutperformsA / len) * 100).toFixed(1)) : 0,
    maxPositiveSpreadUsd: Number(maxPositiveSpreadUsd.toFixed(2)),
    maxNegativeSpreadUsd: Number(maxNegativeSpreadUsd.toFixed(2)),
  };
}
