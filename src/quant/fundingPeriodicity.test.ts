import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeFundingPeriodicity } from './fundingPeriodicity';
import { buildDeterministicAssetHistory } from './fallbackData';
import type { HourlyFundingPoint } from './types';

test('analyzeFundingPeriodicity computes 12h moving average, positive streak, and peak UTC session', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const report = analyzeFundingPeriodicity(history.fundingHistory);

  assert.equal(report.points.length, history.fundingHistory.length);
  assert.equal(report.buckets.length, 6);
  assert.ok(report.peakBucket !== null);
  assert.ok(report.peakBucket.isPeakWindow);
  assert.ok(report.peakAprPct >= report.avgAprPct);
  assert.ok(report.avgAprPct >= report.troughAprPct);
  assert.ok(report.longestPositiveStreakHours > 0);
});

test('analyzeFundingPeriodicity identifies cyclical intraday peak session accurately', () => {
  const baseUtcMidnight = Date.UTC(2026, 10, 10, 0, 0, 0);
  const synthetic: HourlyFundingPoint[] = [];
  for (let h = 0; h < 48; h++) {
    const hourOfDay = h % 24;
    // Strong funding surge during 12-16 UTC, low during 00-04 UTC
    const rate = hourOfDay >= 12 && hourOfDay < 16 ? 0.00008 : 0.00001;
    synthetic.push({
      timestamp: baseUtcMidnight + h * 3600_000,
      fundingRate: rate,
      premium: rate * 0.8,
    });
  }

  const report = analyzeFundingPeriodicity(synthetic);
  assert.equal(report.peakBucket?.id, '12-16');
  assert.equal(report.positiveSharePct, 100);
  assert.equal(report.longestPositiveStreakHours, 48);
  assert.ok(report.cycleAmplitudeAprPct > 50);
});

test('analyzeFundingPeriodicity handles empty array gracefully', () => {
  const empty = analyzeFundingPeriodicity([]);
  assert.equal(empty.points.length, 0);
  assert.equal(empty.peakBucket, null);
  assert.equal(empty.positiveSharePct, 0);
});
