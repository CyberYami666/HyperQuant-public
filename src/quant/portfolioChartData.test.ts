import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPortfolioChartSeries,
  computeAxisDomain,
  formatCompactUsdAxis,
} from './portfolioChartData';
import type { CumulativeRealizedPoint, PortfolioPeriodSummary } from './accountHistory';

const SAMPLE_PERIOD: PortfolioPeriodSummary = {
  timeframe: 'day',
  scope: 'total',
  volumeUsd: 4567.44,
  startAccountValueUsd: 977.45,
  endAccountValueUsd: 978.12,
  accountChangeUsd: 0.67,
  latestPnlUsd: 0.6655,
  minAccountValueUsd: 976.8,
  maxAccountValueUsd: 979.1,
  maxDrawdownUsd: 0.45,
  points: [
    { timestamp: 1_764_600_000_000, accountValueUsd: 977.45, pnlUsd: 0 },
    { timestamp: 1_764_603_600_000, accountValueUsd: 976.8, pnlUsd: -0.65 },
    { timestamp: 1_764_607_200_000, accountValueUsd: 978.12, pnlUsd: 0.6655 },
  ],
};

test('buildPortfolioChartSeries builds combined dual-axis data with zero-crossing detection', () => {
  const result = buildPortfolioChartSeries({
    mode: 'combined',
    period: SAMPLE_PERIOD,
    realizedCurve: [],
  });

  assert.equal(result.data.length, 3);
  assert.equal(result.data[0].netValueUsd, 977.45);
  assert.equal(result.data[1].pnlUsd, -0.65);
  assert.equal(result.data[2].pnlUsd, 0.6655);
  assert.equal(result.hasZeroCrossPnl, true);
  assert.equal(result.isLatestPnlNegative, false);
  assert.equal(result.isNetValueDown, false);
  assert.ok(result.netValueDomain[0] < 976.8);
  assert.ok(result.netValueDomain[1] > 978.12);
});

test('buildPortfolioChartSeries appends newer live account snapshot cleanly', () => {
  const result = buildPortfolioChartSeries({
    mode: 'combined',
    period: SAMPLE_PERIOD,
    realizedCurve: [],
    liveSnapshot: {
      timestamp: 1_764_607_200_000 + 120_000,
      netValueUsd: 979.5,
    },
  });

  assert.equal(result.data.length, 4);
  assert.equal(result.data[3].netValueUsd, 979.5);
  // Inferred delta: 0.6655 + (979.5 - 978.12) = 2.0455
  assert.equal(result.data[3].pnlUsd, 2.0455);
});

test('buildPortfolioChartSeries builds realized cumulative profit curve with trade/funding/fee fields', () => {
  const realized: CumulativeRealizedPoint[] = [
    {
      timestamp: 1_764_500_000_000,
      cumTradePnlUsd: 0.5,
      cumFundingUsd: 0.1,
      cumFeesUsd: 0.05,
      cumNetProfitUsd: 0.55,
      eventKind: 'fill',
      coin: 'AVAX',
    },
    {
      timestamp: 1_764_700_000_000,
      cumTradePnlUsd: 1.2,
      cumFundingUsd: 0.35,
      cumFeesUsd: 0.12,
      cumNetProfitUsd: 1.43,
      eventKind: 'funding',
      coin: 'SOL',
    },
  ];

  const result = buildPortfolioChartSeries({
    mode: 'realized',
    period: SAMPLE_PERIOD,
    realizedCurve: realized,
  });

  assert.equal(result.data.length, 2);
  assert.equal(result.showDate, true);
  assert.equal(result.data[1].pnlUsd, 1.43);
  assert.equal(result.data[1].cumFundingUsd, 0.35);
  assert.equal(result.data[1].eventLabel, 'SOL · 资金费');
});

test('computeAxisDomain and formatCompactUsdAxis produce uniform padded ticks', () => {
  const [lo, hi] = computeAxisDomain([100, 100]);
  assert.ok(lo < 100 && hi > 100);

  assert.equal(formatCompactUsdAxis(978.42, { signed: false, domainSpan: 12 }), '$978.42');
  assert.equal(formatCompactUsdAxis(-0.898, { signed: true, domainSpan: 8 }), '-$0.90');
  assert.equal(formatCompactUsdAxis(15_400, { signed: false, domainSpan: 5000 }), '$15.4k');
});
