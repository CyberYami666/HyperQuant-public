import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFundingHistory } from './fundingDistribution';
import type { BacktestPoint } from './types';

function makePoint(hourIndex: number, fundingAprPct: number): BacktestPoint {
  const fundingRate = fundingAprPct / (24 * 365 * 100);
  return {
    timestamp: 1_730_000_000_000 + hourIndex * 3_600_000,
    price: 100,
    fundingRate,
    equityUsd: 25000 + hourIndex * 10,
    drawdownPct: 0.2,
    hourlyPnlUsd: 10,
    cumFundingUsd: hourIndex * 5,
    cumSpreadUsd: 0,
    cumFeesUsd: 1,
    cumSlippageUsd: 0.5,
  };
}

test('analyzeFundingHistory classifies regimes, detects strongest capture window, and builds distribution bins', () => {
  // 10h sample: 2 negative, 2 low positive, 4 capturable (>= 10%), 1 low positive, 1 capturable
  const aprs = [-8, -2, 4, 8, 14, 22, 30, 16, 6, 12];
  const points = aprs.map((apr, idx) => makePoint(idx, apr));

  const res = analyzeFundingHistory(points, 10, 0);

  assert.equal(res.totalHours, 10);
  assert.equal(res.negativeHours, 2);
  assert.equal(res.positiveHours, 8);
  assert.equal(res.positiveSharePct, 80);
  assert.equal(res.captureHours, 5);
  assert.equal(res.captureSharePct, 50);
  assert.equal(res.minApr, -8);
  assert.equal(res.maxApr, 30);
  assert.ok(res.stdDevApr > 0, 'stdDevApr should capture volatility');

  // Capture windows: [4..7] (4h) and [9..9] (1h)
  assert.equal(res.captureWindows.length, 2);
  assert.ok(res.bestWindow !== null);
  assert.equal(res.bestWindow!.hours, 4);
  assert.equal(res.bestWindow!.startIndex, 4);
  assert.equal(res.bestWindow!.endIndex, 7);
  assert.equal(res.bestWindow!.peakApr, 30);

  // Histogram bins should sum to 100% of points
  const totalBinCount = res.distributionBins.reduce((sum, b) => sum + b.count, 0);
  assert.equal(totalBinCount, 10);
  assert.ok(res.distributionBins.some((b) => b.tone === 'negative'));
  assert.ok(res.distributionBins.some((b) => b.tone === 'capture'));
});

test('analyzeFundingHistory handles empty input and all-negative regimes gracefully', () => {
  const empty = analyzeFundingHistory([], 10);
  assert.equal(empty.totalHours, 0);
  assert.equal(empty.bestWindow, null);
  assert.equal(empty.distributionBins.length, 0);

  const allNeg = analyzeFundingHistory([makePoint(0, -12), makePoint(1, -5)], 10);
  assert.equal(allNeg.captureHours, 0);
  assert.equal(allNeg.bestWindow, null);
  assert.equal(allNeg.positiveSharePct, 0);
  assert.equal(allNeg.negativeHours, 2);
  assert.equal(
    allNeg.distributionBins.reduce((sum, b) => sum + b.count, 0),
    2,
  );
});
