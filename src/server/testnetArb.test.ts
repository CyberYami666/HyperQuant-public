import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSafeAloSpreadQuotes,
  rankTestnetArbitrageOpportunities,
  summarizeArbitragePerformance,
} from './testnetArb';

test('buildSafeAloSpreadQuotes never crosses bestAsk or bestBid and clears 3 bps maker fees', () => {
  const q = buildSafeAloSpreadQuotes({
    bestBid: 1741.3,
    bestAsk: 1742.2,
    markPx: 1741.5,
    oraclePx: 1728.8,
    szDecimals: 4,
    targetNotionalUsd: 25,
    targetGrossSpreadBps: 10,
    oracleBasisBps: 73,
  });
  assert.ok(q);
  assert.ok(Number(q.quoteBidPx) < 1742.2);
  assert.ok(Number(q.quoteAskPx) > 1741.3);
  assert.ok(q.quoteNotionalUsd >= 15);
  assert.ok(q.netCaptureAfterMakerFeesBps > 0);
  assert.ok(q.expectedProfitPerCycleUsd > 0);
});

test('buildSafeAloSpreadQuotes handles exact integer mid prices without collapsing tick size to 1', () => {
  const q = buildSafeAloSpreadQuotes({
    bestBid: 1740,
    bestAsk: 1741,
    markPx: 1740,
    oraclePx: 1740,
    szDecimals: 4,
    targetNotionalUsd: 25,
    targetGrossSpreadBps: 9,
    oracleBasisBps: 0,
  });
  assert.ok(q);
  assert.ok(Number(q.quoteBidPx) < 1741);
  assert.ok(Number(q.quoteAskPx) > 1740);
  assert.ok(q.grossCaptureBps >= 5 && q.grossCaptureBps < 20);
});

test('rankTestnetArbitrageOpportunities flags illiquid Spot and ranks liquid Perp basis+maker opportunities highest', () => {
  const ranked = rankTestnetArbitrageOpportunities(
    [
      {
        coin: 'BTC',
        assetIndex: 3,
        szDecimals: 5,
        maxLeverage: 40,
        markPx: 62626,
        oraclePx: 61635.5,
        fundingHourly: 0.0000125,
        dayNtlVlmUsd: 1_378_359,
        openInterestUsd: 3_575_000,
        bestBid: 62602,
        bestAsk: 62610,
        spotPairDisplay: 'BTC/USDC',
        spotDayNtlVlmUsd: 0,
        spotMidPx: 1,
      },
      {
        coin: 'ETH',
        assetIndex: 4,
        szDecimals: 4,
        maxLeverage: 25,
        markPx: 1741.3,
        oraclePx: 1728.84,
        fundingHourly: 0.0000125,
        dayNtlVlmUsd: 865_196,
        openInterestUsd: 1_165_000,
        bestBid: 1741.3,
        bestAsk: 1742.2,
        spotPairDisplay: 'UETH/USDC',
        spotDayNtlVlmUsd: 0,
        spotMidPx: 0.0010255,
      },
      {
        coin: 'DEAD',
        assetIndex: 99,
        szDecimals: 0,
        maxLeverage: 2,
        markPx: 1,
        oraclePx: 1,
        fundingHourly: 0,
        dayNtlVlmUsd: 120,
        openInterestUsd: 500,
        bestBid: 0.9,
        bestAsk: 1.1,
        spotPairDisplay: null,
        spotDayNtlVlmUsd: 0,
        spotMidPx: 0,
      },
    ],
    25,
  );

  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].coin, 'BTC');
  assert.equal(ranked[0].spotArbViable, false);
  assert.equal(ranked[0].strategyKind, 'oracle_basis_maker');
  assert.equal(ranked[0].biasDirection, 'short_skew');
  assert.equal(ranked[0].executable, true);
});

test('summarizeArbitragePerformance aggregates realized Perp PnL, USDC fees, funding, and active positions cleanly', () => {
  const summary = summarizeArbitragePerformance({
    perpPositions: [
      {
        position: {
          coin: 'ETH',
          szi: '-0.014',
          entryPx: '1742.5',
          unrealizedPnl: '0.028',
          positionValue: '24.36',
        },
      },
    ],
    fills: [
      {
        coin: '@1035',
        side: 'B',
        px: '219.97',
        sz: '0.22',
        closedPnl: '0.0',
        fee: '0.000154',
        feeToken: 'HYPE',
        time: 1000,
      },
      {
        coin: 'ETH',
        side: 'B',
        px: '1740.0',
        sz: '0.014',
        closedPnl: '0.035',
        fee: '0.0036',
        feeToken: 'USDC',
        time: 2000,
      },
      {
        coin: 'ETH',
        side: 'A',
        px: '1742.5',
        sz: '0.014',
        closedPnl: '0.0',
        fee: '0.0036',
        feeToken: 'USDC',
        time: 1500,
      },
    ],
    openOrdersCount: 2,
    fundingUpdates: [{ delta: { type: 'funding', usdc: '0.0021' } }],
  });

  assert.equal(summary.fillsCount, 2);
  assert.equal(summary.totalRealizedPnlUsd, 0.035);
  assert.equal(summary.totalFeesUsd, 0.0072);
  assert.equal(summary.totalFundingUsd, 0.0021);
  assert.equal(summary.netRealizedUsd, 0.0299);
  assert.equal(summary.openPositionsCount, 1);
  assert.equal(summary.openOrdersCount, 2);
});

test('buildDeltaNeutralFundingPair pairs top positive-funding Short with negative-funding Long via non-crossing ALO', async () => {
  const { buildDeltaNeutralFundingPair } = await import('./testnetArb');
  const ranked = rankTestnetArbitrageOpportunities(
    [
      {
        coin: 'BTC',
        assetIndex: 3,
        szDecimals: 5,
        maxLeverage: 40,
        markPx: 60664,
        oraclePx: 59808,
        fundingHourly: 0.001209,
        dayNtlVlmUsd: 1_181_828,
        openInterestUsd: 3_500_000,
        bestBid: 60664,
        bestAsk: 60672,
        spotPairDisplay: 'BTC/USDC',
        spotDayNtlVlmUsd: 0,
        spotMidPx: 1,
      },
      {
        coin: 'SOL',
        assetIndex: 0,
        szDecimals: 2,
        maxLeverage: 10,
        markPx: 70.835,
        oraclePx: 71.325,
        fundingHourly: -0.000402,
        dayNtlVlmUsd: 204_261,
        openInterestUsd: 800_000,
        bestBid: 70.783,
        bestAsk: 70.843,
        spotPairDisplay: 'USOL/USDC',
        spotDayNtlVlmUsd: 0,
        spotMidPx: 1,
      },
    ],
    25,
  );

  const pair = buildDeltaNeutralFundingPair(ranked, 100);
  assert.ok(pair);
  assert.equal(pair.shortLeg.coin, 'BTC');
  assert.equal(pair.shortLeg.side, 'short');
  assert.ok(Number(pair.shortLeg.aloEntryPx) > pair.shortLeg.bestBid);
  assert.equal(pair.longLeg.coin, 'SOL');
  assert.equal(pair.longLeg.side, 'long');
  assert.ok(Number(pair.longLeg.aloEntryPx) < pair.longLeg.bestAsk);
  assert.ok(pair.combinedFundingAprPct > 1300);
  assert.ok(pair.expectedHourlyFundingUsd > 0.1);
  assert.ok(pair.breakEvenHours < 1);
});

test('planInventoryAwareAloAction quotes two-sided when flat and switches to profitable reduceOnly TP when holding inventory', async () => {
  const { planInventoryAwareAloAction } = await import('./testnetArb');
  const flatPlan = planInventoryAwareAloAction({
    bestBid: 1668.4,
    bestAsk: 1669.1,
    szDecimals: 4,
    currentSzi: 0,
    entryPx: 0,
    targetNotionalUsd: 50,
    minNetProfitBps: 4,
  });
  assert.ok(flatPlan && flatPlan.mode === 'quote_both');
  assert.ok(Number(flatPlan.bidPx) < 1669.1);
  assert.ok(Number(flatPlan.askPx) > 1668.4);
  assert.ok(flatPlan.netSpreadBps >= 4);

  const shortInvPlan = planInventoryAwareAloAction({
    bestBid: 1668.4,
    bestAsk: 1669.1,
    szDecimals: 4,
    currentSzi: -0.03,
    entryPx: 1669.6,
    targetNotionalUsd: 50,
    minNetProfitBps: 4,
  });
  assert.ok(shortInvPlan && shortInvPlan.mode === 'take_profit');
  assert.equal(shortInvPlan.side, 'buy');
  assert.equal(shortInvPlan.reduceOnly, true);
  assert.ok(Number(shortInvPlan.tpPx) < 1669.1);
  assert.ok(shortInvPlan.lockedNetProfitBps >= 3.5);
});


test('summarizeArbitragePerformance reports recentFills newest-first regardless of API array order', () => {
  const ascending = [
    { coin: 'ETH', side: 'B', px: '3000', sz: '0.01', closedPnl: '0', fee: '0.01', time: 1_000 },
    { coin: 'ETH', side: 'A', px: '3010', sz: '0.01', closedPnl: '0.1', fee: '0.01', time: 2_000 },
    { coin: 'ETH', side: 'B', px: '3020', sz: '0.01', closedPnl: '0', fee: '0.01', time: 3_000 },
  ];
  const descending = [...ascending].reverse();

  const fromAscending = summarizeArbitragePerformance({ fills: ascending });
  const fromDescending = summarizeArbitragePerformance({ fills: descending });

  // Hyperliquid does not document userFills ordering, so both orders must yield the same insight.
  assert.deepEqual(
    fromAscending.recentFills.map((f) => f.time),
    [3_000, 2_000, 1_000],
  );
  assert.deepEqual(fromDescending.recentFills, fromAscending.recentFills);
  assert.equal(fromAscending.totalRealizedPnlUsd, 0.1);
});

test('buildDeltaNeutralFundingPair pairs baseline +10.95% short with deep negative funding long when combined spread >= 40% APR', async () => {
  const { buildDeltaNeutralFundingPair } = await import('./testnetArb');
  const ranked = rankTestnetArbitrageOpportunities(
    [
      {
        coin: 'BTC',
        assetIndex: 3,
        szDecimals: 5,
        maxLeverage: 40,
        markPx: 60450,
        oraclePx: 60440,
        fundingHourly: 0.0000125, // +10.95% APR standard Hyperliquid baseline
        dayNtlVlmUsd: 1_900_000,
        openInterestUsd: 3_500_000,
        bestBid: 60414,
        bestAsk: 60454,
        spotPairDisplay: null,
        spotDayNtlVlmUsd: 0,
        spotMidPx: 0,
      },
      {
        coin: 'SOL',
        assetIndex: 0,
        szDecimals: 2,
        maxLeverage: 10,
        markPx: 73.475,
        oraclePx: 73.95,
        fundingHourly: -0.00029, // -254% APR
        dayNtlVlmUsd: 236_000,
        openInterestUsd: 800_000,
        bestBid: 73.441,
        bestAsk: 73.475,
        spotPairDisplay: null,
        spotDayNtlVlmUsd: 0,
        spotMidPx: 0,
      },
    ],
    25,
  );

  const pair = buildDeltaNeutralFundingPair(ranked, 50);
  assert.ok(pair);
  assert.equal(pair.shortLeg.coin, 'BTC');
  assert.equal(pair.longLeg.coin, 'SOL');
  assert.ok(pair.combinedFundingAprPct > 250);
  assert.ok(pair.breakEvenHours < 2);

  // Also ensure SOL ALO bid does NOT creep up to 1 tick below bestAsk under negative oracle basis
  const solOpp = ranked.find((o) => o.coin === 'SOL');
  assert.ok(solOpp);
  assert.ok(Number(solOpp.quoteBidPx) <= 73.455);
  assert.ok(Number(solOpp.quoteAskPx) <= 73.52);
});

test('selectDynamicArbScanCoins discovers high-volume markets beyond hardcoded baseline while preserving held positions', async () => {
  const { selectDynamicArbScanCoins } = await import('./testnetArb');
  const picked = selectDynamicArbScanCoins({
    perpUniverse: [
      { name: 'BTC' },
      { name: 'DEAD', isDelisted: true },
      { name: 'NEAR' },
      { name: 'PUMP' },
      { name: 'LIT' },
      { name: 'OP' },
      { name: 'ARB' },
      { name: 'CUSTOM' },
    ],
    perpCtxs: [
      { dayNtlVlm: '2000000' },
      { dayNtlVlm: '9999999' },
      { dayNtlVlm: '105000' },
      { dayNtlVlm: '71500' },
      { dayNtlVlm: '62000' },
      { dayNtlVlm: '15000' },
      { dayNtlVlm: '40000' },
      { dayNtlVlm: '500' },
    ],
    positionCoins: ['OP'],
    openOrderCoins: ['CUSTOM'],
    extraCoin: 'ARB',
    maxCoins: 7,
  });

  assert.equal(picked.length, 7);
  assert.ok(picked.includes('NEAR'));
  assert.ok(picked.includes('PUMP'));
  assert.ok(picked.includes('LIT'));
  assert.ok(picked.includes('OP'));
  assert.ok(picked.includes('CUSTOM'));
  assert.ok(picked.includes('ARB'));
  assert.ok(!picked.includes('DEAD'));
});
