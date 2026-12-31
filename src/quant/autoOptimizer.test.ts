import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDefaultSelectedParamKeys,
  getOptimizableParamsForStrategy,
  runAutoParameterOptimization,
} from './autoOptimizer';
import { buildDeterministicAssetHistory } from './fallbackData';
import type { BacktestParams } from './types';

const GRID_PARAMS: BacktestParams = {
  strategy: 'neutral_grid',
  coin: 'HYPE',
  capitalUsd: 25_000,
  feeTier: 'tier0',
  leverage: 2,
  usePostOnly: true,
  slippageBps: 2,
  minFundingAprThreshold: 8,
  exitFundingAprThreshold: -2,
  hedgeRatio: 1.0,
  quoteSpreadBps: 4.5,
  inventorySkewGamma: 0.8,
  maxInventoryPct: 35,
  gridRangePct: 8,
  gridCount: 16,
};

test('runAutoParameterOptimization searches gridRangePct x gridCount and finds optimal Sharpe >= baseline', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const report = runAutoParameterOptimization(
    GRID_PARAMS,
    history.candles,
    history.fundingHistory,
    ['gridRangePct', 'gridCount'],
    'max_sharpe',
  );

  assert.ok(report.totalEvaluated >= 25, '2D grid search should evaluate at least 25 combos');
  assert.equal(report.topCandidates.length, 6);
  assert.ok(
    report.best.kpis.sharpeRatio >= report.baseline.kpis.sharpeRatio,
    'Best candidate Sharpe must be >= baseline Sharpe',
  );
  assert.ok(typeof report.best.patch.gridRangePct === 'number');
  assert.ok(typeof report.best.patch.gridCount === 'number');
  // Verify descending sort by objectiveScore
  for (let i = 1; i < report.topCandidates.length; i++) {
    assert.ok(report.topCandidates[i - 1].objectiveScore >= report.topCandidates[i].objectiveScore);
  }
});

test('runAutoParameterOptimization supports max_apy and min_drawdown objectives across market_making', () => {
  const history = buildDeterministicAssetHistory('BTC');
  const mmParams: BacktestParams = {
    ...GRID_PARAMS,
    strategy: 'market_making',
    coin: 'BTC',
  };

  const apyReport = runAutoParameterOptimization(
    mmParams,
    history.candles,
    history.fundingHistory,
    ['quoteSpreadBps', 'inventorySkewGamma'],
    'max_apy',
  );
  const ddReport = runAutoParameterOptimization(
    mmParams,
    history.candles,
    history.fundingHistory,
    ['quoteSpreadBps', 'maxInventoryPct'],
    'min_drawdown',
  );

  assert.ok(apyReport.best.kpis.annualizedApy >= apyReport.baseline.kpis.annualizedApy);
  assert.ok(ddReport.best.kpis.maxDrawdownPct <= ddReport.baseline.kpis.maxDrawdownPct + 1e-6);
});

test('funding_arb optimizer filters out invalid exit >= entry threshold pairs and exposes strategy specs', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const arbParams: BacktestParams = {
    ...GRID_PARAMS,
    strategy: 'funding_arb',
  };
  const specs = getOptimizableParamsForStrategy('funding_arb');
  assert.ok(specs.some((s) => s.key === 'hedgeRatio'));
  assert.deepEqual(getDefaultSelectedParamKeys('neutral_grid'), ['gridRangePct', 'gridCount']);

  const report = runAutoParameterOptimization(
    arbParams,
    history.candles,
    history.fundingHistory,
    ['minFundingAprThreshold', 'exitFundingAprThreshold'],
    'max_calmar',
  );

  assert.ok(report.totalEvaluated >= 10);
  for (const cand of report.topCandidates) {
    if (
      typeof cand.patch.minFundingAprThreshold === 'number' &&
      typeof cand.patch.exitFundingAprThreshold === 'number'
    ) {
      assert.ok(
        cand.patch.exitFundingAprThreshold < cand.patch.minFundingAprThreshold,
        'Valid funding_arb combo must keep exit threshold strictly below entry threshold',
      );
    }
  }
});
