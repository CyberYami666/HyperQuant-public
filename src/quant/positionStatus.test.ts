import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDemoPositionSnapshot,
  computeLiqDistancePct,
  evaluateLaunchPositionAudit,
  normalizeHyperliquidPositionSnapshot,
  normalizeSpotBaseSymbol,
} from './positionStatus';

test('normalizeSpotBaseSymbol strips U-prefix wrapped Hyperliquid spot tickers safely', () => {
  assert.equal(normalizeSpotBaseSymbol('UBTC'), 'BTC');
  assert.equal(normalizeSpotBaseSymbol('UETH'), 'ETH');
  assert.equal(normalizeSpotBaseSymbol('HYPE'), 'HYPE');
  assert.equal(normalizeSpotBaseSymbol('USDC'), 'USDC');
});

test('computeLiqDistancePct computes directional liquidation buffers accurately', () => {
  assert.equal(computeLiqDistancePct(100, 80, 'long'), 20);
  assert.equal(computeLiqDistancePct(100, 125, 'short'), 25);
  assert.equal(computeLiqDistancePct(100, null, 'long'), null);
});

test('normalizeHyperliquidPositionSnapshot reconciles spot-perp delta hedges and circuit breakers', () => {
  const snapshot = normalizeHyperliquidPositionSnapshot({
    configured: true,
    network: 'mainnet',
    addressSource: 'env',
    addressMasked: '0x1111...2222',
    agentAddressMasked: '0x3333...4444',
    agentAuthorized: true,
    perpState: {
      marginSummary: {
        accountValue: '10000',
        totalMarginUsed: '6800', // 68% -> trips 65% breaker
      },
      withdrawable: '3200',
      assetPositions: [
        {
          position: {
            coin: 'HYPE',
            szi: '-100',
            entryPx: '20',
            positionValue: '2000',
            unrealizedPnl: '15',
            returnOnEquity: '0.015',
            liquidationPx: '32',
            marginUsed: '1000',
            leverage: { type: 'cross', value: 2 },
            cumFunding: { sinceOpen: '-12.5' }, // negative in HL means +$12.5 received
          },
        },
        {
          position: {
            coin: 'SOL',
            szi: '50',
            entryPx: '150',
            positionValue: '7500',
            unrealizedPnl: '-120',
            liquidationPx: '138', // 8% away -> critical
            marginUsed: '5800',
            leverage: { type: 'isolated', value: 6 },
            cumFunding: { sinceOpen: '4.2' },
          },
        },
      ],
    },
    spotState: {
      balances: [
        { coin: 'USDC', total: '1500', hold: '0' },
        { coin: 'HYPE', total: '99', hold: '0' }, // 1% drift -> hedged
      ],
    },
    openOrders: [
      { coin: 'HYPE', oid: 101, side: 'B', limitPx: '19.8', sz: '10', reduceOnly: false, timestamp: 1700000000000 },
    ],
    perpMarkPrices: { HYPE: 20, SOL: 150 },
    spotPricesUsd: { USDC: 1, HYPE: 20 },
  });

  assert.equal(snapshot.positions.length, 2);
  const hypePos = snapshot.positions.find((p) => p.coin === 'HYPE');
  assert.ok(hypePos);
  assert.equal(hypePos.side, 'short');
  assert.equal(hypePos.cumFundingSinceOpenUsd, 12.5);
  assert.equal(hypePos.riskLevel, 'safe');

  const solPos = snapshot.positions.find((p) => p.coin === 'SOL');
  assert.ok(solPos);
  assert.equal(solPos.riskLevel, 'critical');
  assert.equal(solPos.liqDistancePct, 8);

  const hypeHedge = snapshot.deltaHedges.find((h) => h.coin === 'HYPE');
  assert.ok(hypeHedge);
  assert.equal(hypeHedge.hedgeStatus, 'hedged');
  assert.equal(hypeHedge.hedgeDriftPct, 1);

  assert.equal(snapshot.riskSummary.marginUtilizationPct, 68);
  assert.equal(snapshot.riskSummary.circuitBreakerStatus, 'tripped');
  assert.equal(snapshot.riskSummary.totalEquityUsd, 13480); // 10000 perp + 1500 USDC + 1980 HYPE
});

test('evaluateLaunchPositionAudit blocks launch on missing address, unauthorized agent, or tripped margin breaker', () => {
  const unconfigured = normalizeHyperliquidPositionSnapshot({
    configured: false,
    network: 'testnet',
    addressSource: 'none',
    addressMasked: null,
    agentAddressMasked: null,
    agentAuthorized: null,
    perpState: null,
    spotState: null,
    error: '未配置有效的 HL_MAIN_ADDRESS',
  });

  const auditBlocked = evaluateLaunchPositionAudit(unconfigured, {
    ok: true,
    hlMainConfigured: false,
    hlMainFormatWarning: 'HL_MAIN_ADDRESS 格式无效，需 0x 开头 42 位十六进制地址',
    metrics: {
      totalRequests: 10,
      error5xxCount: 0,
      rateLimited429Count: 0,
      upstreamRetries: 0,
      upstreamFallbacks: 0,
      p50LatencyMs: 90,
      p95LatencyMs: 210,
    },
  });

  assert.equal(auditBlocked.overallStatus, 'blocked');
  assert.ok(auditBlocked.failCount >= 1);
  assert.equal(auditBlocked.items.find((i) => i.id === 'audit-credentials')?.verdict, 'fail');

  const demo = buildDemoPositionSnapshot('mainnet');
  const auditDemo = evaluateLaunchPositionAudit(demo, {
    ok: true,
    uptimeSec: 120,
    memoryRssMb: 250,
    hlMainConfigured: true,
    hlAgentConfigured: true,
    metrics: {
      totalRequests: 25,
      error5xxCount: 0,
      rateLimited429Count: 0,
      upstreamRetries: 0,
      upstreamFallbacks: 0,
      p50LatencyMs: 85,
      p95LatencyMs: 180,
    },
  });
  assert.equal(auditDemo.overallStatus, 'caution');
  assert.equal(auditDemo.failCount, 0);
  assert.equal(demo.deltaHedges.find((h) => h.coin === 'HYPE')?.hedgeStatus, 'hedged');
});

test('evaluateLaunchPositionAudit flags main wallet key reuse as fail on mainnet and warn on testnet', () => {
  const baseHealth = {
    ok: true,
    uptimeSec: 60,
    memoryRssMb: 280,
    hlMainConfigured: true,
    hlAgentConfigured: true,
    metrics: {
      totalRequests: 5,
      error5xxCount: 0,
      rateLimited429Count: 0,
      upstreamRetries: 0,
      upstreamFallbacks: 0,
      p50LatencyMs: 80,
      p95LatencyMs: 150,
    },
  };

  const mainnetReuse = normalizeHyperliquidPositionSnapshot({
    configured: true,
    network: 'mainnet',
    addressSource: 'env',
    addressMasked: '0x3936...e181',
    agentAddressMasked: '0x3936...e181',
    agentAuthorized: true,
    agentIsMainWallet: true,
    perpState: null,
    spotState: null,
  });
  const mainnetAudit = evaluateLaunchPositionAudit(mainnetReuse, baseHealth);
  assert.equal(mainnetAudit.overallStatus, 'blocked');
  assert.equal(mainnetAudit.items.find((i) => i.id === 'audit-credentials')?.verdict, 'fail');

  const testnetReuse = normalizeHyperliquidPositionSnapshot({
    configured: true,
    network: 'testnet',
    addressSource: 'env',
    addressMasked: '0x3936...e181',
    agentAddressMasked: '0x3936...e181',
    agentAuthorized: true,
    agentIsMainWallet: true,
    perpState: null,
    spotState: null,
  });
  const testnetAudit = evaluateLaunchPositionAudit(testnetReuse, baseHealth);
  assert.equal(testnetAudit.overallStatus, 'caution');
  assert.equal(testnetAudit.items.find((i) => i.id === 'audit-credentials')?.verdict, 'warn');
});

test('normalizeHyperliquidPositionSnapshot avoids double-counting equity and false 100% margin breaker on Unified Accounts', () => {
  const snap = normalizeHyperliquidPositionSnapshot({
    configured: true,
    network: 'testnet',
    addressSource: 'env',
    addressMasked: '0x3936...e181',
    agentAddressMasked: '0x3936...e181',
    agentAuthorized: true,
    agentIsMainWallet: true,
    perpState: {
      marginSummary: {
        accountValue: '100.04',
        totalNtlPos: '200.09',
        totalMarginUsed: '100.04',
      },
      assetPositions: [
        {
          position: {
            coin: 'BTC',
            szi: '-0.00165',
            entryPx: '60667.6',
            positionValue: '100.13',
            marginUsed: '50.06',
            unrealizedPnl: '-0.03',
            liquidationPx: '626512.23',
            leverage: { type: 'cross', value: 2 },
          },
        },
        {
          position: {
            coin: 'SOL',
            szi: '1.41',
            entryPx: '70.892',
            positionValue: '99.96',
            marginUsed: '49.98',
            unrealizedPnl: '0.00',
            liquidationPx: null,
            leverage: { type: 'cross', value: 2 },
          },
        },
      ],
    },
    spotState: {
      balances: [
        { coin: 'USDC', total: '951.56', hold: '100.05' },
        { coin: 'HYPE', total: '0.219846', hold: '0' },
      ],
    },
    spotPricesUsd: { HYPE: 167.59 },
    perpMarkPrices: { BTC: 60684, SOL: 70.893 },
  });

  // Equity should NOT double-count the $100.04 allocated from Spot USDC hold
  assert.ok(snap.riskSummary.totalEquityUsd > 980 && snap.riskSummary.totalEquityUsd < 995);
  // Real margin utilization is ~$100.04 / $951.53 ≈ 10.5%, NOT 100%
  assert.ok(
    snap.riskSummary.marginUtilizationPct > 9 && snap.riskSummary.marginUtilizationPct < 12,
  );
  assert.ok(snap.riskSummary.effectiveLeverage > 0.15 && snap.riskSummary.effectiveLeverage < 0.25);
  assert.notEqual(snap.riskSummary.circuitBreakerStatus, 'tripped');
});

test('evaluateLaunchPositionAudit shows pending unlock warn (not false missing-address block) when server is configured but token is locked', () => {
  const audit = evaluateLaunchPositionAudit(null, {
    ok: true,
    hlMainConfigured: true,
    hlAgentConfigured: true,
    hlMainFormatWarning: null,
    hlAgentFormatWarning: null,
    metrics: {
      totalRequests: 20,
      error5xxCount: 0,
      rateLimited429Count: 0,
      upstreamRetries: 0,
      upstreamFallbacks: 0,
      p50LatencyMs: 25,
      p95LatencyMs: 50,
    },
  });
  const credItem = audit.items.find((i) => i.id === 'audit-credentials');
  assert.equal(credItem?.verdict, 'warn');
  assert.match(credItem?.metricText ?? '', /待令牌解锁/);
  assert.doesNotMatch(credItem?.actionHint ?? '', /Testnet/);
  assert.equal(audit.items.find((i) => i.id === 'audit-margin')?.metricText, '待解锁拉取');
  assert.equal(audit.items.find((i) => i.id === 'audit-leverage-liq')?.metricText, '待解锁拉取');
  assert.equal(audit.items.find((i) => i.id === 'audit-delta-hedge')?.metricText, '待解锁拉取');
  assert.match(audit.items.find((i) => i.id === 'audit-orders-safety')?.metricText ?? '', /待拉取/);
  assert.equal(audit.overallStatus, 'caution');
  assert.equal(audit.failCount, 0);
});

test('normalizeHyperliquidPositionSnapshot flags Unified Account when flat with $0 Perp and USDC in Spot', () => {
  const snap = normalizeHyperliquidPositionSnapshot({
    configured: true,
    network: 'testnet',
    addressSource: 'env',
    addressMasked: '0x3936...e181',
    agentAddressMasked: '0x3936...e181',
    agentAuthorized: true,
    agentIsMainWallet: true,
    userAbstraction: 'unifiedAccount',
    perpState: {
      marginSummary: {
        accountValue: '0.0',
        totalNtlPos: '0.0',
        totalMarginUsed: '0.0',
      },
      withdrawable: '0.0',
      assetPositions: [],
    },
    spotState: {
      balances: [
        { coin: 'USDC', total: '955.25', hold: '0.0' },
        { coin: 'HYPE', total: '0.219846', hold: '0.0' },
      ],
    },
    spotPricesUsd: { HYPE: 160 },
  });

  assert.equal(snap.isUnifiedAccount, true);
  assert.equal(snap.userAbstraction, 'unifiedAccount');
  assert.equal(snap.riskSummary.perpAccountValueUsd, 0);
  assert.equal(snap.riskSummary.spotUsdcTotal, 955.25);
  assert.equal(snap.riskSummary.marginUtilizationPct, 0);
  assert.equal(snap.riskSummary.circuitBreakerStatus, 'nominal');
  assert.ok(snap.riskSummary.totalEquityUsd > 985 && snap.riskSummary.totalEquityUsd < 995);
});

test('evaluateLaunchPositionAudit passes controlled 4x-5x leverage with safe liquidation distance and flags >5x / >8x', () => {
  const baseHealth = {
    ok: true,
    uptimeSec: 60,
    memoryRssMb: 200,
    hlMainConfigured: true,
    hlAgentConfigured: true,
    metrics: {
      totalRequests: 10,
      error5xxCount: 0,
      rateLimited429Count: 0,
      upstreamRetries: 0,
      upstreamFallbacks: 0,
      p50LatencyMs: 30,
      p95LatencyMs: 60,
    },
  };

  const buildSnapWithLev = (lev: number) =>
    normalizeHyperliquidPositionSnapshot({
      configured: true,
      network: 'testnet',
      addressSource: 'env',
      addressMasked: '0x3936...e181',
      agentAddressMasked: '0x1111...2222',
      agentAuthorized: true,
      agentIsMainWallet: false,
      perpState: {
        marginSummary: { accountValue: '1000', totalNtlPos: '800', totalMarginUsed: '200' },
        withdrawable: '800',
        assetPositions: [
          {
            position: {
              coin: 'BTC',
              szi: '0.01',
              entryPx: '80000',
              positionValue: '800',
              marginUsed: '200',
              liquidationPx: '50000', // 37.5% buffer
              leverage: { type: 'cross', value: lev },
            },
          },
        ],
      },
      spotState: { balances: [] },
      perpMarkPrices: { BTC: 80000 },
    });

  const snap4x = buildSnapWithLev(4);
  assert.equal(snap4x.positions[0].riskLevel, 'safe');
  const audit4x = evaluateLaunchPositionAudit(snap4x, baseHealth);
  assert.equal(audit4x.items.find((i) => i.id === 'audit-leverage-liq')?.verdict, 'pass');

  const snap6x = buildSnapWithLev(6);
  assert.equal(snap6x.positions[0].riskLevel, 'warn');
  const audit6x = evaluateLaunchPositionAudit(snap6x, baseHealth);
  assert.equal(audit6x.items.find((i) => i.id === 'audit-leverage-liq')?.verdict, 'warn');

  const snap9x = buildSnapWithLev(9);
  assert.equal(snap9x.positions[0].riskLevel, 'critical');
  const audit9x = evaluateLaunchPositionAudit(snap9x, baseHealth);
  assert.equal(audit9x.items.find((i) => i.id === 'audit-leverage-liq')?.verdict, 'fail');
});

test('evaluateLaunchPositionAudit reports only triggered SLO warning conditions', () => {
  const latencyOnly = evaluateLaunchPositionAudit(null, {
    ok: true,
    hlMainConfigured: true,
    hlAgentConfigured: true,
    metrics: {
      totalRequests: 10,
      error5xxCount: 0,
      rateLimited429Count: 0,
      upstreamRetries: 0,
      upstreamFallbacks: 0,
      p50LatencyMs: 200,
      p95LatencyMs: 1166,
    },
  }).items.find((i) => i.id === 'audit-server-slo');
  assert.equal(latencyOnly?.verdict, 'warn');
  assert.match(latencyOnly?.detail ?? '', /P95 \(1166ms\) 超过 800ms/);
  assert.doesNotMatch(latencyOnly?.detail ?? '', /0 次 5xx/);

  const errOnly = evaluateLaunchPositionAudit(null, {
    ok: true,
    hlMainConfigured: true,
    hlAgentConfigured: true,
    metrics: {
      totalRequests: 10,
      error5xxCount: 2,
      rateLimited429Count: 0,
      upstreamRetries: 0,
      upstreamFallbacks: 0,
      p50LatencyMs: 50,
      p95LatencyMs: 120,
    },
  }).items.find((i) => i.id === 'audit-server-slo');
  assert.equal(errOnly?.verdict, 'warn');
  assert.match(errOnly?.detail ?? '', /存在 2 次 5xx 错误/);
  assert.doesNotMatch(errOnly?.detail ?? '', /超过 800ms/);

  const both = evaluateLaunchPositionAudit(null, {
    ok: true,
    hlMainConfigured: true,
    hlAgentConfigured: true,
    metrics: {
      totalRequests: 10,
      error5xxCount: 3,
      rateLimited429Count: 0,
      upstreamRetries: 0,
      upstreamFallbacks: 0,
      p50LatencyMs: 300,
      p95LatencyMs: 950,
    },
  }).items.find((i) => i.id === 'audit-server-slo');
  assert.equal(both?.verdict, 'warn');
  assert.match(both?.detail ?? '', /P95 \(950ms\) 超过 800ms且存在 3 次 5xx 错误/);
});


