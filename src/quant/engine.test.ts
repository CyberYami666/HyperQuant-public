import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calcAvellanedaStoikovQuotes,
  calcBreakevenDays,
  calcFundingApr,
  calcFundingArbCapitalProfile,
  calcSpotPerpRoundTripBps,
  runStrategyBacktest,
} from './engine';
import { buildDeterministicAssetHistory } from './fallbackData';
import type { BacktestParams } from './types';

test('calcFundingApr converts 1h rate to annualized percentage', () => {
  // 0.0000125 * 24 * 365 * 100 = 10.95%
  assert.equal(calcFundingApr(0.0000125), 10.95);
  assert.equal(calcFundingApr(-0.00001), -8.76);
});

test('calcSpotPerpRoundTripBps and calcBreakevenDays reflect Post-Only vs Taker costs', () => {
  const takerCost = calcSpotPerpRoundTripBps('tier0', false);
  const makerCost = calcSpotPerpRoundTripBps('tier0', true);
  assert.ok(makerCost < takerCost, 'Post-Only maker cost should be lower than taker cost');

  const days = calcBreakevenDays(makerCost, 0.000044); // ~38.54% APR
  assert.ok(days !== null && days > 0 && days < 5);
  assert.equal(calcBreakevenDays(makerCost, -0.00001), null);
});

test('calcAvellanedaStoikovQuotes skews reservation price downward when holding long inventory', () => {
  const neutral = calcAvellanedaStoikovQuotes({
    midPx: 100,
    inventoryRatio: 0,
    volatility1h: 0.01,
    gamma: 1.0,
    baseSpreadBps: 5,
  });
  const longHeavy = calcAvellanedaStoikovQuotes({
    midPx: 100,
    inventoryRatio: 0.8,
    volatility1h: 0.01,
    gamma: 1.0,
    baseSpreadBps: 5,
  });

  assert.equal(neutral.reservationPx, 100);
  assert.ok(longHeavy.reservationPx < neutral.reservationPx, 'Long inventory must lower reservation price');
  assert.ok(longHeavy.askPx < neutral.askPx, 'Long inventory must lower ask to encourage selling');
});

test('runStrategyBacktest runs deterministically across all 3 strategies and reflects MM rebate advantage', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const baseParams: BacktestParams = {
    strategy: 'funding_arb',
    coin: 'HYPE',
    capitalUsd: 25000,
    feeTier: 'tier0',
    leverage: 2,
    usePostOnly: true,
    slippageBps: 2,
    minFundingAprThreshold: 8,
    exitFundingAprThreshold: 0,
    quoteSpreadBps: 4.5,
    inventorySkewGamma: 0.8,
    maxInventoryPct: 35,
    gridRangePct: 8,
    gridCount: 16,
  };

  const arbRes = runStrategyBacktest(baseParams, history.candles, history.fundingHistory);
  assert.equal(arbRes.points.length, 168);
  assert.ok(arbRes.kpis.totalFundingUsd > 0, 'HYPE positive funding should yield positive funding income');

  const mmTier0 = runStrategyBacktest(
    { ...baseParams, strategy: 'market_making', feeTier: 'tier0' },
    history.candles,
    history.fundingHistory,
  );
  const mmRebate = runStrategyBacktest(
    { ...baseParams, strategy: 'market_making', feeTier: 'mm_rebate' },
    history.candles,
    history.fundingHistory,
  );
  assert.ok(mmRebate.kpis.totalFeesUsd < 0, 'Maker rebate tier should produce negative fee (positive rebate)');
  assert.ok(mmRebate.kpis.finalEquityUsd > mmTier0.kpis.finalEquityUsd, 'Rebate tier must outperform Tier 0');

  const gridRes = runStrategyBacktest(
    { ...baseParams, strategy: 'neutral_grid' },
    history.candles,
    history.fundingHistory,
  );
  assert.equal(gridRes.points.length, 168);
  assert.ok(Number.isFinite(gridRes.kpis.sharpeRatio));
});

test('dynamic hedgeRatio scales funding_arb margin utilization, perp notional, and funding income monotonically', () => {
  const lowHedge = calcFundingArbCapitalProfile(25000, 2, 0.6);
  const neutralHedge = calcFundingArbCapitalProfile(25000, 2, 1.0);
  const highHedge = calcFundingArbCapitalProfile(25000, 2, 1.4);

  assert.equal(neutralHedge.netDeltaPct, 0);
  assert.ok(lowHedge.netDeltaPct > 0, 'Under-hedged ratio leaves positive spot delta');
  assert.ok(highHedge.netDeltaPct < 0, 'Over-hedged ratio creates net short delta');

  assert.ok(
    lowHedge.totalMarginUtilizationPct < neutralHedge.totalMarginUtilizationPct &&
      neutralHedge.totalMarginUtilizationPct < highHedge.totalMarginUtilizationPct,
    'Higher hedgeRatio must increase total margin utilization monotonically',
  );
  assert.ok(
    lowHedge.perpMarginUtilizationPct < neutralHedge.perpMarginUtilizationPct &&
      neutralHedge.perpMarginUtilizationPct < highHedge.perpMarginUtilizationPct,
    'Higher hedgeRatio must increase perp margin utilization monotonically',
  );
  assert.ok(
    highHedge.freeMarginBufferPct < neutralHedge.freeMarginBufferPct,
    'Higher hedgeRatio must reduce free collateral buffer',
  );

  const history = buildDeterministicAssetHistory('HYPE');
  const baseParams: BacktestParams = {
    strategy: 'funding_arb',
    coin: 'HYPE',
    capitalUsd: 25000,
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

  const btLow = runStrategyBacktest({ ...baseParams, hedgeRatio: 0.6 }, history.candles, history.fundingHistory);
  const btNeutral = runStrategyBacktest({ ...baseParams, hedgeRatio: 1.0 }, history.candles, history.fundingHistory);
  const btHigh = runStrategyBacktest({ ...baseParams, hedgeRatio: 1.4 }, history.candles, history.fundingHistory);

  assert.ok(
    btLow.kpis.peakMarginUtilizationPct < btNeutral.kpis.peakMarginUtilizationPct &&
      btNeutral.kpis.peakMarginUtilizationPct < btHigh.kpis.peakMarginUtilizationPct,
    'Backtest peak margin utilization must rise with hedgeRatio',
  );
  assert.ok(
    btLow.kpis.avgMarginUtilizationPct < btNeutral.kpis.avgMarginUtilizationPct &&
      btNeutral.kpis.avgMarginUtilizationPct < btHigh.kpis.avgMarginUtilizationPct,
    'Backtest average margin utilization must rise with hedgeRatio',
  );
  assert.ok(
    btHigh.kpis.totalFundingUsd > btLow.kpis.totalFundingUsd,
    'Larger short perp dynamic hedge ratio captures more positive funding on HYPE',
  );
});



