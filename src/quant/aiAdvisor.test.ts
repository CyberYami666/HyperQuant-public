import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeStrategyTuning, HISTORICAL_STRATEGY_BENCHMARKS } from './aiAdvisor';
import type { BacktestKpis, BacktestParams } from './types';

const BASE_PARAMS: BacktestParams = {
  strategy: 'market_making',
  coin: 'HYPE',
  capitalUsd: 25000,
  feeTier: 'tier0',
  leverage: 2,
  usePostOnly: true,
  slippageBps: 2,
  minFundingAprThreshold: 8,
  exitFundingAprThreshold: -2,
  quoteSpreadBps: 4.5,
  inventorySkewGamma: 1.0,
  maxInventoryPct: 35,
  gridRangePct: 8,
  gridCount: 16,
};

const BASE_KPIS: BacktestKpis = {
  initialCapitalUsd: 25000,
  finalEquityUsd: 25150,
  netReturnPct: 0.6,
  annualizedApy: 31.2,
  maxDrawdownPct: 1.35,
  sharpeRatio: 1.45,
  winRatePct: 49.2,
  totalFundingUsd: -2.5,
  totalSpreadUsd: 340,
  totalFeesUsd: 185,
  totalSlippageUsd: 2.5,
  grossPnlUsd: 337.5,
  netPnlUsd: 150,
  frictionDragPct: 55.6,
  viabilityStatus: 'viable',
  tradeCount: 140,
  breakevenDays: 1.2,
  hoursSimulated: 168,
  avgMarginUtilizationPct: 38.5,
  peakMarginUtilizationPct: 62.0,
};

test('analyzeStrategyTuning compares maxDrawdown and winRate against historical peers and suggests reducing inventorySkewGamma', () => {
  const report = analyzeStrategyTuning(BASE_PARAMS, BASE_KPIS);
  const peer = HISTORICAL_STRATEGY_BENCHMARKS.market_making;

  assert.equal(report.strategy, 'market_making');
  assert.equal(report.regime, 'drawdown_elevated');
  assert.equal(
    report.drawdownGapPct,
    Number((BASE_KPIS.maxDrawdownPct - peer.medianMaxDrawdownPct).toFixed(2)),
  );
  assert.equal(
    report.winRateGapPct,
    Number((BASE_KPIS.winRatePct - peer.medianWinRatePct).toFixed(1)),
  );

  const gammaAdvice = report.suggestions.find((s) => s.paramKey === 'inventorySkewGamma');
  assert.ok(gammaAdvice, 'Expected an inventorySkewGamma recommendation');
  assert.match(gammaAdvice.title, /降低.*inventorySkewGamma/);
  assert.ok(
    typeof gammaAdvice.patch.inventorySkewGamma === 'number' &&
      gammaAdvice.patch.inventorySkewGamma < BASE_PARAMS.inventorySkewGamma,
  );
});

test('analyzeStrategyTuning produces tailored actionable patches for funding_arb and neutral_grid', () => {
  const fundingReport = analyzeStrategyTuning(
    { ...BASE_PARAMS, strategy: 'funding_arb', usePostOnly: false, minFundingAprThreshold: 6 },
    { ...BASE_KPIS, winRatePct: 42, netReturnPct: -0.5, maxDrawdownPct: 0.72, viabilityStatus: 'eliminated_by_friction' },
  );
  assert.equal(fundingReport.regime, 'friction_drag');
  assert.ok(fundingReport.suggestions.some((s) => s.paramKey === 'minFundingAprThreshold'));
  assert.ok(fundingReport.suggestions.some((s) => s.paramKey === 'usePostOnly' && s.patch.usePostOnly === true));

  const gridReport = analyzeStrategyTuning(
    { ...BASE_PARAMS, strategy: 'neutral_grid', gridRangePct: 6, gridCount: 20, leverage: 3 },
    { ...BASE_KPIS, winRatePct: 45, maxDrawdownPct: 2.1, sharpeRatio: 0.9 },
  );
  assert.equal(gridReport.regime, 'drawdown_elevated');
  assert.ok(gridReport.suggestions.some((s) => s.paramKey === 'gridRangePct' && (s.patch.gridRangePct ?? 0) > 6));
  assert.ok(gridReport.suggestions.some((s) => s.paramKey === 'gridCount' && (s.patch.gridCount ?? 20) < 20));
});
