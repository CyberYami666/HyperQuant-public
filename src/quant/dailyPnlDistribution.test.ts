import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeDailyPnlDistribution,
  extractDailyPnlSamples,
  normalCdf,
} from './dailyPnlDistribution';
import type { BacktestPoint } from './types';

function makeHourlySeries(dailyDeltasUsd: number[], initialCap = 25000): BacktestPoint[] {
  const points: BacktestPoint[] = [];
  let eq = initialCap;
  let hourIdx = 0;

  for (const dayDelta of dailyDeltasUsd) {
    const perHour = dayDelta / 24;
    for (let h = 0; h < 24; h++) {
      eq += perHour;
      points.push({
        timestamp: 1_730_000_000_000 + hourIdx * 3_600_000,
        price: 100,
        fundingRate: 0.00001,
        equityUsd: Number(eq.toFixed(2)),
        drawdownPct: 0,
        hourlyPnlUsd: Number(perHour.toFixed(2)),
        cumFundingUsd: 0,
        cumSpreadUsd: 0,
        cumFeesUsd: 0,
        cumSlippageUsd: 0,
      });
      hourIdx += 1;
    }
  }
  return points;
}

test('normalCdf matches standard Gaussian quantiles accurately', () => {
  assert.ok(Math.abs(normalCdf(0, 0, 1) - 0.5) < 1e-5);
  assert.ok(Math.abs(normalCdf(1.96, 0, 1) - 0.975) < 1e-3);
  assert.ok(Math.abs(normalCdf(-1.64485, 0, 1) - 0.05) < 1e-3);
});

test('analyzeDailyPnlDistribution detects fat-tail left-skew crashes vs normal expectation', () => {
  // 13 calm positive days + 1 extreme black-swan crash day => strong negative skew & high excess kurtosis
  const calmWithCrash = [
    40, 45, 38, 42, 44, 39, 41, 43, 37, 46, 40, 42, 41, -1850,
  ];
  const points = makeHourlySeries(calmWithCrash, 25000);

  const rolling = analyzeDailyPnlDistribution(points, 25000, 'rolling_24h');
  assert.equal(rolling.sampleCount, points.length - 23);
  assert.ok(rolling.skewness < -0.8, `Expected strong negative skew, got ${rolling.skewness}`);
  assert.ok(rolling.excessKurtosis > 1.5, `Expected leptokurtic fat tail, got ${rolling.excessKurtosis}`);
  assert.equal(rolling.fatTailLevel, 'elevated');
  assert.equal(
    rolling.bins.reduce((sum, b) => sum + b.count, 0),
    rolling.sampleCount,
  );

  const calendar = extractDailyPnlSamples(points, 25000, 'calendar_day');
  assert.equal(calendar.length, 14);
  assert.ok(calendar[13].pnlUsd < -1800);
});

test('analyzeDailyPnlDistribution handles empty series safely', () => {
  const empty = analyzeDailyPnlDistribution([], 25000, 'rolling_24h');
  assert.equal(empty.sampleCount, 0);
  assert.equal(empty.bins.length, 0);
  assert.equal(empty.normalCurvePoints.length, 0);
});
