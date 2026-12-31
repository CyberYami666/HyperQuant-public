import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDualBacktestComparison,
  createDefaultComparisonParamsB,
} from './dualBacktestComparison';
import { runStrategyBacktest } from './engine';
import { buildDeterministicAssetHistory } from './fallbackData';
import type { BacktestParams } from './types';

const PARAMS_A: BacktestParams = {
  strategy: 'market_making',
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

test('buildDualBacktestComparison aligns two runs with distinct leverage/slippage and builds dual axes', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const paramsB: BacktestParams = {
    ...PARAMS_A,
    leverage: 4,
    usePostOnly: false,
    slippageBps: 10,
  };

  const resA = runStrategyBacktest(PARAMS_A, history.candles, history.fundingHistory);
  const resB = runStrategyBacktest(paramsB, history.candles, history.fundingHistory);
  const comp = buildDualBacktestComparison(resA, resB);

  assert.equal(comp.points.length, resA.points.length);
  assert.equal(comp.leftAxisEquity.ticks.length, 4);
  assert.equal(comp.rightAxisEquity.ticks.length, 4);
  assert.ok(comp.leftAxisEquity.max > comp.leftAxisEquity.min);
  assert.ok(comp.rightAxisEquity.max > comp.rightAxisEquity.min);
  assert.ok(comp.slippageDiffUsd > 0, 'Higher taker slippage in Group B should produce positive slippageDiffUsd');
  assert.equal(
    comp.finalDiffUsd,
    Number((resB.points[resB.points.length - 1].equityUsd - resA.points[resA.points.length - 1].equityUsd).toFixed(2)),
  );
});

test('createDefaultComparisonParamsB generates meaningful contrasting leverage and slippage defaults', () => {
  const b = createDefaultComparisonParamsB(PARAMS_A);
  assert.equal(b.coin, PARAMS_A.coin);
  assert.notEqual(b.leverage, PARAMS_A.leverage);
  assert.notEqual(b.slippageBps, PARAMS_A.slippageBps);
});
