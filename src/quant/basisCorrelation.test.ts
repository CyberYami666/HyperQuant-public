import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeBasisCorrelationMatrix,
  computePearsonCorrelation,
  CORRELATION_FACTOR_SPECS,
} from './basisCorrelation';
import { buildDeterministicAssetHistory } from './fallbackData';
import type { AssetHistoryResponse } from './types';

test('computePearsonCorrelation returns exact +1, -1, and 0 for canonical linear sequences', () => {
  assert.equal(computePearsonCorrelation([1, 2, 3, 4, 5], [2, 4, 6, 8, 10]), 1);
  assert.equal(computePearsonCorrelation([1, 2, 3, 4, 5], [10, 8, 6, 4, 2]), -1);
  assert.equal(computePearsonCorrelation([1, 1, 1, 1], [1, 2, 3, 4]), 0);
});

test('computeBasisCorrelationMatrix detects strong positive/negative basis-to-BTC-volatility correlation accurately', () => {
  const btc = buildDeterministicAssetHistory('BTC');
  const eth = buildDeterministicAssetHistory('ETH');

  // Craft synthetic coin A whose basis moves in lockstep (+1) with BTC 1h range volatility
  const coinA: AssetHistoryResponse = {
    ...buildDeterministicAssetHistory('SOL'),
    coin: 'SOL',
    fundingHistory: btc.candles.map((c) => {
      const rangePct = (c.high - c.low) / c.close;
      return {
        timestamp: c.timestamp,
        fundingRate: 0.00002,
        premium: rangePct * 0.12,
      };
    }),
  };

  // Craft synthetic coin B whose basis moves inversely (-1) with BTC 1h range volatility
  const coinB: AssetHistoryResponse = {
    ...buildDeterministicAssetHistory('HYPE'),
    coin: 'HYPE',
    fundingHistory: btc.candles.map((c) => {
      const rangePct = (c.high - c.low) / c.close;
      return {
        timestamp: c.timestamp,
        fundingRate: 0.00002,
        premium: -rangePct * 0.12,
      };
    }),
  };

  const report = computeBasisCorrelationMatrix(
    { BTC: btc, ETH: eth, SOL: coinA, HYPE: coinB },
    ['BTC', 'ETH', 'SOL', 'HYPE'],
  );

  assert.equal(report.coins.length, 4);
  assert.equal(report.factors.length, CORRELATION_FACTOR_SPECS.length);
  assert.equal(report.crossBasisMatrix.length, 4);
  assert.ok(report.sampleHours >= 100);

  const solRow = report.rows.find((r) => r.coin === 'SOL')!;
  const hypeRow = report.rows.find((r) => r.coin === 'HYPE')!;

  assert.ok(
    solRow.cells.btc_1h_vol.correlation > 0.98,
    `expected SOL vs BTC 1h vol ~ +1, got ${solRow.cells.btc_1h_vol.correlation}`,
  );
  assert.ok(
    hypeRow.cells.btc_1h_vol.correlation < -0.98,
    `expected HYPE vs BTC 1h vol ~ -1, got ${hypeRow.cells.btc_1h_vol.correlation}`,
  );

  // SOL and HYPE basis should be ~ -1 correlated in crossBasisMatrix
  const solIdx = report.coins.indexOf('SOL');
  const hypeIdx = report.coins.indexOf('HYPE');
  assert.ok(report.crossBasisMatrix[solIdx][hypeIdx].correlation < -0.98);
  assert.equal(report.crossBasisMatrix[solIdx][solIdx].correlation, 1);
  assert.ok(report.mostSensitive !== null);
  assert.ok(report.mostIndependent !== null);
});
