import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCoinPnlBreakdown,
  buildCumulativeRealizedCurve,
  normalizeAccountFills,
  normalizeAccountFunding,
  normalizeAccountHistorySnapshot,
  normalizeAccountLedger,
  normalizePortfolioHistory,
} from './accountHistory';

test('normalizePortfolioHistory parses total and perp periods with drawdown and volume', () => {
  const rawPortfolio = [
    [
      'day',
      {
        vlm: '4567.44',
        accountValueHistory: [
          [1796090640010, '977.45'],
          [1796120640010, '979.10'],
          [1796184104738, '978.12'],
        ],
        pnlHistory: [
          [1796090640010, '0.0'],
          [1796120640010, '1.65'],
          [1796184104738, '0.67'],
        ],
      },
    ],
    [
      'perpAllTime',
      {
        vlm: '5814.39',
        accountValueHistory: [
          [1795467840018, '0.0'],
          [1796184104738, '72.65'],
        ],
        pnlHistory: [
          [1795467840018, '0.0'],
          [1796184104738, '3.1741'],
        ],
      },
    ],
  ];

  const parsed = normalizePortfolioHistory(rawPortfolio);
  assert.equal(parsed.total.day.points.length, 3);
  assert.equal(parsed.total.day.volumeUsd, 4567.44);
  assert.equal(parsed.total.day.startAccountValueUsd, 977.45);
  assert.equal(parsed.total.day.endAccountValueUsd, 978.12);
  assert.equal(parsed.total.day.accountChangeUsd, 0.67);
  assert.equal(parsed.total.day.latestPnlUsd, 0.67);
  assert.equal(parsed.total.day.maxDrawdownUsd, 0.98);

  assert.equal(parsed.perp.allTime.latestPnlUsd, 3.1741);
  assert.equal(parsed.perp.allTime.endAccountValueUsd, 72.65);
});

test('normalizeAccountFills, funding, ledger, cumulative curve, and per-coin breakdown aggregate accurately', () => {
  const fills = normalizeAccountFills([
    {
      coin: 'AVAX',
      px: '6.4623',
      sz: '2.5',
      side: 'A',
      time: 2000,
      dir: 'Close Long',
      closedPnl: '0.01325',
      fee: '0.002423',
      feeToken: 'USDC',
      crossed: false,
      oid: 101,
      tid: 1,
    },
    {
      coin: 'AVAX',
      px: '6.457',
      sz: '2.5',
      side: 'B',
      time: 1000,
      dir: 'Open Long',
      closedPnl: '0.0',
      fee: '0.002421',
      feeToken: 'USDC',
      crossed: false,
      oid: 100,
      tid: 2,
    },
    {
      coin: 'BTC',
      px: '60000',
      sz: '0.0005',
      side: 'A',
      time: 3000,
      dir: 'Close Long',
      closedPnl: '-0.02',
      fee: '0.0045',
      feeToken: 'USDC',
      crossed: true,
      oid: 102,
      tid: 3,
    },
  ]);

  // Sorted newest-first
  assert.equal(fills[0].coin, 'BTC');
  assert.equal(fills[0].isMaker, false);
  assert.equal(fills[1].isMaker, true);
  assert.equal(fills[1].isClosing, true);
  assert.equal(fills[2].isClosing, false);

  const funding = normalizeAccountFunding([
    {
      time: 2500,
      delta: { type: 'funding', coin: 'BTC', usdc: '0.15', szi: '-0.001', fundingRate: '0.0005' },
    },
    {
      time: 1500,
      delta: { type: 'funding', coin: 'SOL', usdc: '0.045', szi: '1.4', fundingRate: '-0.0004' },
    },
  ]);
  assert.equal(funding.length, 2);
  assert.equal(funding[0].coin, 'BTC');

  const ledger = normalizeAccountLedger([
    {
      time: 500,
      delta: { type: 'internalTransfer', usdc: '100.5', fee: '1.0' },
    },
    {
      time: 800,
      delta: { type: 'accountClassTransfer', usdc: '50', toPerp: true },
    },
  ]);
  assert.equal(ledger.length, 2);
  assert.match(ledger[0].summary, /Spot → Perp/);
  assert.match(ledger[1].summary, /站内转账/);

  const curve = buildCumulativeRealizedCurve(fills, funding);
  assert.equal(curve.length, 5);
  const last = curve[curve.length - 1];
  // closedPnl = 0.01325 - 0.02 = -0.00675; funding = 0.195; fees = 0.009344; net = 0.178906
  assert.ok(Math.abs(last.cumNetProfitUsd - 0.1789) < 0.001);

  const breakdown = buildCoinPnlBreakdown(fills, funding);
  assert.equal(breakdown[0].coin, 'BTC');
  assert.equal(breakdown[0].winRatePct, 0);
  const avaxRow = breakdown.find((r) => r.coin === 'AVAX');
  assert.ok(avaxRow);
  assert.equal(avaxRow.winRatePct, 100);

  const snapshot = normalizeAccountHistorySnapshot({
    configured: true,
    network: 'testnet',
    addressSource: 'watch',
    addressMasked: '0x3936...e181',
    rawPortfolio: [],
    rawFills: [],
    rawFunding: [],
    rawLedger: [],
    latencyMs: 120,
  });
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.stats.totalFillsCount, 0);
});
