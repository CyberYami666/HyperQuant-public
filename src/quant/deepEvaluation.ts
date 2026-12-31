import { evaluateAllStrategiesViability } from './engine';
import { calculateLiquidationProfile } from './liquidationPrice';
import { evaluateStrategyRobustness } from './riskScore';
import type {
  AssetHistoryResponse,
  BacktestParams,
  DataSource,
  StrategyType,
  StrategyViabilityStatus,
} from './types';

export type DeepEvalVerdict = 'recommended' | 'caution' | 'avoid';
export type DeepEvalRecommendedAction = 'deploy_funding_pair' | 'execute_alo' | 'watch_only';

export interface DeepEvalStrategyRow {
  strategy: StrategyType;
  label: string;
  annualizedApy: number;
  netReturnPct: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  grossPnlUsd: number;
  netPnlUsd: number;
  frictionDragPct: number | null;
  viabilityStatus: StrategyViabilityStatus;
  tradeCount: number;
}

export interface DeepEvaluationReport {
  coin: string;
  evaluatedAt: number;
  dataSource: DataSource;
  hoursAnalyzed: number;
  capitalUsd: number;
  leverage: number;
  verdict: DeepEvalVerdict;
  verdictLabel: string;
  verdictSummary: string;
  recommendedStrategy: StrategyType;
  recommendedStrategyLabel: string;
  recommendedAction: DeepEvalRecommendedAction;
  strategyRows: DeepEvalStrategyRow[];
  robustnessScore: number;
  robustnessGrade: string;
  shortLiquidationBufferPct: number | null;
  longLiquidationBufferPct: number | null;
  breachedHistoricalWindow: boolean;
  orderBookSpreadBps: number;
  top5DepthUsd: number;
  fundingMeanAprPct: number;
  fundingPositiveSharePct: number;
  riskFlags: string[];
  recommendedParams: BacktestParams;
}

const STRATEGY_LABELS: Record<StrategyType, string> = {
  funding_arb: '费率期现套利',
  market_making: '做市商返佣',
  neutral_grid: '中性区间网格',
};

export function runDeepOpportunityEvaluation(input: {
  assetHistory: AssetHistoryResponse;
  capitalUsd?: number;
  leverage?: number;
}): DeepEvaluationReport {
  const { assetHistory } = input;
  const coin = assetHistory.coin;
  const rawCapital = Number(input.capitalUsd ?? 25_000);
  const capitalUsd = Math.max(
    1000,
    Math.min(5_000_000, Number.isFinite(rawCapital) ? rawCapital : 25_000),
  );
  const rawLeverage = Number(input.leverage ?? 2);
  const leverage = Math.max(1, Math.min(5, Math.round(Number.isFinite(rawLeverage) ? rawLeverage : 2)));

  const top5DepthUsd = Math.round(
    Math.max(0, assetHistory.orderBook.top5BidUsd + assetHistory.orderBook.top5AskUsd),
  );
  const orderBookSpreadBps = assetHistory.orderBook.spreadBps;

  const baseParams: BacktestParams = {
    strategy: 'funding_arb',
    coin,
    capitalUsd,
    feeTier: 'tier0',
    leverage,
    usePostOnly: true,
    slippageBps: Math.max(2, Number((orderBookSpreadBps * 0.5).toFixed(1))),
    enableDepthImpactModel: top5DepthUsd > 0,
    depthImpactRefVolumeUsd: Math.max(5_000, Math.min(500_000, top5DepthUsd || 50_000)),
    depthImpactSpreadExpansionBps: Math.max(4, Math.min(60, Math.round(Math.max(8, orderBookSpreadBps * 2)))),
    depthImpactExponent: 1.0,
    fundingRateMode: 'historical_hourly',
    minFundingAprThreshold: 8,
    exitFundingAprThreshold: -2,
    hedgeRatio: 1.0,
    quoteSpreadBps: Math.max(3, Math.min(12, Number(Math.max(4.5, orderBookSpreadBps + 2).toFixed(1)))),
    inventorySkewGamma: 0.8,
    maxInventoryPct: 35,
    gridRangePct: 8,
    gridCount: 16,
  };

  const screening = evaluateAllStrategiesViability(
    baseParams,
    assetHistory.candles,
    assetHistory.fundingHistory,
  );

  const strategyRows: DeepEvalStrategyRow[] = screening.map(({ strategy, result }) => ({
    strategy,
    label: STRATEGY_LABELS[strategy],
    annualizedApy: result.kpis.annualizedApy,
    netReturnPct: result.kpis.netReturnPct,
    maxDrawdownPct: result.kpis.maxDrawdownPct,
    sharpeRatio: result.kpis.sharpeRatio,
    grossPnlUsd: result.kpis.grossPnlUsd,
    netPnlUsd: result.kpis.netPnlUsd,
    frictionDragPct: result.kpis.frictionDragPct,
    viabilityStatus: result.kpis.viabilityStatus,
    tradeCount: result.kpis.tradeCount,
  }));

  // Pick best viable strategy by Sharpe (fallback to highest net return if none viable)
  const viableRows = screening.filter((s) => s.result.kpis.viabilityStatus === 'viable');
  const ranked = [...(viableRows.length > 0 ? viableRows : screening)].sort((a, b) => {
    const sharpeDiff = b.result.kpis.sharpeRatio - a.result.kpis.sharpeRatio;
    if (Math.abs(sharpeDiff) > 0.05) return sharpeDiff;
    return b.result.kpis.netReturnPct - a.result.kpis.netReturnPct;
  });

  const best = ranked[0];
  const recommendedParams: BacktestParams = {
    ...baseParams,
    strategy: best.strategy,
  };

  const robustness = evaluateStrategyRobustness(
    recommendedParams,
    assetHistory.candles,
    best.result.kpis,
  );
  const liq = calculateLiquidationProfile(recommendedParams, assetHistory.candles, {
    marginMode: 'cross',
  });

  const fundingRates = assetHistory.fundingHistory.map((f) => f.fundingRate * 24 * 365 * 100);
  const fundingMeanAprPct =
    fundingRates.length > 0
      ? Number((fundingRates.reduce((a, b) => a + b, 0) / fundingRates.length).toFixed(2))
      : 0;
  const fundingPositiveSharePct =
    fundingRates.length > 0
      ? Number(
          ((fundingRates.filter((r) => r > 0).length / fundingRates.length) * 100).toFixed(1),
        )
      : 0;

  const breachedHistoricalWindow = liq.shortBreached || liq.longBreached;
  const isFallback = assetHistory.source === 'snapshot_fallback';
  const thinDepth = top5DepthUsd < Math.min(10_000, capitalUsd * 0.5);
  const narrowShortBuffer = liq.showShortLine && liq.shortDistancePct < 20;
  const elevatedDrawdown = best.result.kpis.maxDrawdownPct > 4;

  const riskFlags: string[] = [];
  if (isFallback) {
    riskFlags.push('当前使用离线合成快照（链上行情暂不可达），禁止据此直接布局');
  }
  if (viableRows.length === 0) {
    riskFlags.push('全部 3 类策略在近周期扣费后均未实现正收益');
  }
  if (breachedHistoricalWindow) {
    riskFlags.push(`历史样本内价格曾触及 ${leverage}x 杠杆强平线，建议降低杠杆`);
  }
  if (narrowShortBuffer) {
    riskFlags.push(`空头强平安全缓冲偏窄（${liq.shortDistancePct.toFixed(1)}%）`);
  }
  if (thinDepth) {
    riskFlags.push(`前 5 档盘口深度偏薄（$${top5DepthUsd.toLocaleString('en-US')}），需控制单腿规模`);
  }
  if (elevatedDrawdown) {
    riskFlags.push(`推荐策略回测最大回撤 ${best.result.kpis.maxDrawdownPct.toFixed(2)}% 偏高`);
  }

  let verdict: DeepEvalVerdict;
  let verdictLabel: string;
  let recommendedAction: DeepEvalRecommendedAction;

  if (isFallback || viableRows.length === 0 || breachedHistoricalWindow) {
    verdict = 'avoid';
    verdictLabel = '暂不建议';
    recommendedAction = 'watch_only';
  } else if (
    robustness.robustnessScore >= 68 &&
    !thinDepth &&
    !narrowShortBuffer &&
    !elevatedDrawdown
  ) {
    verdict = 'recommended';
    verdictLabel = '建议布局';
    recommendedAction = best.strategy === 'funding_arb' ? 'deploy_funding_pair' : 'execute_alo';
  } else if (robustness.robustnessScore >= 48) {
    verdict = 'caution';
    verdictLabel = '谨慎小仓';
    recommendedAction = best.strategy === 'funding_arb' ? 'deploy_funding_pair' : 'execute_alo';
  } else {
    verdict = 'avoid';
    verdictLabel = '暂不建议';
    recommendedAction = 'watch_only';
  }

  const bestKpis = best.result.kpis;
  const avoidSummary = isFallback
    ? `${coin}-USD 当前为离线合成快照（链上历史行情暂不可达），回测评分（${robustness.robustnessScore}/100）仅作模型演示参考，禁止据此直接实盘布局。`
    : breachedHistoricalWindow
      ? `${coin}-USD 在历史样本内曾触及 ${leverage}x 杠杆强平线，强平风险过高，建议降低杠杆或观望。`
      : viableRows.length === 0
        ? `${coin}-USD 全部 3 类策略在近周期扣费后均未实现正收益，建议观望或切换更高流动性标的。`
        : `${coin}-USD 当前风险收益比不理想（稳健评分 ${robustness.robustnessScore}/100），建议观望或切换更高流动性标的。`;

  const verdictSummary =
    verdict === 'recommended'
      ? `${coin}-USD 优选「${STRATEGY_LABELS[best.strategy]}」（夏普 ${bestKpis.sharpeRatio.toFixed(2)} · 折算年化 ${bestKpis.annualizedApy.toFixed(1)}% · 稳健评分 ${robustness.robustnessScore}/100），可通过 ALO 纯挂单控制磨损后布局。`
      : verdict === 'caution'
        ? `${coin}-USD「${STRATEGY_LABELS[best.strategy]}」具备正期望（净收益 ${bestKpis.netReturnPct.toFixed(2)}%），但存在 ${riskFlags.length} 项风控提示，建议小额试单并开启自动止盈。`
        : avoidSummary;

  return {
    coin,
    evaluatedAt: Date.now(),
    dataSource: assetHistory.source,
    hoursAnalyzed: assetHistory.candles.length,
    capitalUsd,
    leverage,
    verdict,
    verdictLabel,
    verdictSummary,
    recommendedStrategy: best.strategy,
    recommendedStrategyLabel: STRATEGY_LABELS[best.strategy],
    recommendedAction,
    strategyRows,
    robustnessScore: robustness.robustnessScore,
    robustnessGrade: robustness.gradeLabel,
    shortLiquidationBufferPct: liq.showShortLine ? Number(liq.shortDistancePct.toFixed(1)) : null,
    longLiquidationBufferPct:
      liq.showLongLine && liq.longDistancePct !== null
        ? Number(liq.longDistancePct.toFixed(1))
        : null,
    breachedHistoricalWindow,
    orderBookSpreadBps,
    top5DepthUsd,
    fundingMeanAprPct,
    fundingPositiveSharePct,
    riskFlags,
    recommendedParams,
  };
}
