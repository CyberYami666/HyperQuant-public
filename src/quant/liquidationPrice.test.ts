import test from 'node:test';
import assert from 'node:assert/strict';
import { calculateLiquidationProfile } from './liquidationPrice';
import { buildDeterministicAssetHistory } from './fallbackData';
import type { BacktestParams, HourlyCandle } from './types';

const BASE_FUNDING_PARAMS: BacktestParams = {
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

test('higher leverage monotonically tightens short liquidation Mark Price and escalates risk level', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const lowLev = calculateLiquidationProfile({ ...BASE_FUNDING_PARAMS, leverage: 2 }, history.candles);
  const midLev = calculateLiquidationProfile({ ...BASE_FUNDING_PARAMS, leverage: 5 }, history.candles);
  const highLev = calculateLiquidationProfile({ ...BASE_FUNDING_PARAMS, leverage: 10 }, history.candles);

  assert.ok(
    lowLev.shortLiquidationPx > midLev.shortLiquidationPx &&
      midLev.shortLiquidationPx > highLev.shortLiquidationPx,
    'Short liquidation Mark Price should move closer to current price as leverage increases',
  );
  assert.ok(
    lowLev.shortDistancePct > midLev.shortDistancePct &&
      midLev.shortDistancePct > highLev.shortDistancePct,
  );
  assert.equal(lowLev.riskLevel, 'safe');
  assert.equal(midLev.riskLevel, 'warning');
  assert.equal(highLev.riskLevel, 'danger');
});

test('larger dynamic hedge ratio (position size) reduces liquidation buffer in funding_arb', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const conservative = calculateLiquidationProfile(
    { ...BASE_FUNDING_PARAMS, leverage: 4, hedgeRatio: 0.6 },
    history.candles,
  );
  const aggressive = calculateLiquidationProfile(
    { ...BASE_FUNDING_PARAMS, leverage: 4, hedgeRatio: 1.4 },
    history.candles,
  );

  assert.ok(aggressive.positionNotionalUsd > conservative.positionNotionalUsd);
  assert.ok(
    aggressive.shortDistancePct < conservative.shortDistancePct,
    'Larger short perp position size should tighten liquidation distance',
  );
});

test('market_making computes both long and short liquidation bounds when effective leverage exceeds 1x', () => {
  const history = buildDeterministicAssetHistory('BTC');
  const mmParams: BacktestParams = {
    ...BASE_FUNDING_PARAMS,
    strategy: 'market_making',
    coin: 'BTC',
    leverage: 6,
    maxInventoryPct: 50,
  };
  const profile = calculateLiquidationProfile(mmParams, history.candles);

  assert.equal(profile.showShortLine, true);
  assert.equal(profile.showLongLine, true);
  assert.ok(profile.longLiquidationPx !== null && profile.longLiquidationPx < profile.currentMarkPx);
  assert.ok(profile.shortLiquidationPx > profile.currentMarkPx);
  // Effective leverage = 6 * 0.5 = 3x => marginRatio = 1/3
  assert.equal(profile.effectiveLeverage, 3);
});

test('detects historical candle breaches when price spike crosses liquidation Mark Price', () => {
  const baseTs = 1_710_000_000_000;
  const candles: HourlyCandle[] = [
    { timestamp: baseTs, open: 100, high: 102, low: 98, close: 100, volume: 1000 },
    { timestamp: baseTs + 3600_000, open: 100, high: 118, low: 99, close: 101, volume: 2500 },
    { timestamp: baseTs + 7200_000, open: 101, high: 103, low: 97, close: 100, volume: 1200 },
  ];
  // 10x leverage funding_arb at hedgeRatio 1.0 -> M/N = 1.5/10 = 0.15 -> short liq = 100 * 1.15/1.025 = 112.195
  const profile = calculateLiquidationProfile(
    { ...BASE_FUNDING_PARAMS, leverage: 10, hedgeRatio: 1.0 },
    candles,
  );

  assert.equal(profile.shortBreached, true);
  assert.equal(profile.breachPoints.length, 1);
  assert.equal(profile.breachPoints[0].index, 1);
  assert.equal(profile.riskLevel, 'danger');
  assert.equal(profile.riskLabel, '历史极值已触及强平');
});

test('isolated margin mode ties liquidation directly to selected leverage regardless of inventory cap', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const mmLowInv: BacktestParams = {
    ...BASE_FUNDING_PARAMS,
    strategy: 'market_making',
    leverage: 5,
    maxInventoryPct: 20,
  };
  const cross = calculateLiquidationProfile(mmLowInv, history.candles, { marginMode: 'cross' });
  const isolated = calculateLiquidationProfile(mmLowInv, history.candles, { marginMode: 'isolated' });

  assert.equal(cross.effectiveLeverage, 1);
  assert.equal(isolated.effectiveLeverage, 5);
  assert.ok(isolated.shortDistancePct < cross.shortDistancePct);
  assert.ok(isolated.longLiquidationPx !== null);
});
