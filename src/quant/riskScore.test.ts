import test from 'node:test';
import assert from 'node:assert/strict';
import { computeHistoricalVolatility, evaluateStrategyRobustness } from './riskScore';
import type { BacktestParams, HourlyCandle } from './types';

function makeCandles(stepReturn: number, count = 72): HourlyCandle[] {
  const candles: HourlyCandle[] = [];
  let price = 100;
  const start = 1_700_000_000_000;
  for (let i = 0; i < count; i++) {
    const dir = i % 2 === 0 ? 1 : -1;
    const open = price;
    const close = open * (1 + dir * stepReturn);
    const high = Math.max(open, close) * (1 + stepReturn * 0.4);
    const low = Math.min(open, close) * (1 - stepReturn * 0.4);
    candles.push({
      timestamp: start + i * 3_600_000,
      open,
      high,
      low,
      close,
      volume: 100_000,
    });
    price = close;
  }
  return candles;
}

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
  inventorySkewGamma: 0.8,
  maxInventoryPct: 35,
  gridRangePct: 8,
  gridCount: 16,
};

test('evaluateStrategyRobustness scores monotonically with leverage, maxInventoryPct, and historical volatility', () => {
  const calmCandles = makeCandles(0.004);
  const volatileCandles = makeCandles(0.022);

  const calmVol = computeHistoricalVolatility(calmCandles);
  const highVol = computeHistoricalVolatility(volatileCandles);
  assert.ok(highVol.annualizedVolPct > calmVol.annualizedVolPct * 3);

  const conservative = evaluateStrategyRobustness(
    { ...BASE_PARAMS, leverage: 1, maxInventoryPct: 20 },
    calmCandles,
  );
  const highLev = evaluateStrategyRobustness(
    { ...BASE_PARAMS, leverage: 5, maxInventoryPct: 20 },
    calmCandles,
  );
  const highInv = evaluateStrategyRobustness(
    { ...BASE_PARAMS, leverage: 2, maxInventoryPct: 65 },
    calmCandles,
  );
  const highVolReport = evaluateStrategyRobustness(
    { ...BASE_PARAMS, leverage: 2, maxInventoryPct: 35 },
    volatileCandles,
  );

  assert.ok(conservative.robustnessScore >= 0 && conservative.robustnessScore <= 100);
  assert.ok(conservative.robustnessScore > highLev.robustnessScore, 'Higher leverage should lower robustness score');
  assert.ok(conservative.robustnessScore > highInv.robustnessScore, 'Higher maxInventoryPct should lower robustness score');
  assert.ok(
    evaluateStrategyRobustness(BASE_PARAMS, calmCandles).robustnessScore > highVolReport.robustnessScore,
    'Higher historical volatility should lower robustness score',
  );
});

test('evaluateStrategyRobustness produces positive score-lifting parameter recommendations', () => {
  const riskyParams: BacktestParams = {
    ...BASE_PARAMS,
    leverage: 4,
    maxInventoryPct: 55,
    usePostOnly: false,
  };
  const candles = makeCandles(0.012);
  const report = evaluateStrategyRobustness(riskyParams, candles);

  assert.ok(report.recommendations.length >= 2);
  for (const rec of report.recommendations) {
    assert.ok(rec.scoreGain > 0);
    const after = evaluateStrategyRobustness({ ...riskyParams, ...rec.patch }, candles);
    assert.equal(after.robustnessScore, rec.projectedScore);
    assert.ok(after.robustnessScore > report.robustnessScore);
  }
});
