import test from 'node:test';
import assert from 'node:assert/strict';
import { computeParamDiffs, summarizeBacktestParams } from './comparison';
import { runStrategyBacktest } from './engine';
import { buildDeterministicAssetHistory } from './fallbackData';
import { applyExtremeMarketStress } from './stressInjection';
import type { BacktestParams } from './types';

const BASE_MM_PARAMS: BacktestParams = {
  strategy: 'market_making',
  coin: 'HYPE',
  capitalUsd: 25000,
  feeTier: 'mm_rebate',
  leverage: 2,
  usePostOnly: true,
  slippageBps: 2,
  enableExtremeStressTest: false,
  extremeStressPreset: 'combined_black_swan',
  minFundingAprThreshold: 8,
  exitFundingAprThreshold: -2,
  quoteSpreadBps: 4.5,
  inventorySkewGamma: 0.8,
  maxInventoryPct: 35,
  gridRangePct: 8,
  gridCount: 16,
};

test('applyExtremeMarketStress injects slippage pulses, low-liquidity windows, and funding jumps deterministically', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const stressed = applyExtremeMarketStress(
    history.candles,
    history.fundingHistory,
    'combined_black_swan',
  );

  assert.equal(stressed.candles.length, history.candles.length);
  assert.equal(stressed.fundingHistory.length, history.fundingHistory.length);
  assert.equal(stressed.summary.pulseCount, 2);
  assert.ok(stressed.summary.lowLiquidityHours > 0);
  assert.ok(stressed.summary.fundingJumpHours > 0);

  const hasPulseTag = stressed.barModifiers.some((m) => m.stressTag === 'slippage_pulse' && m.slippageMultiplier >= 5);
  const hasLowLiqTag = stressed.barModifiers.some((m) => m.stressTag === 'low_liquidity' && m.depthMultiplier < 0.5);
  const hasFundingNeg = stressed.fundingHistory.some((f) => f.fundingRate <= -0.0003);
  const hasFundingPos = stressed.fundingHistory.some((f) => f.fundingRate >= 0.0003);

  assert.ok(hasPulseTag, 'Must inject slippage pulse modifier');
  assert.ok(hasLowLiqTag, 'Must inject low-liquidity depth collapse window');
  assert.ok(hasFundingNeg && hasFundingPos, 'Must inject both positive and negative extreme funding jumps');
});

test('runStrategyBacktest reflects injected stress shocks with higher slippage, tagged points, and snapshot diff tracking', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const normalRes = runStrategyBacktest(BASE_MM_PARAMS, history.candles, history.fundingHistory);
  const stressedParams: BacktestParams = {
    ...BASE_MM_PARAMS,
    enableExtremeStressTest: true,
    extremeStressPreset: 'combined_black_swan',
  };
  const stressedRes = runStrategyBacktest(stressedParams, history.candles, history.fundingHistory);

  assert.ok(
    stressedRes.kpis.totalSlippageUsd > normalRes.kpis.totalSlippageUsd,
    'Stress pulses and low-liquidity windows must increase slippage drag',
  );
  assert.ok(
    stressedRes.kpis.maxDrawdownPct >= normalRes.kpis.maxDrawdownPct,
    'Extreme market shocks must increase or equal drawdown',
  );
  assert.ok(stressedRes.points.some((p) => p.stressTag === 'slippage_pulse'));
  assert.ok(stressedRes.points.some((p) => p.stressTag === 'low_liquidity'));
  assert.ok(stressedRes.points.some((p) => p.stressTag === 'funding_jump'));

  const diffs = computeParamDiffs(BASE_MM_PARAMS, stressedParams);
  assert.ok(diffs.some((d) => d.label === '极端行情压力' && d.currentValue === '已开启'));
  assert.ok(summarizeBacktestParams(stressedParams).includes('极端压力'));
});
