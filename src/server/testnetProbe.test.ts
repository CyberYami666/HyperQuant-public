import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTestnetProbeMarket, formatHyperliquidPrice } from './testnetProbe';

test('formatHyperliquidPrice obeys 5-sig-fig and max decimal rules without scientific notation', () => {
  // BTC: szDecimals=5 -> max 1 decimal place
  assert.equal(formatHyperliquidPrice(62759.4, 5, false), '62759');
  assert.equal(formatHyperliquidPrice(123456, 5, false), '123456');
  assert.equal(formatHyperliquidPrice(105432.6, 5, false), '105430');

  // ETH: szDecimals=4 -> max 2 decimal places
  assert.equal(formatHyperliquidPrice(1756.789, 4, false), '1756.8');

  // Low-priced token with szDecimals=0 -> max 6 decimals (5 sig figs within 6 decimals)
  assert.equal(formatHyperliquidPrice(0.0081234, 0, false), '0.008123');
  assert.equal(formatHyperliquidPrice(0.00812345, 0, false), '0.008124');
});

test('buildTestnetProbeMarket resolves @index spot pairs, flags illiquid spot, and validates precision', () => {
  const report = buildTestnetProbeMarket({
    coin: 'ETH',
    perpMeta: {
      universe: [
        { name: 'SOL', szDecimals: 2, maxLeverage: 10 },
        { name: 'ETH', szDecimals: 4, maxLeverage: 25 },
      ],
    },
    perpCtxs: [
      { markPx: '73.4', funding: '0.0000125', dayNtlVlm: '380000' },
      { markPx: '1756.8', funding: '0.00002', dayNtlVlm: '842000' },
    ],
    spotMeta: {
      tokens: [
        { name: 'USDC', index: 0, szDecimals: 8 },
        { name: 'UETH', index: 110, szDecimals: 4 },
      ],
      universe: [{ tokens: [110, 0], name: '@1137', index: 1137 }],
    },
    spotCtxs: [{ midPx: '0.00102', dayNtlVlm: '0' }],
    bookRaw: {
      levels: [[{ px: '1756.7', sz: '2' }], [{ px: '1757.6', sz: '2' }]],
    },
    fundingRaw: [{ time: 1, fundingRate: '0.00002', premium: '0' }],
  });

  assert.equal(report.perpFound, true);
  assert.equal(report.assetIndex, 1);
  assert.equal(report.spotPairDisplay, 'UETH/USDC');
  assert.equal(report.spotApiName, '@1137');
  assert.equal(report.spotAssetId, 11137);
  assert.equal(report.spotBookOk, false);
  assert.equal(report.status, 'perp_only_or_spot_illiquid');
  assert.ok(report.samplePerpLimitPx);
  assert.ok(report.diagnostics.some((d) => d.includes('@1137')));
});
