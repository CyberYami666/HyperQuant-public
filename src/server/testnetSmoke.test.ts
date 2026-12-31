import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSafeSmokeOrderSpec,
  isUnifiedAccountMode,
  maskEthAddress,
  normalizeEthAddress,
  normalizePrivateKeyHex,
  summarizeAccountLedgerUpdates,
  summarizeHyperCoreBridgeRejections,
} from './testnetSmoke';

test('normalizeEthAddress and normalizePrivateKeyHex validate and normalize hex credentials safely', () => {
  assert.equal(normalizeEthAddress('0x1234567890abcdef1234567890abcdef12345678'), '0x1234567890abcdef1234567890abcdef12345678');
  assert.equal(normalizeEthAddress('not-an-address'), null);

  const raw64 = 'a'.repeat(64);
  assert.equal(normalizePrivateKeyHex(raw64), `0x${raw64}`);
  assert.equal(normalizePrivateKeyHex(`  0x${raw64}  `), `0x${raw64}`);
  assert.equal(normalizePrivateKeyHex('0x1234'), null);
  assert.equal(maskEthAddress('0x1234567890abcdef1234567890abcdef12345678'), '0x1234...5678');
});

test('computeSafeSmokeOrderSpec builds valid Hyperliquid precision orders clearing $10 minimum notional', () => {
  const ethOrder = computeSafeSmokeOrderSpec({
    markPx: 1756,
    bestBid: 1755,
    szDecimals: 4,
  });
  assert.ok(ethOrder);
  assert.ok(Number(ethOrder.limitPx) < 1755);
  assert.ok(ethOrder.notionalUsd >= 15);
  assert.equal(ethOrder.sz.includes('e'), false);

  const btcOrder = computeSafeSmokeOrderSpec({
    markPx: 62750,
    bestBid: 62749,
    szDecimals: 5,
  });
  assert.ok(btcOrder);
  assert.ok(btcOrder.notionalUsd >= 15);
  assert.equal((btcOrder.limitPx.split('.')[1] ?? '').length <= 1, true);
});

test('summarizeHyperCoreBridgeRejections aggregates blocked USDC transfers and warns when mainnet user is missing', () => {
  const user = '0x3936c3Ba281Bb1b951Dc0CaA0bf170fc79B9e181';
  const summary = summarizeHyperCoreBridgeRejections({
    userAddress: user,
    mainnetRole: 'missing',
    bridgeSystemTxs: [
      {
        time: 1795771917037,
        block: 790530746,
        hash: '0x6818',
        error: null,
        action: { type: 'SystemSpotSendAction', destination: user, token: 0, wei: 4242000000 },
      },
      {
        time: 1795771917383,
        block: 790530752,
        hash: '0xab32',
        error: 'Can only transfer up to 1000 USDC to HyperCore per mainnet user',
        action: { type: 'SystemSpotSendAction', destination: user, token: 0, wei: 4242000000 },
      },
      {
        time: 1795773631394,
        block: 790549851,
        hash: '0x11dc',
        error: 'Can only transfer up to 1000 USDC to HyperCore per mainnet user',
        action: { type: 'SystemSpotSendAction', destination: user, token: 0, wei: 1000000000 },
      },
      {
        time: 1795773639999,
        block: 790549900,
        hash: '0xother',
        error: 'Can only transfer up to 1000 USDC to HyperCore per mainnet user',
        action: { type: 'SystemSpotSendAction', destination: '0x0000000000000000000000000000000000000001', token: 0, wei: 99900000000 },
      },
    ],
    coreDepositTxs: [
      {
        time: 1795773479558,
        block: 790548266,
        hash: '0xc774',
        error: 'Can only transfer up to 1000 USDC to HyperCore per mainnet user',
        action: { type: 'SystemSendAssetAction', destination: user, token: 0, wei: 10800000000 },
      },
    ],
  });

  assert.equal(summary.mainnetActivated, false);
  assert.equal(summary.totalRejectedUsdc, 160.42);
  assert.equal(summary.rejections.length, 3);
  assert.equal(summary.rejections[0].amountUsdc, 10);
  assert.equal(summary.rejections[1].bridgeKind, 'perp_core_deposit');
  assert.ok(summary.headline.includes('160.42 USDC'));
});

test('isUnifiedAccountMode and summarizeAccountLedgerUpdates parse Hyperliquid ledger updates newest-first', () => {
  assert.equal(isUnifiedAccountMode('unifiedAccount'), true);
  assert.equal(isUnifiedAccountMode('portfolioMargin'), true);
  assert.equal(isUnifiedAccountMode('default'), false);
  assert.equal(isUnifiedAccountMode(null), false);

  const user = '0x3936c3Ba281Bb1b951Dc0CaA0bf170fc79B9e181';
  const events = summarizeAccountLedgerUpdates(
    [
      {
        time: 1700000001000,
        delta: {
          type: 'internalTransfer',
          usdc: '1000.0',
          user: '0xe973105a27e17350500926ae664dfcfe6006d924',
          destination: user.toLowerCase(),
        },
      },
      {
        time: 1700000002000,
        delta: {
          type: 'accountClassTransfer',
          usdc: '250.5',
          toPerp: false,
        },
      },
      {
        time: 1700000003000,
        delta: {
          type: 'liquidation',
          liquidatedNtlPos: '120.25',
        },
      },
    ],
    user,
  );

  assert.equal(events.length, 3);
  assert.equal(events[0].type, 'liquidation');
  assert.match(events[0].summary, /强平清算/);
  assert.equal(events[1].type, 'accountClassTransfer');
  assert.match(events[1].summary, /Perp → Spot 划转 \$250\.50/);
  assert.equal(events[2].type, 'internalTransfer');
  assert.match(events[2].summary, /L1 内部转入 \+\$1000\.00/);
});
