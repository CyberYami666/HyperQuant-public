import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BUILTIN_STRATEGY_PRESETS,
  deleteCustomPreset,
  findMatchingPresetId,
  parseStoredCustomPresets,
  suggestPresetName,
  upsertCustomPreset,
} from './strategyPresets';
import type { BacktestParams } from './types';

const SAMPLE_PARAMS: BacktestParams = {
  strategy: 'funding_arb',
  coin: 'HYPE',
  capitalUsd: 25000,
  feeTier: 'tier0',
  leverage: 1,
  usePostOnly: true,
  slippageBps: 1.5,
  fundingRateMode: 'historical_hourly',
  minFundingAprThreshold: 12,
  exitFundingAprThreshold: 2,
  hedgeRatio: 1.0,
  quoteSpreadBps: 4.5,
  inventorySkewGamma: 1.0,
  maxInventoryPct: 25,
  gridRangePct: 6,
  gridCount: 14,
};

test('upsertCustomPreset saves, overwrites case-insensitively, and round-trips via localStorage parser', () => {
  const { presets: firstList, saved: firstSaved } = upsertCustomPreset(
    [],
    '保守型-HYPE-自定义',
    SAMPLE_PARAMS,
    1000,
  );
  assert.equal(firstList.length, 1);
  assert.equal(firstSaved.name, '保守型-HYPE-自定义');

  // Overwrite same name with higher leverage
  const { presets: updatedList } = upsertCustomPreset(
    firstList,
    '保守型-HYPE-自定义',
    { ...SAMPLE_PARAMS, leverage: 3 },
    2000,
  );
  assert.equal(updatedList.length, 1);
  assert.equal(updatedList[0].params.leverage, 3);

  // Round-trip serialization
  const parsed = parseStoredCustomPresets(JSON.stringify(updatedList));
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].name, '保守型-HYPE-自定义');
  assert.equal(parsed[0].params.leverage, 3);

  // Malformed JSON returns empty array safely
  assert.deepEqual(parseStoredCustomPresets('{broken'), []);

  // Delete removes the entry
  const afterDelete = deleteCustomPreset(parsed, parsed[0].id);
  assert.equal(afterDelete.length, 0);
});

test('suggestPresetName and findMatchingPresetId recognize built-in presets accurately', () => {
  assert.equal(suggestPresetName({ ...SAMPLE_PARAMS, leverage: 1, coin: 'HYPE' }), '保守型-HYPE');
  assert.equal(suggestPresetName({ ...SAMPLE_PARAMS, leverage: 5, coin: 'BTC' }), '激进型-BTC');

  const matchedId = findMatchingPresetId(
    BUILTIN_STRATEGY_PRESETS,
    BUILTIN_STRATEGY_PRESETS[0].params,
  );
  assert.equal(matchedId, 'builtin-conservative-hype');

  const noMatch = findMatchingPresetId(BUILTIN_STRATEGY_PRESETS, {
    ...BUILTIN_STRATEGY_PRESETS[0].params,
    capitalUsd: 99999,
  });
  assert.equal(noMatch, null);
});
