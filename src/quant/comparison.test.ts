import test from 'node:test';
import assert from 'node:assert/strict';
import { computeParamDiffs, summarizeBacktestParams } from './comparison';
import type { BacktestParams } from './types';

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

test('computeParamDiffs identifies changed parameters cleanly', () => {
  const updated: BacktestParams = {
    ...BASE_PARAMS,
    feeTier: 'mm_rebate',
    leverage: 3,
    quoteSpreadBps: 6.0,
  };
  const diffs = computeParamDiffs(BASE_PARAMS, updated);
  assert.equal(diffs.length, 3);
  assert.deepEqual(
    diffs.map((d) => d.label),
    ['费率等级', '杠杆倍数', '报价点差'],
  );
  assert.ok(summarizeBacktestParams(updated).includes('返佣档'));
});
