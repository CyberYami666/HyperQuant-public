import { resolveHedgeRatio, runStrategyBacktest } from './engine';
import type {
  BacktestKpis,
  BacktestParams,
  HourlyCandle,
  HourlyFundingPoint,
  StrategyType,
} from './types';

export type OptimizableParamKey =
  | 'gridRangePct'
  | 'gridCount'
  | 'leverage'
  | 'minFundingAprThreshold'
  | 'exitFundingAprThreshold'
  | 'hedgeRatio'
  | 'quoteSpreadBps'
  | 'inventorySkewGamma'
  | 'maxInventoryPct';

export type OptimizationObjectiveId =
  | 'max_sharpe'
  | 'max_apy'
  | 'min_drawdown'
  | 'max_calmar'
  | 'balanced_score';

export interface OptimizationObjectiveOption {
  id: OptimizationObjectiveId;
  label: string;
  shortLabel: string;
  description: string;
}

export interface OptimizableParamSpec {
  key: OptimizableParamKey;
  label: string;
  shortLabel: string;
  unit: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
}

export interface OptimizationCandidate {
  rank: number;
  patch: Partial<BacktestParams>;
  paramSummary: string;
  objectiveScore: number;
  objectiveDisplay: string;
  kpis: BacktestKpis;
  isBaseline: boolean;
}

export interface AutoOptimizationReport {
  strategy: StrategyType;
  coin: string;
  objective: OptimizationObjectiveId;
  objectiveLabel: string;
  selectedKeys: OptimizableParamKey[];
  selectedSpecs: OptimizableParamSpec[];
  totalEvaluated: number;
  durationMs: number;
  baseline: OptimizationCandidate;
  best: OptimizationCandidate;
  topCandidates: OptimizationCandidate[];
  allScoresSorted: number[];
  improvement: {
    objectiveDelta: number;
    sharpeDelta: number;
    apyDelta: number;
    maxDrawdownDelta: number;
    improved: boolean;
  };
}

export const OPTIMIZATION_OBJECTIVES: OptimizationObjectiveOption[] = [
  {
    id: 'max_sharpe',
    label: '最大化夏普比率 (Sharpe)',
    shortLabel: '夏普比率',
    description: '优先寻找单位波动风险下收益最稳健的参数组合',
  },
  {
    id: 'max_apy',
    label: '最大化年化收益 (APY)',
    shortLabel: '年化 APY',
    description: '最大化回测周期折算后的费后净年化回报',
  },
  {
    id: 'min_drawdown',
    label: '最小化最大回撤 (Max DD)',
    shortLabel: '最大回撤',
    description: '在保持有效成交的前提下将资金回撤压至最低',
  },
  {
    id: 'max_calmar',
    label: '最大化收益回撤比 (Calmar)',
    shortLabel: 'Calmar 比',
    description: '平衡年化收益与回撤深度（APY / MaxDD）',
  },
  {
    id: 'balanced_score',
    label: '综合稳健评分 (风险调整)',
    shortLabel: '综合稳健分',
    description: '加权综合夏普、年化收益与回撤惩罚项',
  },
];

const PARAM_SPECS: Record<OptimizableParamKey, OptimizableParamSpec> = {
  gridRangePct: {
    key: 'gridRangePct',
    label: '网格震荡区间 (gridRangePct)',
    shortLabel: '区间',
    unit: '%',
    min: 3,
    max: 18,
    step: 1,
    format: (v) => `±${v.toFixed(0)}%`,
  },
  gridCount: {
    key: 'gridCount',
    label: '网格档位数量 (gridCount)',
    shortLabel: '档位',
    unit: '格',
    min: 6,
    max: 36,
    step: 2,
    format: (v) => `${Math.round(v)} 格`,
  },
  leverage: {
    key: 'leverage',
    label: '永续杠杆倍数 (leverage)',
    shortLabel: '杠杆',
    unit: 'x',
    min: 1,
    max: 5,
    step: 1,
    format: (v) => `${Math.round(v)}x`,
  },
  minFundingAprThreshold: {
    key: 'minFundingAprThreshold',
    label: '开仓费率门槛 (minFundingApr)',
    shortLabel: '开仓门槛',
    unit: '%',
    min: 2,
    max: 32,
    step: 2,
    format: (v) => `${Math.round(v)}%`,
  },
  exitFundingAprThreshold: {
    key: 'exitFundingAprThreshold',
    label: '平仓费率阈值 (exitFundingApr)',
    shortLabel: '平仓阈值',
    unit: '%',
    min: -8,
    max: 8,
    step: 2,
    format: (v) => `${Math.round(v)}%`,
  },
  hedgeRatio: {
    key: 'hedgeRatio',
    label: '动态对冲比率 (hedgeRatio)',
    shortLabel: '对冲比率',
    unit: '%',
    min: 0.6,
    max: 1.4,
    step: 0.1,
    format: (v) => `${Math.round(v * 100)}%`,
  },
  quoteSpreadBps: {
    key: 'quoteSpreadBps',
    label: '基础报价点差 (quoteSpreadBps)',
    shortLabel: '点差',
    unit: 'bps',
    min: 2.0,
    max: 10.0,
    step: 0.5,
    format: (v) => `${v.toFixed(1)} bps`,
  },
  inventorySkewGamma: {
    key: 'inventorySkewGamma',
    label: '库存偏斜系数 γ (inventorySkewGamma)',
    shortLabel: 'γ',
    unit: '',
    min: 0.3,
    max: 1.8,
    step: 0.1,
    format: (v) => `γ=${v.toFixed(1)}`,
  },
  maxInventoryPct: {
    key: 'maxInventoryPct',
    label: '最大库存上限 (maxInventoryPct)',
    shortLabel: '库存上限',
    unit: '%',
    min: 15,
    max: 65,
    step: 5,
    format: (v) => `${Math.round(v)}%`,
  },
};

export function getOptimizableParamsForStrategy(strategy: StrategyType): OptimizableParamSpec[] {
  if (strategy === 'neutral_grid') {
    return [PARAM_SPECS.gridRangePct, PARAM_SPECS.gridCount, PARAM_SPECS.leverage];
  }
  if (strategy === 'market_making') {
    return [
      PARAM_SPECS.quoteSpreadBps,
      PARAM_SPECS.inventorySkewGamma,
      PARAM_SPECS.maxInventoryPct,
      PARAM_SPECS.leverage,
    ];
  }
  return [
    PARAM_SPECS.minFundingAprThreshold,
    PARAM_SPECS.exitFundingAprThreshold,
    PARAM_SPECS.hedgeRatio,
    PARAM_SPECS.leverage,
  ];
}

export function getDefaultSelectedParamKeys(strategy: StrategyType): OptimizableParamKey[] {
  if (strategy === 'neutral_grid') return ['gridRangePct', 'gridCount'];
  if (strategy === 'market_making') return ['quoteSpreadBps', 'inventorySkewGamma'];
  return ['minFundingAprThreshold', 'hedgeRatio'];
}

function getParamValue(params: BacktestParams, key: OptimizableParamKey): number {
  if (key === 'hedgeRatio') return resolveHedgeRatio(params);
  return Number(params[key]);
}

function buildAxisValues(spec: OptimizableParamSpec, pointCount: number): number[] {
  const count = Math.max(2, pointCount);
  const raw: number[] = [];
  for (let i = 0; i < count; i++) {
    const frac = count === 1 ? 0 : i / (count - 1);
    const val = spec.min + frac * (spec.max - spec.min);
    const snapped = Math.round(val / spec.step) * spec.step;
    const clamped = Math.max(spec.min, Math.min(spec.max, snapped));
    const rounded = Number(clamped.toFixed(2));
    if (!raw.includes(rounded)) {
      raw.push(rounded);
    }
  }
  return raw;
}

export function evaluateObjectiveScore(
  kpis: BacktestKpis,
  objective: OptimizationObjectiveId,
): { score: number; display: string } {
  switch (objective) {
    case 'max_sharpe':
      return {
        score: kpis.sharpeRatio,
        display: `Sharpe ${kpis.sharpeRatio.toFixed(2)}`,
      };
    case 'max_apy':
      return {
        score: kpis.annualizedApy,
        display: `${kpis.annualizedApy >= 0 ? '+' : ''}${kpis.annualizedApy.toFixed(1)}%`,
      };
    case 'min_drawdown': {
      // Penalize zero-trade idle configs so optimizer picks lowest-drawdown ACTIVE trading combo
      const idlePenalty = kpis.tradeCount === 0 ? -50 : 0;
      const lossPenalty = kpis.netReturnPct < 0 ? kpis.netReturnPct * 0.5 : 0;
      const score = -kpis.maxDrawdownPct + idlePenalty + lossPenalty;
      return {
        score: Number(score.toFixed(4)),
        display: `-${kpis.maxDrawdownPct.toFixed(2)}%`,
      };
    }
    case 'max_calmar': {
      const denom = Math.max(kpis.maxDrawdownPct, 0.25);
      const calmar = kpis.annualizedApy / denom;
      return {
        score: Number(calmar.toFixed(3)),
        display: `Calmar ${calmar.toFixed(1)}`,
      };
    }
    case 'balanced_score': {
      const composite =
        kpis.sharpeRatio * 1.4 +
        Math.max(-30, Math.min(200, kpis.annualizedApy)) / 35 -
        kpis.maxDrawdownPct * 0.45 +
        (kpis.tradeCount === 0 ? -10 : 0);
      return {
        score: Number(composite.toFixed(3)),
        display: `${composite.toFixed(2)} 分`,
      };
    }
  }
}

function formatPatchSummary(patch: Partial<BacktestParams>, specs: OptimizableParamSpec[]): string {
  return specs
    .map((spec) => {
      const val = patch[spec.key];
      if (typeof val !== 'number') return '';
      return `${spec.shortLabel} ${spec.format(val)}`;
    })
    .filter(Boolean)
    .join(' · ');
}

function patchKey(patch: Partial<BacktestParams>, keys: OptimizableParamKey[]): string {
  return keys.map((k) => `${k}=${patch[k]}`).join('|');
}

export function runAutoParameterOptimization(
  baseParams: BacktestParams,
  candles: HourlyCandle[],
  fundingHistory: HourlyFundingPoint[],
  selectedKeysInput: OptimizableParamKey[],
  objective: OptimizationObjectiveId,
): AutoOptimizationReport {
  const t0 = Date.now();
  const allowedSpecs = getOptimizableParamsForStrategy(baseParams.strategy);
  const allowedSet = new Set(allowedSpecs.map((s) => s.key));

  let selectedKeys = selectedKeysInput.filter((k) => allowedSet.has(k));
  if (selectedKeys.length === 0) {
    selectedKeys = getDefaultSelectedParamKeys(baseParams.strategy);
  }
  const selectedSpecs = selectedKeys.map((k) => PARAM_SPECS[k]);

  // Adaptive per-axis grid density to keep total backtests fast (<= 81 runs, ~50-90ms)
  const pointsPerAxis =
    selectedSpecs.length === 1 ? 8 : selectedSpecs.length === 2 ? 6 : selectedSpecs.length === 3 ? 4 : 3;

  const axisGrids = selectedSpecs.map((spec) => {
    const vals = buildAxisValues(spec, pointsPerAxis);
    // Ensure current baseline value is included in candidate grid for fair comparison
    const currVal = Number(getParamValue(baseParams, spec.key).toFixed(2));
    if (currVal >= spec.min && currVal <= spec.max && !vals.includes(currVal)) {
      vals.push(currVal);
      vals.sort((a, b) => a - b);
    }
    return vals;
  });

  // Generate Cartesian product of parameter combinations
  const patches: Partial<BacktestParams>[] = [];
  const buildProduct = (depth: number, current: Partial<BacktestParams>) => {
    if (depth === selectedSpecs.length) {
      patches.push({ ...current });
      return;
    }
    const spec = selectedSpecs[depth];
    for (const val of axisGrids[depth]) {
      current[spec.key] = val as never;
      buildProduct(depth + 1, current);
    }
  };
  buildProduct(0, {});

  // Filter invalid funding_arb combos where exit threshold >= entry threshold
  const filteredPatches = patches.filter((p) => {
    const minEntry =
      typeof p.minFundingAprThreshold === 'number'
        ? p.minFundingAprThreshold
        : baseParams.minFundingAprThreshold;
    const exitExit =
      typeof p.exitFundingAprThreshold === 'number'
        ? p.exitFundingAprThreshold
        : baseParams.exitFundingAprThreshold;
    if (baseParams.strategy === 'funding_arb' && exitExit >= minEntry) {
      return false;
    }
    return true;
  });

  const baselinePatch: Partial<BacktestParams> = {};
  selectedSpecs.forEach((spec) => {
    baselinePatch[spec.key] = Number(getParamValue(baseParams, spec.key).toFixed(2)) as never;
  });
  const baseSignature = patchKey(baselinePatch, selectedKeys);

  const seen = new Set<string>();
  const evaluated: OptimizationCandidate[] = [];

  const evalOne = (patch: Partial<BacktestParams>, isBaseline: boolean) => {
    const sig = patchKey(patch, selectedKeys);
    if (seen.has(sig)) return;
    seen.add(sig);

    const candidateParams: BacktestParams = { ...baseParams, ...patch };
    const res = runStrategyBacktest(candidateParams, candles, fundingHistory);
    const { score, display } = evaluateObjectiveScore(res.kpis, objective);

    evaluated.push({
      rank: 0,
      patch,
      paramSummary: formatPatchSummary(patch, selectedSpecs),
      objectiveScore: score,
      objectiveDisplay: display,
      kpis: res.kpis,
      isBaseline,
    });
  };

  // Always evaluate baseline first
  evalOne(baselinePatch, true);
  for (const p of filteredPatches) {
    evalOne(p, patchKey(p, selectedKeys) === baseSignature);
  }

  evaluated.sort((a, b) => {
    if (Math.abs(b.objectiveScore - a.objectiveScore) > 1e-6) {
      return b.objectiveScore - a.objectiveScore;
    }
    if (Math.abs(b.kpis.sharpeRatio - a.kpis.sharpeRatio) > 1e-6) {
      return b.kpis.sharpeRatio - a.kpis.sharpeRatio;
    }
    return b.kpis.annualizedApy - a.kpis.annualizedApy;
  });

  evaluated.forEach((cand, idx) => {
    cand.rank = idx + 1;
  });

  const baseline = evaluated.find((c) => c.isBaseline) ?? evaluated[0];
  const best = evaluated[0];
  const objectiveMeta =
    OPTIMIZATION_OBJECTIVES.find((o) => o.id === objective) ?? OPTIMIZATION_OBJECTIVES[0];

  return {
    strategy: baseParams.strategy,
    coin: baseParams.coin,
    objective,
    objectiveLabel: objectiveMeta.label,
    selectedKeys,
    selectedSpecs,
    totalEvaluated: evaluated.length,
    durationMs: Math.max(1, Date.now() - t0),
    baseline,
    best,
    topCandidates: evaluated.slice(0, 6),
    allScoresSorted: evaluated.map((c) => c.objectiveScore),
    improvement: {
      objectiveDelta: Number((best.objectiveScore - baseline.objectiveScore).toFixed(3)),
      sharpeDelta: Number((best.kpis.sharpeRatio - baseline.kpis.sharpeRatio).toFixed(2)),
      apyDelta: Number((best.kpis.annualizedApy - baseline.kpis.annualizedApy).toFixed(2)),
      maxDrawdownDelta: Number((best.kpis.maxDrawdownPct - baseline.kpis.maxDrawdownPct).toFixed(2)),
      improved: best.objectiveScore > baseline.objectiveScore + 1e-4,
    },
  };
}
