import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeterministicAssetHistory } from './fallbackData';
import {
  getSensitivityParamOptions,
  resolveDefaultSensitivityParam,
  runSensitivityAnalysis,
} from './sensitivity';
import type { BacktestParams } from './types';

const GRID_PARAMS: BacktestParams = {
  strategy: 'neutral_grid',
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

test('getSensitivityParamOptions prioritizes strategy-specific primary parameter', () => {
  const stdGridOpts = getSensitivityParamOptions('neutral_grid');
  assert.equal(stdGridOpts[0].key, 'gridRangePct');
  assert.equal(resolveDefaultSensitivityParam(GRID_PARAMS), 'gridRangePct');
});

test('runSensitivityAnalysis sweeps parameter values, tracks Sharpe curve, and highlights optimal range', () => {
  const history = buildDeterministicAssetHistory('HYPE');
  const analysis = runSensitivityAnalysis(GRID_PARAMS, 'gridRangePct', history.candles, history.fundingHistory);

  assert.ok(analysis.points.length >= 12);
  assert.ok(analysis.points.some((p) => p.isCurrent && p.value === 8));
  assert.ok(
    analysis.points.every((p, i) => i === 0 || p.value > analysis.points[i - 1].value),
    'Swept parameter values must be strictly sorted ascending',
  );
  assert.ok(
    analysis.points.every((p) => p.sharpeRatio <= analysis.bestPoint.sharpeRatio),
    'bestPoint must have maximum Sharpe ratio',
  );
  assert.ok(analysis.optimalRangeLabel !== null, 'Should identify an optimal range on viable grid sweep');
});
