import type { BacktestKpis, BacktestParams, HourlyCandle } from './types';

export type RobustnessTone = 'excellent' | 'good' | 'warning' | 'danger';

export interface HistoricalVolatilityStats {
  hourlyVolPct: number;
  annualizedVolPct: number;
  maxHourlySwingPct: number;
  sampleHours: number;
}

export interface RiskFactorBreakdown {
  key: 'leverage' | 'inventory' | 'volatility';
  label: string;
  weightPct: number;
  score: number; // 0-100
  inputDisplay: string;
  detail: string;
  tone: RobustnessTone;
}

export interface RiskScoreRecommendation {
  id: string;
  title: string;
  paramKey: keyof BacktestParams;
  currentDisplay: string;
  suggestedDisplay: string;
  scoreGain: number;
  projectedScore: number;
  rationale: string;
  patch: Partial<BacktestParams>;
}

export interface StrategyRiskScoreReport {
  robustnessScore: number; // 0-100 integer
  gradeLabel: string;
  gradeTone: RobustnessTone;
  summary: string;
  volatility: HistoricalVolatilityStats;
  liquidationBufferPct: number;
  effectiveExposurePct: number;
  factors: RiskFactorBreakdown[];
  recommendations: RiskScoreRecommendation[];
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function scoreToTone(score: number): RobustnessTone {
  if (score >= 80) return 'excellent';
  if (score >= 65) return 'good';
  if (score >= 45) return 'warning';
  return 'danger';
}

function scoreToGradeLabel(score: number): string {
  if (score >= 80) return '稳健优等';
  if (score >= 65) return '风险可控';
  if (score >= 45) return '风险偏高';
  return '高危暴露';
}

export function computeHistoricalVolatility(candles: HourlyCandle[]): HistoricalVolatilityStats {
  if (candles.length < 2) {
    return {
      hourlyVolPct: 0.85,
      annualizedVolPct: 79.6,
      maxHourlySwingPct: 2.1,
      sampleHours: candles.length,
    };
  }

  const logReturns: number[] = [];
  let maxHourlySwing = 0;

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (c.open > 0 && c.high >= c.low) {
      const swing = (c.high - c.low) / c.open;
      if (swing > maxHourlySwing) maxHourlySwing = swing;
    }
    if (i > 0 && candles[i - 1].close > 0 && c.close > 0) {
      logReturns.push(Math.log(c.close / candles[i - 1].close));
    }
  }

  if (logReturns.length < 2) {
    return {
      hourlyVolPct: 0.85,
      annualizedVolPct: 79.6,
      maxHourlySwingPct: Number((maxHourlySwing * 100).toFixed(2)),
      sampleHours: candles.length,
    };
  }

  const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
  const variance =
    logReturns.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (logReturns.length - 1);
  const hourlyStd = Math.sqrt(Math.max(0, variance));
  const annualized = hourlyStd * Math.sqrt(8760);

  return {
    hourlyVolPct: Number((hourlyStd * 100).toFixed(2)),
    annualizedVolPct: Number((annualized * 100).toFixed(1)),
    maxHourlySwingPct: Number((maxHourlySwing * 100).toFixed(2)),
    sampleHours: candles.length,
  };
}

function computeCoreScore(
  params: BacktestParams,
  vol: HistoricalVolatilityStats,
  kpis?: BacktestKpis,
): {
  robustnessScore: number;
  liquidationBufferPct: number;
  effectiveExposurePct: number;
  factors: RiskFactorBreakdown[];
} {
  const safeLev = clamp(params.leverage, 1, 20);
  const safeInvPct = clamp(params.maxInventoryPct, 5, 100);
  const liquidationBufferPct = Number(Math.max(4, (1 / safeLev) * 100 - 5).toFixed(1));
  const effectiveExposurePct = Number((safeInvPct * (0.55 + 0.45 * safeLev)).toFixed(1));

  // 1. Leverage Safety Score (weight 40%)
  // 1x -> 97, 2x -> 84, 3x -> 68, 4x -> 51, 5x -> 34
  const levBase = 100 - Math.pow(Math.max(0, safeLev - 1), 1.28) * 14.5 - (safeLev - 1) * 1.5;
  const levVolInteraction = Math.max(0, (vol.annualizedVolPct - 65) / 100) * (safeLev - 1) * 5.5;
  const leverageScore = Math.round(clamp(levBase - levVolInteraction, 8, 99));

  // 2. Inventory Exposure Control Score (weight 30%)
  // Lower maxInventoryPct + moderate leverage = higher robustness; skew gamma & grid band provide minor cushion
  const invBase = 100 - Math.max(0, safeInvPct - 15) * 1.25 - Math.max(0, safeLev - 1) * (safeInvPct / 100) * 18;
  const structuralCushion =
    params.strategy === 'market_making'
      ? (params.inventorySkewGamma >= 0.4 && params.inventorySkewGamma <= 1.2 ? 4 : -3)
      : params.strategy === 'neutral_grid'
        ? (params.gridRangePct >= 8 ? 4 : -4)
        : 5; // funding_arb is delta-hedged by spot leg
  const inventoryScore = Math.round(clamp(invBase + structuralCushion, 10, 99));

  // 3. Historical Volatility Fit Score (weight 30%)
  // Evaluates whether asset's realized volatility & intrabar tail swings fit the current risk budget
  const volDrag = Math.max(0, vol.annualizedVolPct - 35) * 0.48;
  const swingDrag = Math.max(0, vol.maxHourlySwingPct - 1.5) * 3.8;
  const riskBudgetPenalty =
    ((safeLev - 1) * 0.65 + (safeInvPct / 100) * 0.85) * (vol.annualizedVolPct / 42);
  const stressPenalty = params.enableExtremeStressTest ? 4 : 0;
  const volatilityScore = Math.round(
    clamp(100 - volDrag - swingDrag - riskBudgetPenalty - stressPenalty, 10, 98),
  );

  // Realized backtest drawdown & execution discipline adjustment (-10 to +4 pts)
  const ddPenalty = kpis ? Math.min(10, Math.max(0, (kpis.maxDrawdownPct - 0.8) * 3.2)) : 0;
  const postOnlyBonus = params.usePostOnly ? 2 : -4;
  const rawComposite =
    leverageScore * 0.4 +
    inventoryScore * 0.3 +
    volatilityScore * 0.3 -
    ddPenalty +
    postOnlyBonus;
  const robustnessScore = Math.round(clamp(rawComposite, 0, 100));

  const factors: RiskFactorBreakdown[] = [
    {
      key: 'leverage',
      label: '杠杆安全度',
      weightPct: 40,
      score: leverageScore,
      inputDisplay: `${safeLev}x 杠杆`,
      detail: `预估强平缓冲 ${liquidationBufferPct}%`,
      tone: scoreToTone(leverageScore),
    },
    {
      key: 'inventory',
      label: '库存暴露控制',
      weightPct: 30,
      score: inventoryScore,
      inputDisplay: `上限 ${safeInvPct}%`,
      detail: `杠杆等效净暴露 ${effectiveExposurePct}%`,
      tone: scoreToTone(inventoryScore),
    },
    {
      key: 'volatility',
      label: '历史波动率适配',
      weightPct: 30,
      score: volatilityScore,
      inputDisplay: `年化 ${vol.annualizedVolPct.toFixed(1)}%`,
      detail: `最大单小时振幅 ${vol.maxHourlySwingPct.toFixed(2)}%`,
      tone: scoreToTone(volatilityScore),
    },
  ];

  return {
    robustnessScore,
    liquidationBufferPct,
    effectiveExposurePct,
    factors,
  };
}

export function evaluateStrategyRobustness(
  params: BacktestParams,
  candles: HourlyCandle[],
  kpis?: BacktestKpis,
): StrategyRiskScoreReport {
  const volatility = computeHistoricalVolatility(candles);
  const core = computeCoreScore(params, volatility, kpis);
  const gradeTone = scoreToTone(core.robustnessScore);
  const gradeLabel = scoreToGradeLabel(core.robustnessScore);

  // Build counterfactual candidate adjustments and compute exact score gain
  const candidates: Array<{
    id: string;
    title: string;
    paramKey: keyof BacktestParams;
    currentDisplay: string;
    suggestedDisplay: string;
    rationale: string;
    patch: Partial<BacktestParams>;
  }> = [];

  if (params.leverage > 1) {
    const nextLev = Math.max(1, params.leverage - 1);
    candidates.push({
      id: 'risk-lower-leverage',
      title: `下调永续杠杆倍数 leverage 至 ${nextLev}x`,
      paramKey: 'leverage',
      currentDisplay: `${params.leverage}x`,
      suggestedDisplay: `${nextLev}x`,
      rationale: `在年化波动率 ${volatility.annualizedVolPct.toFixed(1)}% 环境下，降低杠杆可直接扩大强平安全缓冲并压缩尾部爆仓概率。`,
      patch: { leverage: nextLev },
    });
  }

  if (params.maxInventoryPct > 20) {
    const nextInv = Math.max(15, Math.round((params.maxInventoryPct - 10) / 5) * 5);
    if (nextInv < params.maxInventoryPct) {
      candidates.push({
        id: 'risk-cap-inventory',
        title: `收紧最大净库存上限 maxInventoryPct 至 ${nextInv}%`,
        paramKey: 'maxInventoryPct',
        currentDisplay: `${params.maxInventoryPct}%`,
        suggestedDisplay: `${nextInv}%`,
        rationale: `当前杠杆等效库存暴露达 ${core.effectiveExposurePct}%，压降单边持仓上限可减少单边插针时的被动接盘浮亏。`,
        patch: { maxInventoryPct: nextInv },
      });
    }
  }

  if (!params.usePostOnly) {
    candidates.push({
      id: 'risk-enable-postonly',
      title: '启用纯挂单 ALO 模式 (usePostOnly)',
      paramKey: 'usePostOnly',
      currentDisplay: '关闭 (Taker)',
      suggestedDisplay: '开启 (ALO)',
      rationale: '强制挂单成交可降低滑点与吃单手续费消耗，提升高波动窗口下的净值抗冲击能力。',
      patch: { usePostOnly: true },
    });
  }

  if (params.strategy === 'neutral_grid' && params.gridRangePct < 10) {
    const nextRange = Math.min(20, params.gridRangePct + 4);
    candidates.push({
      id: 'risk-widen-grid',
      title: `扩大网格区间 gridRangePct 至 ±${nextRange}%`,
      paramKey: 'gridRangePct',
      currentDisplay: `±${params.gridRangePct}%`,
      suggestedDisplay: `±${nextRange}%`,
      rationale: `标的近期最大单小时振幅 ${volatility.maxHourlySwingPct.toFixed(2)}%，适度扩宽区间可降低破网风险。`,
      patch: { gridRangePct: nextRange },
    });
  }

  if (params.strategy === 'market_making' && (params.inventorySkewGamma < 0.4 || params.inventorySkewGamma > 1.2)) {
    const nextGamma = params.inventorySkewGamma < 0.4 ? 0.6 : 0.8;
    candidates.push({
      id: 'risk-balance-gamma',
      title: `将库存偏斜参数 inventorySkewGamma 调至 ${nextGamma.toFixed(1)}`,
      paramKey: 'inventorySkewGamma',
      currentDisplay: params.inventorySkewGamma.toFixed(1),
      suggestedDisplay: nextGamma.toFixed(1),
      rationale: '将库存惩罚系数维持在 0.4–1.2 均衡区间，可在抑制单边积压与避免过度折价间取得最佳稳健性。',
      patch: { inventorySkewGamma: nextGamma },
    });
  }

  const recommendations: RiskScoreRecommendation[] = candidates
    .map((c) => {
      const nextParams: BacktestParams = { ...params, ...c.patch };
      const nextCore = computeCoreScore(nextParams, volatility, kpis);
      const scoreGain = nextCore.robustnessScore - core.robustnessScore;
      return {
        ...c,
        scoreGain,
        projectedScore: nextCore.robustnessScore,
      };
    })
    .filter((r) => r.scoreGain > 0)
    .sort((a, b) => b.scoreGain - a.scoreGain)
    .slice(0, 3);

  const weakest = [...core.factors].sort((a, b) => a.score - b.score)[0];
  const summary =
    core.robustnessScore >= 80
      ? `当前参数组合与 ${params.coin} 近 ${volatility.sampleHours}h 历史波动率（年化 ${volatility.annualizedVolPct.toFixed(1)}%）高度匹配，风险暴露处于稳健区间。`
      : `当前主要风控短板为「${weakest.label} (${weakest.score}分)」，在 ${params.coin} 年化波动率 ${volatility.annualizedVolPct.toFixed(1)}% 背景下建议按右侧提示优化参数。`;

  return {
    robustnessScore: core.robustnessScore,
    gradeLabel,
    gradeTone,
    summary,
    volatility,
    liquidationBufferPct: core.liquidationBufferPct,
    effectiveExposurePct: core.effectiveExposurePct,
    factors: core.factors,
    recommendations,
  };
}
