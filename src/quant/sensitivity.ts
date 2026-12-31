import { runStrategyBacktest } from './engine';
import type {
  BacktestParams,
  HourlyCandle,
  HourlyFundingPoint,
  StrategyType,
  StrategyViabilityStatus,
} from './types';

export type SensitivityParamKey =
  | 'gridRangePct'
  | 'gridCount'
  | 'quoteSpreadBps'
  | 'inventorySkewGamma'
  | 'maxInventoryPct'
  | 'minFundingAprThreshold'
  | 'exitFundingAprThreshold'
  | 'leverage';

export interface SensitivityParamSpec {
  key: SensitivityParamKey;
  label: string;
  shortLabel: string;
  unit: string;
  values: number[];
  formatValue: (val: number) => string;
}

export interface SensitivityPoint {
  value: number;
  valueLabel: string;
  sharpeRatio: number;
  netReturnPct: number;
  annualizedApy: number;
  maxDrawdownPct: number;
  grossPnlUsd: number;
  netPnlUsd: number;
  frictionUsd: number;
  viabilityStatus: StrategyViabilityStatus;
  isCurrent: boolean;
}

export interface SensitivityAnalysisResult {
  spec: SensitivityParamSpec;
  currentValue: number;
  points: SensitivityPoint[];
  bestPoint: SensitivityPoint;
  optimalRangeLabel: string | null;
  viableCount: number;
  eliminatedByFrictionCount: number;
}

const PARAM_SPEC_MAP: Record<SensitivityParamKey, SensitivityParamSpec> = {
  gridRangePct: {
    key: 'gridRangePct',
    label: '网格区间 (gridRangePct)',
    shortLabel: '网格区间',
    unit: '%',
    values: [3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25],
    formatValue: (v) => `±${Number(v.toFixed(1))}%`,
  },
  gridCount: {
    key: 'gridCount',
    label: '网格档位 (gridCount)',
    shortLabel: '网格档位',
    unit: '格',
    values: [6, 10, 14, 18, 22, 26, 30, 34, 38, 40],
    formatValue: (v) => `${Math.round(v)} 格`,
  },
  quoteSpreadBps: {
    key: 'quoteSpreadBps',
    label: '报价点差 (quoteSpreadBps)',
    shortLabel: '报价点差',
    unit: 'bps',
    values: [1.5, 2.5, 3.5, 4.5, 5.5, 6.5, 7.5, 8.5, 9.5, 10.5, 12.0],
    formatValue: (v) => `${v.toFixed(1)} bps`,
  },
  inventorySkewGamma: {
    key: 'inventorySkewGamma',
    label: '偏斜系数 γ (skewGamma)',
    shortLabel: '偏斜系数 γ',
    unit: '',
    values: [0.2, 0.4, 0.6, 0.8, 1.0, 1.2, 1.4, 1.6, 1.8, 2.0],
    formatValue: (v) => v.toFixed(1),
  },
  maxInventoryPct: {
    key: 'maxInventoryPct',
    label: '库存上限 (maxInventoryPct)',
    shortLabel: '库存上限',
    unit: '%',
    values: [10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 60],
    formatValue: (v) => `${Math.round(v)}%`,
  },
  minFundingAprThreshold: {
    key: 'minFundingAprThreshold',
    label: '开仓门槛 (minFundingApr)',
    shortLabel: '开仓门槛',
    unit: '%',
    values: [2, 5, 8, 11, 14, 17, 20, 24, 28, 32, 36],
    formatValue: (v) => `${Math.round(v)}%`,
  },
  exitFundingAprThreshold: {
    key: 'exitFundingAprThreshold',
    label: '平仓阈值 (exitFundingApr)',
    shortLabel: '平仓阈值',
    unit: '%',
    values: [-10, -8, -6, -4, -2, 0, 2, 4, 6, 8, 10],
    formatValue: (v) => `${Math.round(v)}%`,
  },
  leverage: {
    key: 'leverage',
    label: '永续杠杆 (leverage)',
    shortLabel: '杠杆倍数',
    unit: 'x',
    values: [1, 2, 3, 4, 5],
    formatValue: (v) => `${Math.round(v)}x`,
  },
};

export function getSensitivityParamOptions(strategy: StrategyType): SensitivityParamSpec[] {
  const keys: SensitivityParamKey[] =
    strategy === 'neutral_grid'
      ? ['gridRangePct', 'gridCount', 'leverage']
      : strategy === 'market_making'
        ? ['quoteSpreadBps', 'inventorySkewGamma', 'maxInventoryPct', 'leverage']
        : ['minFundingAprThreshold', 'exitFundingAprThreshold', 'leverage'];

  return keys.map((k) => PARAM_SPEC_MAP[k]);
}

export function getParamNumericValue(params: BacktestParams, key: SensitivityParamKey): number {
  return params[key];
}

export function applySensitivityParamValue(
  params: BacktestParams,
  key: SensitivityParamKey,
  value: number,
): BacktestParams {
  return {
    ...params,
    [key]: value,
  };
}

export function runSensitivityAnalysis(
  params: BacktestParams,
  paramKey: SensitivityParamKey,
  candles: HourlyCandle[],
  fundingHistory: HourlyFundingPoint[],
): SensitivityAnalysisResult {
  const spec = PARAM_SPEC_MAP[paramKey];
  const currentValue = getParamNumericValue(params, paramKey);

  // Merge currentValue cleanly into sorted sweep values so active config is always plotted on the curve
  const valueSet = new Set<number>(spec.values);
  valueSet.add(currentValue);
  const sweepValues = Array.from(valueSet).sort((a, b) => a - b);

  const points: SensitivityPoint[] = sweepValues.map((val) => {
    const candidate = applySensitivityParamValue(params, paramKey, val);
    const res = runStrategyBacktest(candidate, candles, fundingHistory);
    const frictionUsd = Number((res.kpis.totalFeesUsd + res.kpis.totalSlippageUsd).toFixed(2));
    return {
      value: val,
      valueLabel: spec.formatValue(val),
      sharpeRatio: res.kpis.sharpeRatio,
      netReturnPct: res.kpis.netReturnPct,
      annualizedApy: res.kpis.annualizedApy,
      maxDrawdownPct: res.kpis.maxDrawdownPct,
      grossPnlUsd: res.kpis.grossPnlUsd,
      netPnlUsd: res.kpis.netPnlUsd,
      frictionUsd,
      viabilityStatus: res.kpis.viabilityStatus,
      isCurrent: Math.abs(val - currentValue) < 1e-6,
    };
  });

  // Identify highest Sharpe (tie-breaking on higher netReturnPct)
  let bestPoint = points[0];
  for (const pt of points) {
    if (
      pt.sharpeRatio > bestPoint.sharpeRatio ||
      (pt.sharpeRatio === bestPoint.sharpeRatio && pt.netReturnPct > bestPoint.netReturnPct)
    ) {
      bestPoint = pt;
    }
  }

  // Optimal band: contiguous viable points around bestPoint whose Sharpe >= 85% of peak Sharpe
  let optimalRangeLabel: string | null = null;
  if (bestPoint.sharpeRatio > 0 && bestPoint.viabilityStatus === 'viable') {
    const bestIdx = points.indexOf(bestPoint);
    const threshold = bestPoint.sharpeRatio * 0.85;
    let left = bestIdx;
    let right = bestIdx;
    while (left > 0 && points[left - 1].sharpeRatio >= threshold && points[left - 1].viabilityStatus === 'viable') {
      left -= 1;
    }
    while (
      right < points.length - 1 &&
      points[right + 1].sharpeRatio >= threshold &&
      points[right + 1].viabilityStatus === 'viable'
    ) {
      right += 1;
    }
    optimalRangeLabel =
      left === right
        ? points[left].valueLabel
        : `${points[left].valueLabel} ~ ${points[right].valueLabel}`;
  }

  const viableCount = points.filter((p) => p.viabilityStatus === 'viable').length;
  const eliminatedByFrictionCount = points.filter((p) => p.viabilityStatus === 'eliminated_by_friction').length;

  return {
    spec,
    currentValue,
    points,
    bestPoint,
    optimalRangeLabel,
    viableCount,
    eliminatedByFrictionCount,
  };
}

export function resolveDefaultSensitivityParam(params: BacktestParams): SensitivityParamKey {
  const options = getSensitivityParamOptions(params.strategy);
  return options[0].key;
}
