import test from 'node:test';
import assert from 'node:assert/strict';
import { formatHyperliquidPrice } from './testnetProbe';

test('formatHyperliquidPrice never strips zeros that belong to the integer part', () => {
  // Regression: when szDecimals >= 6 the max-decimals rule yields 0 decimals, and the old
  // trailing-zero regex turned "3500" into "35" (a 100x price error).
  // Per Hyperliquid's rule the value itself must still round to 0 decimals here.
  assert.equal(formatHyperliquidPrice(3500.4, 6), '3500');
  assert.equal(formatHyperliquidPrice(100.4, 6), '100');
  assert.equal(formatHyperliquidPrice(100, 6), '100');
  assert.equal(formatHyperliquidPrice(2.5, 8, true), '3');
  // 5 significant figures: a 6-digit integer part has no room for decimals.
  assert.equal(formatHyperliquidPrice(120000.5, 5), '120000');
  assert.equal(formatHyperliquidPrice(1234.56, 4), '1234.6');
});

test('formatHyperliquidPrice keeps its documented precision rules', () => {
  assert.equal(formatHyperliquidPrice(0.123456, 0), '0.12346');
  assert.equal(formatHyperliquidPrice(1674.11, 4), '1674.1');
  assert.equal(formatHyperliquidPrice(3500.4, 0), '3500.4');
  assert.equal(formatHyperliquidPrice(0, 2), '0');
  assert.equal(formatHyperliquidPrice(Number.NaN, 2), '0');
});
