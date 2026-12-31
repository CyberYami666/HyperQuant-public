import assert from 'node:assert/strict';
import test from 'node:test';
import { buildDeterministicAssetHistory } from './fallbackData';
import {
  analyzeOrderBookDepthAndSlippage,
  computeHistoricalVolumeProfile,
  ORDER_SIZE_TIERS,
} from './orderBookDepth';

test('analyzeOrderBookDepthAndSlippage builds monotonic cumulative depth and ordered slippage bands', () => {
  const asset = buildDeterministicAssetHistory('HYPE');
  const analysis = analyzeOrderBookDepthAndSlippage(asset.orderBook, asset.candles, 'both');

  assert.equal(analysis.coin, 'HYPE');
  assert.ok(analysis.bidDepth.length >= 5);
  assert.ok(analysis.askDepth.length >= 5);
  assert.equal(analysis.slippageTiers.length, ORDER_SIZE_TIERS.length);

  // Cumulative depth must be strictly non-decreasing outward from midPx
  for (let i = 1; i < analysis.bidDepth.length; i++) {
    assert.ok(analysis.bidDepth[i].cumulativeUsd >= analysis.bidDepth[i - 1].cumulativeUsd);
    assert.ok(analysis.bidDepth[i].distanceBps <= analysis.bidDepth[i - 1].distanceBps);
  }
  for (let i = 1; i < analysis.askDepth.length; i++) {
    assert.ok(analysis.askDepth[i].cumulativeUsd >= analysis.askDepth[i - 1].cumulativeUsd);
    assert.ok(analysis.askDepth[i].distanceBps >= analysis.askDepth[i - 1].distanceBps);
  }

  // Slippage bands must be ordered (min <= expected <= max) and monotonically non-decreasing across order tiers
  for (let i = 0; i < analysis.slippageTiers.length; i++) {
    const t = analysis.slippageTiers[i];
    assert.ok(t.minSlippageBps <= t.expectedSlippageBps, `tier ${t.label} min <= expected`);
    assert.ok(t.expectedSlippageBps <= t.maxSlippageBps, `tier ${t.label} expected <= max`);
    assert.ok(t.expectedCostUsd > 0);
    if (i > 0) {
      assert.ok(
        t.expectedSlippageBps >= analysis.slippageTiers[i - 1].expectedSlippageBps,
        `tier ${t.label} expected slippage >= previous tier`,
      );
    }
  }
});

test('higher historical volume dispersion widens slippage fluctuation range between deep and thin sessions', () => {
  const asset = buildDeterministicAssetHistory('BTC');
  const calmCandles = asset.candles.map((c) => ({
    ...c,
    volume: 100,
    high: c.close * 1.003,
    low: c.close * 0.997,
  }));
  const erraticCandles = asset.candles.map((c, idx) => ({
    ...c,
    volume: idx % 3 === 0 ? 15 : idx % 3 === 1 ? 100 : 280,
    high: c.close * (idx % 4 === 0 ? 1.028 : 1.006),
    low: c.close * (idx % 4 === 0 ? 0.972 : 0.994),
  }));

  const calmAnalysis = analyzeOrderBookDepthAndSlippage(asset.orderBook, calmCandles, 'buy');
  const erraticAnalysis = analyzeOrderBookDepthAndSlippage(asset.orderBook, erraticCandles, 'buy');

  const calm1M = calmAnalysis.slippageTiers[calmAnalysis.slippageTiers.length - 1];
  const erratic1M = erraticAnalysis.slippageTiers[erraticAnalysis.slippageTiers.length - 1];

  const calmSpread = calm1M.maxSlippageBps - calm1M.minSlippageBps;
  const erraticSpread = erratic1M.maxSlippageBps - erratic1M.minSlippageBps;
  assert.ok(
    erraticSpread > calmSpread,
    `expected erratic volume/volatility range (${erraticSpread}) > calm range (${calmSpread})`,
  );
});

test('computeHistoricalVolumeProfile handles empty candles safely using fallback 24h volume', () => {
  const profile = computeHistoricalVolumeProfile([], 24_000_000);
  assert.equal(profile.hoursSampled, 0);
  assert.equal(profile.avgHourlyVolumeUsd, 1_000_000);
  assert.ok(profile.deepSessionDepthScale > 1);
  assert.ok(profile.thinSessionDepthScale < 1);
});
