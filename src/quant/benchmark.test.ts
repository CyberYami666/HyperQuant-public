import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignBenchmarkToStrategy,
  parseUploadedBenchmarkSeries,
} from './benchmark';
import type { BacktestPoint } from './types';

function buildStrategyPoints(equities: number[], startTs = 1_700_000_000_000): BacktestPoint[] {
  return equities.map((eq, i) => ({
    timestamp: startTs + i * 3_600_000,
    price: 20 + i * 0.1,
    fundingRate: 0.0001,
    equityUsd: eq,
    drawdownPct: 0,
    hourlyPnlUsd: i === 0 ? 0 : eq - equities[i - 1],
    cumFundingUsd: i * 10,
    cumSpreadUsd: 0,
    cumFeesUsd: 15,
    cumSlippageUsd: 5,
  }));
}

test('alignBenchmarkToStrategy computes fee-adjusted Alpha excess return accurately', () => {
  // Strategy starts at 10,000 and ends at 10,500 (+5.00% net after fees)
  const stratPts = buildStrategyPoints([10000, 10100, 10250, 10350, 10500]);
  // Benchmark (e.g. BTC spot HODL) rises from 50,000 to 51,000 (+2.00%)
  const benchPts = [
    { timestamp: stratPts[0].timestamp, price: 50000 },
    { timestamp: stratPts[1].timestamp, price: 50500 },
    { timestamp: stratPts[2].timestamp, price: 49500 },
    { timestamp: stratPts[3].timestamp, price: 50250 },
    { timestamp: stratPts[4].timestamp, price: 51000 },
  ];

  const comparison = alignBenchmarkToStrategy(stratPts, 10000, benchPts, 'BTC 现货持有 (HODL)');
  assert.ok(comparison);
  assert.equal(comparison.strategyNetReturnPct, 5);
  assert.equal(comparison.benchmarkReturnPct, 2);
  assert.equal(comparison.totalAlphaPct, 3);
  assert.equal(comparison.totalAlphaUsd, 300);
  assert.ok(comparison.benchmarkMaxDrawdownPct > 1.9);
  assert.equal(comparison.points.length, stratPts.length);
  assert.equal(comparison.points[0].benchmarkEquityUsd, 10000);
  assert.equal(comparison.points[4].benchmarkEquityUsd, 10200);
  assert.equal(comparison.points[4].alphaExcessReturnPct, 3);
});

test('parseUploadedBenchmarkSeries parses CSV with headers, JSON arrays, and rejects invalid input', () => {
  const csv = `timestamp,close\n2026-11-01T00:00:00Z,68000\n2026-11-01T01:00:00Z,68680\n2026-11-01T02:00:00Z,69020`;
  const parsedCsv = parseUploadedBenchmarkSeries(csv, 'btc_spot.csv');
  assert.equal(parsedCsv.label, 'btc_spot (自定义基准)');
  assert.equal(parsedCsv.points.length, 3);
  assert.equal(parsedCsv.points[0].price, 68000);
  assert.equal(parsedCsv.points[2].price, 69020);
  assert.ok(typeof parsedCsv.points[0].timestamp === 'number');

  const json = JSON.stringify([3200, 3250, 3180, 3310]);
  const parsedJson = parseUploadedBenchmarkSeries(json, 'eth_nav.json');
  assert.equal(parsedJson.points.length, 4);
  assert.equal(parsedJson.points[3].price, 3310);

  assert.throws(() => parseUploadedBenchmarkSeries('invalid,only_header', 'bad.csv'));
  assert.throws(() => parseUploadedBenchmarkSeries('{not valid json', 'broken.json'));
});
