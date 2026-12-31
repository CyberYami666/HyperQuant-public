import test from 'node:test';
import assert from 'node:assert/strict';
import { runStrategyBacktest } from './engine';
import type { BacktestParams, HourlyCandle, HourlyFundingPoint } from './types';

const HOUR_MS = 3_600_000;
const T0 = 1_700_000_400_000;

function buildSeries(
  hours: number,
  priceAt: (i: number) => { open: number; high: number; low: number; close: number },
  fundingAt: (i: number) => number,
) {
  const candles: HourlyCandle[] = [];
  const fundingHistory: HourlyFundingPoint[] = [];
  for (let i = 0; i < hours; i += 1) {
    const p = priceAt(i);
    candles.push({ timestamp: T0 + i * HOUR_MS, ...p, volume: 1_000 });
    fundingHistory.push({ timestamp: T0 + i * HOUR_MS, fundingRate: fundingAt(i), premium: 0 });
  }
  return { candles, fundingHistory };
}

const BASE: BacktestParams = {
  strategy: 'market_making',
  coin: 'ETH',
  capitalUsd: 10_000,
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

test('market making earns exactly zero on a market that never moves (no fills, no spread income)', () => {
  const flat = buildSeries(720, () => ({ open: 100, high: 100, low: 100, close: 100 }), () => 0);
  for (const quoteSpreadBps of [0.5, 4.5, 25, 50]) {
    const result = runStrategyBacktest(
      { ...BASE, strategy: 'market_making', quoteSpreadBps },
      flat.candles,
      flat.fundingHistory,
    );
    assert.equal(result.kpis.netPnlUsd, 0, `quoteSpreadBps=${quoteSpreadBps} must not invent profit`);
    assert.equal(result.kpis.tradeCount, 0);
    assert.equal(result.kpis.totalSpreadUsd, 0);
    assert.equal(result.kpis.totalFeesUsd, 0);
  }
});

test('market making in taker mode does not claim passive spread capture', () => {
  const flat = buildSeries(720, () => ({ open: 100, high: 100, low: 100, close: 100 }), () => 0);
  const result = runStrategyBacktest(
    { ...BASE, strategy: 'market_making', usePostOnly: false },
    flat.candles,
    flat.fundingHistory,
  );
  assert.equal(result.kpis.netPnlUsd, 0);
  assert.equal(result.kpis.totalSpreadUsd, 0);
});

test('market making still accrues spread income when the market actually oscillates', () => {
  // Deterministic sawtooth: +/-1% intrabar range every hour.
  const oscillating = buildSeries(
    240,
    (i) => {
      const open = 100;
      const high = open * 1.01;
      const low = open * 0.99;
      const close = i % 2 === 0 ? open * 1.005 : open * 0.995;
      return { open, high, low, close };
    },
    () => 0,
  );
  const result = runStrategyBacktest(
    { ...BASE, strategy: 'market_making' },
    oscillating.candles,
    oscillating.fundingHistory,
  );
  assert.ok(result.kpis.tradeCount > 0, 'oscillating market must produce fills');
  assert.ok(result.kpis.totalSpreadUsd > 0, 'oscillating market must produce spread capture');
});

test('annualized APY compounds instead of scaling linearly', () => {
  const flatWithHighFunding = buildSeries(
    24,
    () => ({ open: 100, high: 100, low: 100, close: 100 }),
    // 200% APR hourly rate
    () => 200 / (24 * 365 * 100),
  );
  const result = runStrategyBacktest(
    { ...BASE, strategy: 'funding_arb', minFundingAprThreshold: 8, exitFundingAprThreshold: 0 },
    flatWithHighFunding.candles,
    flatWithHighFunding.fundingHistory,
  );
  assert.ok(result.kpis.netReturnPct > 0, 'positive funding must produce a positive net return');
  const linear = result.kpis.netReturnPct * (8760 / result.kpis.hoursSimulated);
  assert.ok(
    result.kpis.annualizedApy > linear,
    `compounded APY ${result.kpis.annualizedApy} should exceed linear ${linear}`,
  );
});
