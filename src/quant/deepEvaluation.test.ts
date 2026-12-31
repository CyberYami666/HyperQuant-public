import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeterministicAssetHistory } from './fallbackData';
import { runDeepOpportunityEvaluation } from './deepEvaluation';

test('runDeepOpportunityEvaluation evaluates all 3 strategies and returns structured verdict + params', () => {
  const history = {
    ...buildDeterministicAssetHistory('HYPE'),
    source: 'hyperliquid_testnet' as const,
  };
  const report = runDeepOpportunityEvaluation({
    assetHistory: history,
    capitalUsd: 25_000,
    leverage: 2,
  });

  assert.equal(report.coin, 'HYPE');
  assert.equal(report.strategyRows.length, 3);
  assert.ok(report.robustnessScore >= 0 && report.robustnessScore <= 100);
  assert.equal(report.recommendedParams.coin, 'HYPE');
  assert.equal(report.recommendedParams.strategy, report.recommendedStrategy);
  assert.ok(['recommended', 'caution', 'avoid'].includes(report.verdict));
});

test('runDeepOpportunityEvaluation flags snapshot_fallback data and downgrades verdict away from recommended', () => {
  const fallbackHistory = buildDeterministicAssetHistory('ETH');
  assert.equal(fallbackHistory.source, 'snapshot_fallback');

  const report = runDeepOpportunityEvaluation({
    assetHistory: fallbackHistory,
    capitalUsd: 25_000,
    leverage: 2,
  });

  assert.equal(report.verdict, 'avoid');
  assert.equal(report.recommendedAction, 'watch_only');
  assert.ok(report.riskFlags.some((f) => f.includes('离线合成快照')));
  assert.match(report.verdictSummary, /离线合成快照/);
  assert.doesNotMatch(report.verdictSummary, /风险收益比不理想/);
});

test('runDeepOpportunityEvaluation guards NaN inputs safely', () => {
  const history = {
    ...buildDeterministicAssetHistory('BTC'),
    source: 'hyperliquid_mainnet' as const,
  };
  const report = runDeepOpportunityEvaluation({
    assetHistory: history,
    capitalUsd: Number.NaN,
    leverage: Number.NaN,
  });
  assert.equal(report.capitalUsd, 25_000);
  assert.equal(report.leverage, 2);
});
