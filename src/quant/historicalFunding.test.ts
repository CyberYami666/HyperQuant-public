import test from 'node:test';
import assert from 'node:assert/strict';
import { runStrategyBacktest } from './engine';
import {
  buildTheoreticalConstantFunding,
  matchHourlyFundingToCandles,
  summarizeTheoreticalVsHistorical,
} from './historicalFunding';
import type { BacktestParams, HourlyCandle, HourlyFundingPoint } from './types';

function makeHourlyCandles(startMs: number, count: number, price = 100): HourlyCandle[] {
  return Array.from({ length: count }, (_, i) => ({
    timestamp: startMs + i * 3_600_000,
    open: price,
    high: price * 1.003,
    low: price * 0.997,
    close: price,
    volume: 50000,
  }));
}

const BASE_ARB_PARAMS: BacktestParams = {
  strategy: 'funding_arb',
  coin: 'HYPE',
  capitalUsd: 25000,
  feeTier: 'tier0',
  leverage: 2,
  usePostOnly: true,
  slippageBps: 1.5,
  fundingRateMode: 'historical_hourly',
  minFundingAprThreshold: 5,
  exitFundingAprThreshold: -2,
  hedgeRatio: 1.0,
  quoteSpreadBps: 4.0,
  inventorySkewGamma: 0.8,
  maxInventoryPct: 30,
  gridRangePct: 8,
  gridCount: 16,
};

test('matchHourlyFundingToCandles aligns by exact UTC hour bucket and handles missing hours gracefully', () => {
  const startMs = 1794211200000;
  const candles = makeHourlyCandles(startMs, 10, 50);
  // Provide unsorted funding points and drop hour index 4 to test fallback & exact coverage
  const funding: HourlyFundingPoint[] = candles
    .filter((_, idx) => idx !== 4)
    .map((c, idx) => ({
      timestamp: c.timestamp + 120_000, // 2 mins into the same UTC hour bucket
      fundingRate: 0.00002 * (idx + 1),
      premium: 0.0001,
    }))
    .reverse();

  const aligned = matchHourlyFundingToCandles(candles, funding);
  assert.equal(aligned.totalHours, 10);
  assert.equal(aligned.matchedExactHours, 9);
  assert.equal(aligned.interpolatedHours, 1);
  assert.equal(aligned.matchCoveragePct, 90);
  assert.equal(aligned.exactMatchFlags[4], false);
  assert.equal(aligned.exactMatchFlags[0], true);
});

test('historical_hourly mode matches per-hour settlements and diverges accurately from static theoretical_estimate', () => {
  const startMs = 1794211200000;
  const candles = makeHourlyCandles(startMs, 48, 25);
  // First 36 hours have mild 10% APR funding; last 12 hours spike to 60% APR (so naive static latest-rate estimate overestimates)
  const funding: HourlyFundingPoint[] = candles.map((c, idx) => ({
    timestamp: c.timestamp,
    fundingRate: idx < 36 ? 0.1 / 8760 : 0.6 / 8760,
    premium: 0.0002,
  }));

  const histResult = runStrategyBacktest(
    { ...BASE_ARB_PARAMS, fundingRateMode: 'historical_hourly' },
    candles,
    funding,
  );
  const theoResult = runStrategyBacktest(
    { ...BASE_ARB_PARAMS, fundingRateMode: 'theoretical_estimate' },
    candles,
    funding,
  );

  assert.equal(histResult.kpis.fundingRateMode, 'historical_hourly');
  assert.equal(histResult.kpis.matchedFundingHours, 48);
  assert.equal(histResult.kpis.fundingMatchCoveragePct, 100);
  assert.equal(theoResult.kpis.fundingRateMode, 'theoretical_estimate');
  assert.ok(
    theoResult.kpis.totalFundingUsd > histResult.kpis.totalFundingUsd,
    'Static 60% APR extrapolation should exceed mixed 10%/60% historical hourly settlements',
  );

  const aligned = matchHourlyFundingToCandles(candles, funding);
  const theoAnchor = buildTheoreticalConstantFunding(aligned.fundingPoints).anchorAprPct;
  const cmp = summarizeTheoreticalVsHistorical(
    histResult,
    theoResult,
    theoAnchor,
    aligned.annualizedMeanFundingApr,
  );
  assert.equal(cmp.biasDirection, 'overestimated');
  assert.ok(cmp.fundingDiffUsd < 0);
});
