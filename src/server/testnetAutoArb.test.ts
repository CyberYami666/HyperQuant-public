import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_AUTO_ARB_CONFIG,
  appendAutoArbLog,
  computeAutoArbCooldownMs,
  computeDynamicExposureCapUsd,
  computeEffectiveExposureUsd,
  hasProtectiveExitOrder,
  sanitizeAutoArbConfig,
  selectAutoArbAction,
  selectStaleFlatOrdersToCancel,
  shouldKeepExistingAloQuotes,
  type AutoArbLogEntry,
} from './testnetAutoArb';
import {
  clampControlledLeverage,
  type DeltaNeutralFundingPair,
  type TestnetArbOpportunity,
} from './testnetArb';

function makeOpp(overrides: Partial<TestnetArbOpportunity> = {}): TestnetArbOpportunity {
  return {
    coin: 'ETH',
    assetIndex: 4,
    szDecimals: 4,
    strategyKind: 'oracle_basis_maker',
    strategyLabel: '预言机基差 + ALO 双向做市',
    executable: true,
    spotArbViable: false,
    spotArbReason: 'Testnet 现货量低',
    markPx: 2500,
    oraclePx: 2490,
    bestBid: 2499,
    bestAsk: 2501,
    bookSpreadBps: 8,
    oracleBasisBps: 40,
    fundingAprPct: 65,
    dayNtlVlmUsd: 350_000,
    quoteBidPx: '2498.5',
    quoteAskPx: '2501.5',
    quoteSz: '0.0100',
    quoteNotionalUsd: 25,
    grossCaptureBps: 12,
    netCaptureAfterMakerFeesBps: 9,
    expectedProfitPerCycleUsd: 0.0225,
    biasDirection: 'short_skew',
    score: 88.5,
    rationale: 'test opp',
    ...overrides,
  };
}

function makeFundingPair(overrides: Partial<DeltaNeutralFundingPair> = {}): DeltaNeutralFundingPair {
  return {
    shortLeg: {
      coin: 'ETH',
      assetIndex: 4,
      szDecimals: 4,
      side: 'short',
      markPx: 2500,
      oraclePx: 2490,
      bestBid: 2499,
      bestAsk: 2501,
      fundingAprPct: 95,
      fundingHourlyBps: 1.08,
      oracleBasisBps: 40,
      aloEntryPx: '2501',
      sizeStr: '0.0200',
      notionalUsd: 50,
    },
    longLeg: {
      coin: 'SOL',
      assetIndex: 5,
      szDecimals: 2,
      side: 'long',
      markPx: 120,
      oraclePx: 121,
      bestBid: 119.9,
      bestAsk: 120.1,
      fundingAprPct: -55,
      fundingHourlyBps: -0.63,
      oracleBasisBps: -35,
      aloEntryPx: '119.9',
      sizeStr: '0.42',
      notionalUsd: 50.36,
    },
    legNotionalUsd: 50.18,
    totalNotionalUsd: 100.36,
    combinedFundingHourlyBps: 1.71,
    combinedFundingAprPct: 150,
    expectedHourlyFundingUsd: 0.0171,
    expectedDailyFundingUsd: 0.41,
    combinedBasisConvergenceBps: 75,
    roundTripMakerFeeUsd: 0.0301,
    breakEvenHours: 1.76,
    rationale: 'pair',
    ...overrides,
  };
}

test('sanitizeAutoArbConfig clamps out-of-range values and sanitizes allowedCoins', () => {
  const cfg = sanitizeAutoArbConfig({
    mode: 'auto_alo_harvest',
    intervalSec: 2, // below min 15
    leverage: 20, // above max 5
    notionalUsd: 999, // above max 300
    maxTotalExposureUsd: 5, // below min 50
    minNetCaptureBps: -5, // below min 0.5
    minDayVolumeUsd: Number.NaN,
    maxConsecutiveErrors: 99, // above max 10
    allowedCoins: ['eth', 'BTC', 'invalid coin!', 'eth'],
  });

  assert.equal(cfg.intervalSec, 15);
  assert.equal(cfg.leverage, 5);
  assert.equal(cfg.notionalUsd, 300);
  assert.equal(cfg.maxTotalExposureUsd, 50);
  assert.equal(cfg.minNetCaptureBps, 0.5);
  assert.equal(cfg.minDayVolumeUsd, DEFAULT_AUTO_ARB_CONFIG.minDayVolumeUsd);
  assert.equal(cfg.maxConsecutiveErrors, 10);
  assert.deepEqual(cfg.allowedCoins, ['ETH', 'BTC']);

  const invalidMode = sanitizeAutoArbConfig({ mode: 'mainnet_yolo' as never });
  assert.equal(invalidMode.mode, 'auto_alo_harvest');
  assert.equal(invalidMode.leverage, DEFAULT_AUTO_ARB_CONFIG.leverage);
});

test('selectAutoArbAction respects scan_only mode and low balance / exposure guardrails', () => {
  const opp = makeOpp();

  const scanDecision = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, mode: 'scan_only' },
    opportunities: [opp],
    fundingPair: null,
    positions: [],
    openOrders: [],
    perpAccountValueUsd: 500,
  });
  assert.equal(scanDecision.action, 'skip');
  assert.equal(scanDecision.topCoin, 'ETH');

  const lowBalance = selectAutoArbAction({
    config: DEFAULT_AUTO_ARB_CONFIG,
    opportunities: [opp],
    fundingPair: null,
    positions: [],
    openOrders: [],
    perpAccountValueUsd: 8.5,
  });
  assert.equal(lowBalance.action, 'skip');
  assert.match(lowBalance.reason, /低于 \$15/);

  const overExposure = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, mode: 'auto_funding_pair', maxTotalExposureUsd: 80 },
    opportunities: [opp],
    fundingPair: makeFundingPair({ totalNotionalUsd: 100 }),
    positions: [],
    openOrders: [],
    perpAccountValueUsd: 500,
  });
  assert.equal(overExposure.action, 'skip');
  assert.match(overExposure.reason, /超出上限/);
});

test('selectAutoArbAction prioritizes inventory take-profit over opening new quotes in auto_alo_harvest', () => {
  const ethOpp = makeOpp({ coin: 'ETH', assetIndex: 4, szDecimals: 4 });
  const btcOpp = makeOpp({ coin: 'BTC', assetIndex: 0, szDecimals: 5, score: 95 });

  const manage = selectAutoArbAction({
    config: DEFAULT_AUTO_ARB_CONFIG,
    opportunities: [btcOpp, ethOpp],
    fundingPair: null,
    positions: [
      {
        coin: 'ETH',
        szi: 0.015,
        entryPx: 2500,
        unrealizedPnlUsd: 0.25,
        positionValueUsd: 37.5,
      },
    ],
    openOrders: [],
    perpAccountValueUsd: 400,
  });
  assert.equal(manage.action, 'manage_inventory');
  if (manage.action === 'manage_inventory') {
    assert.equal(manage.coin, 'ETH');
    assert.equal(manage.currentSzi, 0.015);
  }

  // When flat, picks top qualifying opportunity
  const quote = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, minNetCaptureBps: 5 },
    opportunities: [
      makeOpp({ coin: 'DOGE', netCaptureAfterMakerFeesBps: 1.5, score: 99 }),
      btcOpp,
    ],
    fundingPair: null,
    positions: [],
    openOrders: [],
    perpAccountValueUsd: 400,
  });
  assert.equal(quote.action, 'quote_alo');
  if (quote.action === 'quote_alo') {
    assert.equal(quote.coin, 'BTC');
  }
});

test('selectAutoArbAction deploys delta-neutral funding pair in auto_funding_pair mode when flat', () => {
  const pair = makeFundingPair();
  const deploy = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, mode: 'auto_funding_pair', maxTotalExposureUsd: 200 },
    opportunities: [makeOpp()],
    fundingPair: pair,
    positions: [],
    openOrders: [],
    perpAccountValueUsd: 400,
  });
  assert.equal(deploy.action, 'deploy_funding_pair');
  if (deploy.action === 'deploy_funding_pair') {
    assert.equal(deploy.pair.shortLeg.coin, 'ETH');
    assert.equal(deploy.pair.longLeg.coin, 'SOL');
  }
});

test('appendAutoArbLog keeps newest entries first and enforces ring buffer cap', () => {
  let logs: AutoArbLogEntry[] = [];
  for (let i = 1; i <= 5; i += 1) {
    logs = appendAutoArbLog(
      logs,
      {
        id: `log-${i}`,
        timestamp: i * 1000,
        cycle: i,
        action: 'scan',
        coin: 'ETH',
        summary: `cycle ${i}`,
      },
      3,
    );
  }
  assert.equal(logs.length, 3);
  assert.deepEqual(
    logs.map((l) => l.id),
    ['log-5', 'log-4', 'log-3'],
  );
});

test('selectAutoArbAction counts openOrders toward exposure, blocks pair stacking, and enforces allowedCoins', () => {
  const pair = makeFundingPair();
  // Resting open orders must prevent duplicate auto_funding_pair stacking
  const stacked = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, mode: 'auto_funding_pair', maxTotalExposureUsd: 300 },
    opportunities: [makeOpp()],
    fundingPair: pair,
    positions: [],
    openOrders: [{ coin: 'ETH', side: 'A', limitPx: '2500', sz: '0.04', oid: 1 }],
    perpAccountValueUsd: 500,
  });
  assert.equal(stacked.action, 'skip');
  assert.match(stacked.reason, /避免重复叠单/);

  // Single-leg position blocks duplicate pair deploy
  const singleLeg = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, mode: 'auto_funding_pair', maxTotalExposureUsd: 300 },
    opportunities: [makeOpp()],
    fundingPair: pair,
    positions: [
      { coin: 'ETH', szi: -0.04, entryPx: 2500, unrealizedPnlUsd: 0, positionValueUsd: 100 },
    ],
    openOrders: [],
    perpAccountValueUsd: 500,
  });
  assert.equal(singleLeg.action, 'skip');
  assert.match(singleLeg.reason, /单腿持仓/);

  // allowedCoins whitelist must apply to auto_funding_pair legs too
  const disallowed = selectAutoArbAction({
    config: {
      ...DEFAULT_AUTO_ARB_CONFIG,
      mode: 'auto_funding_pair',
      maxTotalExposureUsd: 300,
      allowedCoins: ['BTC'],
    },
    opportunities: [makeOpp()],
    fundingPair: pair,
    positions: [],
    openOrders: [],
    perpAccountValueUsd: 500,
  });
  assert.equal(disallowed.action, 'skip');
  assert.match(disallowed.reason, /白名单/);

  // Empty/null numeric config fields keep defaults instead of clamping 0 to minimums
  const safeCfg = sanitizeAutoArbConfig({ intervalSec: '', notionalUsd: null });
  assert.equal(safeCfg.intervalSec, DEFAULT_AUTO_ARB_CONFIG.intervalSec);
  assert.equal(safeCfg.notionalUsd, DEFAULT_AUTO_ARB_CONFIG.notionalUsd);
});

test('selectAutoArbAction enforces 65% margin breaker on new opens while still allowing reduce-only inventory management', () => {
  const opp = makeOpp();
  const pair = makeFundingPair();

  const blockedAlo = selectAutoArbAction({
    config: DEFAULT_AUTO_ARB_CONFIG,
    opportunities: [opp],
    fundingPair: null,
    positions: [],
    openOrders: [],
    perpAccountValueUsd: 400,
    marginUtilizationPct: 67.5,
  });
  assert.equal(blockedAlo.action, 'skip');
  assert.match(blockedAlo.reason, /65% 熔断红线/);

  const blockedPair = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, mode: 'auto_funding_pair', maxTotalExposureUsd: 300 },
    opportunities: [opp],
    fundingPair: pair,
    positions: [],
    openOrders: [],
    perpAccountValueUsd: 400,
    marginUtilizationPct: 65,
  });
  assert.equal(blockedPair.action, 'skip');
  assert.match(blockedPair.reason, /65% 熔断红线/);

  // Existing inventory can still place reduceOnly TP even when margin is above 65%
  const allowedUnwind = selectAutoArbAction({
    config: DEFAULT_AUTO_ARB_CONFIG,
    opportunities: [opp],
    fundingPair: null,
    positions: [
      { coin: 'ETH', szi: 0.02, entryPx: 2500, unrealizedPnlUsd: 0.5, positionValueUsd: 50 },
    ],
    openOrders: [],
    perpAccountValueUsd: 400,
    marginUtilizationPct: 72,
  });
  assert.equal(allowedUnwind.action, 'manage_inventory');
});

test('shouldKeepExistingAloQuotes preserves competitive two-sided resting quotes and replaces drifted or incomplete quotes', () => {
  const keepRes = shouldKeepExistingAloQuotes({
    coin: 'SOL',
    openOrders: [
      { coin: 'SOL', oid: 1, side: 'B', limitPx: '73.440', sz: '0.35' },
      { coin: 'SOL', oid: 2, side: 'A', limitPx: '73.495', sz: '0.35' },
    ],
    targetBidPx: 73.445,
    targetAskPx: 73.490,
    bestBid: 73.441,
    bestAsk: 73.475,
  });
  assert.equal(keepRes.keep, true);

  // If price drifted > 12 bps, should requote
  const driftedRes = shouldKeepExistingAloQuotes({
    coin: 'SOL',
    openOrders: [
      { coin: 'SOL', oid: 1, side: 'B', limitPx: '73.200', sz: '0.35' },
      { coin: 'SOL', oid: 2, side: 'A', limitPx: '73.700', sz: '0.35' },
    ],
    targetBidPx: 73.445,
    targetAskPx: 73.490,
    bestBid: 73.441,
    bestAsk: 73.475,
  });
  assert.equal(driftedRes.keep, false);

  // If one side filled leaving only 1 open order, should requote
  const singleLegRes = shouldKeepExistingAloQuotes({
    coin: 'SOL',
    openOrders: [{ coin: 'SOL', oid: 2, side: 'A', limitPx: '73.495', sz: '0.35' }],
    targetBidPx: 73.445,
    targetAskPx: 73.490,
    bestBid: 73.441,
    bestAsk: 73.475,
  });
  assert.equal(singleLegRes.keep, false);

  // Resting TP orders on OTHER coins must not break keep-check for the quoted flat coin
  const withOtherCoinTp = shouldKeepExistingAloQuotes({
    coin: 'BTC',
    openOrders: [
      { coin: 'SOL', oid: 10, side: 'A', limitPx: '73.572', sz: '0.35', reduceOnly: true },
      { coin: 'BTC', oid: 11, side: 'B', limitPx: '59729', sz: '0.00042' },
      { coin: 'BTC', oid: 12, side: 'A', limitPx: '59776', sz: '0.00042' },
    ],
    targetBidPx: 59730,
    targetAskPx: 59775,
    bestBid: 59727,
    bestAsk: 59733,
  });
  assert.equal(withOtherCoinTp.keep, true);
});

test('closing/reduceOnly orders are not double-counted and already-managed positions do not deadlock quoting flat coins', () => {
  const positions = [
    { coin: 'SOL', szi: 0.35, entryPx: 73.532, unrealizedPnlUsd: -0.13, positionValueUsd: 25.6 },
    { coin: 'BNB', szi: -0.045, entryPx: 564.71, unrealizedPnlUsd: -0.02, positionValueUsd: 25.43 },
    { coin: 'OP', szi: 345.9, entryPx: 0.0723, unrealizedPnlUsd: -0.11, positionValueUsd: 24.9 },
    { coin: 'ARB', szi: 210.2, entryPx: 0.11887, unrealizedPnlUsd: -0.31, positionValueUsd: 24.67 },
  ];
  const closingOrders = [
    { coin: 'SOL', oid: 1, side: 'A', limitPx: '73.572', sz: '0.35', reduceOnly: true },
    { coin: 'BNB', oid: 2, side: 'B', limitPx: '563.81', sz: '0.045' },
    { coin: 'OP', oid: 3, side: 'A', limitPx: '0.07243', sz: '345.9' },
    { coin: 'ARB', oid: 4, side: 'A', limitPx: '0.11905', sz: '210.2' },
  ];

  // All 4 positions have matching protective exit orders
  for (const pos of positions) {
    assert.equal(hasProtectiveExitOrder(pos, closingOrders), true);
  }

  // Exposure must be $100.60 (not $201.79 from double-counting exit orders)
  const exp = computeEffectiveExposureUsd(positions, closingOrders);
  assert.equal(exp.positionExposureUsd, 100.6);
  assert.equal(exp.riskIncreasingOrderNotionalUsd, 0);
  assert.equal(exp.totalEffectiveExposureUsd, 100.6);

  // With all 4 positions managed and exposure $100.60 <= $150, auto_alo_harvest must quote flat BTC
  const solOpp = makeOpp({ coin: 'SOL', assetIndex: 5, szDecimals: 2, score: 92, quoteNotionalUsd: 25.5 });
  const btcOpp = makeOpp({ coin: 'BTC', assetIndex: 0, szDecimals: 5, score: 85, quoteNotionalUsd: 25.1 });
  const decision = selectAutoArbAction({
    config: DEFAULT_AUTO_ARB_CONFIG, // maxTotalExposureUsd: 150
    opportunities: [solOpp, btcOpp],
    fundingPair: null,
    positions,
    openOrders: closingOrders,
    perpAccountValueUsd: 955,
  });
  assert.equal(decision.action, 'quote_alo');
  if (decision.action === 'quote_alo') {
    assert.equal(decision.coin, 'BTC');
  }

  // If ARB is missing its exit order (even though SOL is larger and managed), manage_inventory targets ARB!
  const missingArbTp = selectAutoArbAction({
    config: DEFAULT_AUTO_ARB_CONFIG,
    opportunities: [solOpp, btcOpp],
    fundingPair: null,
    positions,
    openOrders: closingOrders.filter((o) => o.coin !== 'ARB'),
    perpAccountValueUsd: 955,
    perpMetaLookup: { ARB: { assetIndex: 11, szDecimals: 1 } },
  });
  assert.equal(missingArbTp.action, 'manage_inventory');
  if (missingArbTp.action === 'manage_inventory') {
    assert.equal(missingArbTp.coin, 'ARB');
  }

  // selectStaleFlatOrdersToCancel must ONLY cancel flat-coin opening orders and NEVER touch positioned TP orders
  const cancels = selectStaleFlatOrdersToCancel(
    [
      ...closingOrders,
      { coin: 'ETH', oid: 99, side: 'B', limitPx: '1700', sz: '0.015' },
      { coin: 'ETH', oid: 100, side: 'A', limitPx: '1702', sz: '0.015' },
    ],
    positions,
    {
      SOL: { assetIndex: 5, szDecimals: 2 },
      BNB: { assetIndex: 6, szDecimals: 3 },
      OP: { assetIndex: 7, szDecimals: 1 },
      ARB: { assetIndex: 11, szDecimals: 1 },
      ETH: { assetIndex: 4, szDecimals: 4 },
    },
  );
  assert.deepEqual(cancels, [
    { a: 4, o: 99 },
    { a: 4, o: 100 },
  ]);
});

test('computeDynamicExposureCapUsd and clampControlledLeverage keep upgraded sizing within equity and asset limits', () => {
  // On a $985 account at 4x leverage, 55% margin budget allows up to $2,167 nominal exposure,
  // so default $1,200 cap is user-bounded while an oversized $3,000 cap is dynamically capped to $2,167.
  const normalCap = computeDynamicExposureCapUsd(985, { leverage: 4, maxTotalExposureUsd: 1200 });
  assert.equal(normalCap.effectiveCapUsd, 1200);
  assert.equal(normalCap.limitedByEquity, false);

  const equityBoundedCap = computeDynamicExposureCapUsd(985, { leverage: 4, maxTotalExposureUsd: 3000 });
  assert.equal(equityBoundedCap.effectiveCapUsd, 2167);
  assert.equal(equityBoundedCap.limitedByEquity, true);

  // On a $100 account at 4x leverage, dynamic cap is $220; $200 existing exposure + $120 new quote must skip
  const blockedByEquityCap = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, leverage: 4, notionalUsd: 120, maxTotalExposureUsd: 1200 },
    opportunities: [makeOpp({ coin: 'BTC', quoteNotionalUsd: 120 })],
    fundingPair: null,
    positions: [
      { coin: 'ETH', szi: 0.08, entryPx: 2500, unrealizedPnlUsd: 0, positionValueUsd: 200 },
    ],
    openOrders: [
      { coin: 'ETH', oid: 5, side: 'A', limitPx: '2505', sz: '0.08', reduceOnly: true },
    ],
    perpAccountValueUsd: 100,
  });
  assert.equal(blockedByEquityCap.action, 'skip');
  assert.match(blockedByEquityCap.reason, /动态风控上限/);

  // Controlled leverage helper clamps to 1..5 AND respects lower per-asset exchange maxLeverage
  assert.equal(clampControlledLeverage(undefined), 4);
  assert.equal(clampControlledLeverage(10, 4, 20), 5);
  assert.equal(clampControlledLeverage(5, 4, 3), 3);
  assert.equal(clampControlledLeverage(0, 4, 10), 1);
});

test('selectAutoArbAction never cites already-held qualifying coins as unqualified flat candidates', () => {
  const bnbHeld = makeOpp({
    coin: 'BNB',
    netCaptureAfterMakerFeesBps: 13.04,
    dayNtlVlmUsd: 74_521,
    executable: true,
    score: 92,
  });
  const arbFlatLowVol = makeOpp({
    coin: 'ARB',
    netCaptureAfterMakerFeesBps: 8.5,
    dayNtlVlmUsd: 42_359,
    executable: true,
    score: 70,
  });
  const heldBnbPos = {
    coin: 'BNB',
    szi: 0.066,
    entryPx: 449.8,
    unrealizedPnlUsd: 0.1,
    positionValueUsd: 29.7,
  };
  const heldBnbTp = [
    { coin: 'BNB', oid: 55, side: 'A', limitPx: '527.6', sz: '0.066', reduceOnly: true },
  ];

  // When flat ARB exists below minDayVolumeUsd, cite ARB (and its failing 24h volume) — never BNB!
  const withFlatBelowVol = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, minDayVolumeUsd: 50_000, minNetCaptureBps: 2.5 },
    opportunities: [bnbHeld, arbFlatLowVol],
    fundingPair: null,
    positions: [heldBnbPos],
    openOrders: heldBnbTp,
    perpAccountValueUsd: 950,
  });
  assert.equal(withFlatBelowVol.action, 'skip');
  assert.equal(withFlatBelowVol.topCoin, 'ARB');
  assert.doesNotMatch(withFlatBelowVol.reason, /BNB-USD/);
  assert.match(withFlatBelowVol.reason, /空仓首推 ARB-USD 24h量 \$42,359 < \$50,000/);

  // When every scanned opportunity is already positioned, report all coins are held clearly
  const allHeld = selectAutoArbAction({
    config: DEFAULT_AUTO_ARB_CONFIG,
    opportunities: [bnbHeld],
    fundingPair: null,
    positions: [heldBnbPos],
    openOrders: heldBnbTp,
    perpAccountValueUsd: 950,
  });
  assert.equal(allHeld.action, 'skip');
  assert.match(allHeld.reason, /均已有持仓且已挂止盈/);
});

test('selectAutoArbAction quotes up to 3 flat qualifying coins concurrently without canceling healthy sibling quotes', () => {
  assert.equal(DEFAULT_AUTO_ARB_CONFIG.minDayVolumeUsd, 20_000);

  const pumpOpp = makeOpp({ coin: 'PUMP', assetIndex: 20, score: 92, dayNtlVlmUsd: 71_500, quoteNotionalUsd: 120 });
  const nearOpp = makeOpp({ coin: 'NEAR', assetIndex: 21, score: 89, dayNtlVlmUsd: 105_000, quoteNotionalUsd: 120 });
  const litOpp = makeOpp({ coin: 'LIT', assetIndex: 22, score: 85, dayNtlVlmUsd: 62_000, quoteNotionalUsd: 120 });

  // Cycle 1: PUMP already has resting two-sided ALO orders; bot should keep PUMP and quote NEAR
  const openOrdersAfterPump = [
    { coin: 'PUMP', oid: 201, side: 'B', limitPx: '1.000', sz: '120' },
    { coin: 'PUMP', oid: 202, side: 'A', limitPx: '1.002', sz: '120' },
  ];
  const addNear = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, maxTotalExposureUsd: 1200, notionalUsd: 120 },
    opportunities: [pumpOpp, nearOpp, litOpp],
    fundingPair: null,
    positions: [],
    openOrders: openOrdersAfterPump,
    perpAccountValueUsd: 950,
  });
  assert.equal(addNear.action, 'quote_alo');
  if (addNear.action === 'quote_alo') {
    assert.equal(addNear.coin, 'NEAR');
    assert.deepEqual(addNear.preserveFlatCoins, ['PUMP']);
  }

  // selectStaleFlatOrdersToCancel must preserve PUMP orders when preserveFlatCoins includes PUMP
  const cancelsPreservingPump = selectStaleFlatOrdersToCancel(
    [
      ...openOrdersAfterPump,
      { coin: 'XRP', oid: 999, side: 'B', limitPx: '0.5', sz: '50' },
    ],
    [],
    {
      PUMP: { assetIndex: 20, szDecimals: 0 },
      XRP: { assetIndex: 23, szDecimals: 0 },
    },
    new Set(['PUMP']),
  );
  assert.deepEqual(cancelsPreservingPump, [{ a: 23, o: 999 }]);

  // Once all 3 slots (PUMP, NEAR, LIT) have resting quotes, selectAutoArbAction stays active monitoring all 3
  const threeQuotedOrders = [
    ...openOrdersAfterPump,
    { coin: 'NEAR', oid: 203, side: 'B', limitPx: '2.000', sz: '60' },
    { coin: 'NEAR', oid: 204, side: 'A', limitPx: '2.004', sz: '60' },
    { coin: 'LIT', oid: 205, side: 'B', limitPx: '1.500', sz: '80' },
    { coin: 'LIT', oid: 206, side: 'A', limitPx: 1.503 + '', sz: '80' },
  ];
  const maintainAllThree = selectAutoArbAction({
    config: { ...DEFAULT_AUTO_ARB_CONFIG, maxTotalExposureUsd: 1200, notionalUsd: 120 },
    opportunities: [pumpOpp, nearOpp, litOpp],
    fundingPair: null,
    positions: [],
    openOrders: threeQuotedOrders,
    perpAccountValueUsd: 950,
  });
  assert.equal(maintainAllThree.action, 'quote_alo');
  if (maintainAllThree.action === 'quote_alo') {
    assert.equal(maintainAllThree.coin, 'PUMP');
    assert.deepEqual(maintainAllThree.preserveFlatCoins, ['NEAR', 'LIT']);
    assert.match(maintainAllThree.reason, /共 3 组空仓双边 ALO 挂单排队/);
  }
});

test('computeAutoArbCooldownMs applies bounded exponential backoff starting at threshold', () => {
  assert.equal(computeAutoArbCooldownMs(0, 3), 0);
  assert.equal(computeAutoArbCooldownMs(2, 3), 0);
  assert.equal(computeAutoArbCooldownMs(3, 3), 60_000);
  assert.equal(computeAutoArbCooldownMs(4, 3), 120_000);
  assert.equal(computeAutoArbCooldownMs(5, 3), 240_000);
  assert.equal(computeAutoArbCooldownMs(6, 3), 300_000);
  assert.equal(computeAutoArbCooldownMs(20, 3), 300_000);
});



