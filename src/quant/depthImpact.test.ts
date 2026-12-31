import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calcDepthImpactSlippageUsd,
  calcSpreadExpansionBps,
  previewDepthImpactCurve,
  resolveDepthImpactConfig,
} from './depthImpact';
import { runStrategyBacktest } from './engine';
import { buildDeterministicAssetHistory } from './fallbackData';
import type { BacktestParams } from './types';

const BASE_PARAMS: BacktestParams = {
  strategy: 'funding_arb',
  coin: 'HYPE',
  capitalUsd: 100_000,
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

test('calcSpreadExpansionBps matches exact anchor at reference volume and scales with exponent', () => {
  const linearCfg = resolveDepthImpactConfig({
    enableDepthImpactModel: true,
    depthImpactRefVolumeUsd: 50_000,
    depthImpactSpreadExpansionBps: 15,
    depthImpactExponent: 1.0,
  });
  assert.equal(calcSpreadExpansionBps(50_000, linearCfg, 0, 1), 15);
  assert.equal(calcSpreadExpansionBps(100_000, linearCfg, 0, 1), 30);

  const convexCfg = resolveDepthImpactConfig({
    enableDepthImpactModel: true,
    depthImpactRefVolumeUsd: 50_000,
    depthImpactSpreadExpansionBps: 15,
    depthImpactExponent: 1.35,
  });
  assert.ok(
    calcSpreadExpansionBps(150_000, convexCfg, 0, 1) >
      calcSpreadExpansionBps(150_000, linearCfg, 0, 1),
    'Convex thin-book exponent should amplify large-order spread expansion faster than linear',
  );
});

test('calcDepthImpactSlippageUsd charges higher execution drag for aggressive orders than post-only', () => {
  const cfg = resolveDepthImpactConfig({
    enableDepthImpactModel: true,
    depthImpactRefVolumeUsd: 50_000,
    depthImpactSpreadExpansionBps: 20,
    depthImpactExponent: 1.0,
  });
  const passiveCost = calcDepthImpactSlippageUsd(50_000, cfg, true);
  const aggressiveCost = calcDepthImpactSlippageUsd(50_000, cfg, false);

  assert.ok(passiveCost > 0);
  assert.ok(aggressiveCost > passiveCost);
  assert.equal(aggressiveCost, 50_000 * (10 / 10_000)); // half of 20bps = 10bps = $50
});

test('runStrategyBacktest reflects depth impact slippage across large capital entries', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const noImpact = runStrategyBacktest(
    { ...BASE_PARAMS, strategy: 'neutral_grid', capitalUsd: 250_000, enableDepthImpactModel: false },
    history.candles,
    history.fundingHistory,
  );
  const withImpact = runStrategyBacktest(
    {
      ...BASE_PARAMS,
      strategy: 'neutral_grid',
      capitalUsd: 250_000,
      enableDepthImpactModel: true,
      depthImpactRefVolumeUsd: 50_000,
      depthImpactSpreadExpansionBps: 25,
      depthImpactExponent: 1.0,
    },
    history.candles,
    history.fundingHistory,
  );

  assert.ok(
    withImpact.kpis.totalSlippageUsd > noImpact.kpis.totalSlippageUsd,
    'Depth impact model must increase total slippage drag in backtest',
  );
  assert.ok(
    withImpact.kpis.finalEquityUsd < noImpact.kpis.finalEquityUsd,
    'Higher depth impact slippage must lower final equity',
  );
});

test('previewDepthImpactCurve produces ordered volume tiers and scales with capitalUsd', () => {
  const small = previewDepthImpactCurve({
    ...BASE_PARAMS,
    capitalUsd: 10_000,
    enableDepthImpactModel: true,
    depthImpactRefVolumeUsd: 50_000,
    depthImpactSpreadExpansionBps: 16,
  });
  const whale = previewDepthImpactCurve({
    ...BASE_PARAMS,
    capitalUsd: 250_000,
    enableDepthImpactModel: true,
    depthImpactRefVolumeUsd: 50_000,
    depthImpactSpreadExpansionBps: 16,
  });

  assert.equal(small.tiers.length, 4);
  assert.ok(whale.spreadExpansionBps > small.spreadExpansionBps * 5);
  assert.equal(whale.severity, 'high');
});
