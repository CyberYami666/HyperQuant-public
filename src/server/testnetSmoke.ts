import { formatHyperliquidPrice } from './testnetProbe';

export interface BridgeRejectionRecord {
  time: number;
  block: number;
  hash: string;
  bridgeKind: 'spot_bridge' | 'perp_core_deposit';
  amountUsdc: number;
  error: string;
}

export interface BridgeDiagnosticsSummary {
  mainnetRole: string;
  mainnetActivated: boolean;
  totalRejectedUsdc: number;
  rejections: BridgeRejectionRecord[];
  headline: string;
  recoveryAdvice: string;
}

export type UserAbstractionMode = 'unifiedAccount' | 'portfolioMargin' | 'disabled' | 'default';

export interface AccountLedgerEvent {
  time: number;
  type: string;
  amountUsd: number | null;
  summary: string;
}

export interface TestnetAccountSnapshot {
  configured: boolean;
  network: 'mainnet' | 'testnet';
  mainAddressMasked: string | null;
  agentAddressMasked: string | null;
  agentAuthorized: boolean | null;
  mainnetRole?: string | null;
  userAbstraction?: UserAbstractionMode | null;
  effectiveMarginUsd?: number;
  perpAccountValueUsd: number;
  perpWithdrawableUsd: number;
  perpTotalMarginUsedUsd: number;
  spotUsdcTotal: number;
  spotUsdcHold: number;
  spotOtherBalances: Array<{ coin: string; total: number }>;
  vaultEquityUsd: number;
  subAccountsCount: number;
  openOrdersCount: number;
  positionsCount: number;
  bridgeDiagnostics?: BridgeDiagnosticsSummary | null;
  recentLedgerEvents?: AccountLedgerEvent[];
  checkedAt: number;
  error?: string;
}

export interface TestnetSmokeReport {
  ok: boolean;
  network: 'mainnet' | 'testnet';
  coin: string;
  assetIndex: number;
  checkedAt: number;
  latencyMs: number;
  mainAddressMasked: string;
  agentAddressMasked: string;
  agentAuthorized: boolean;
  accountBefore: {
    perpAccountValueUsd: number;
    perpWithdrawableUsd: number;
    spotUsdcTotal: number;
    openOrdersCount: number;
  };
  leverageCheck: {
    attempted: boolean;
    ok: boolean;
    message: string;
  };
  orderStep: {
    side: 'buy';
    tif: 'Alo';
    limitPx: string;
    sz: string;
    notionalUsd: number;
    status: 'resting_then_canceled' | 'filled' | 'rejected' | 'skipped';
    oid: number | null;
    verifiedInOpenOrders: boolean;
    cancelConfirmed: boolean;
    remainingOpenOrders: number;
    message: string;
  };
  scheduleCancelCheck: {
    supported: boolean;
    message: string;
  };
}

export function maskEthAddress(address: string): string {
  const trimmed = address.trim();
  if (!trimmed || trimmed.length < 12) return '****';
  return `${trimmed.slice(0, 6)}...${trimmed.slice(-4)}`;
}

export function normalizeEthAddress(raw: string | undefined): `0x${string}` | null {
  const trimmed = (raw ?? '').trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed)) return null;
  return trimmed as `0x${string}`;
}

export function normalizePrivateKeyHex(raw: string | undefined): `0x${string}` | null {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return null;
  const candidate = trimmed.startsWith('0x') ? trimmed : `0x${trimmed}`;
  if (!/^0x[a-fA-F0-9]{64}$/.test(candidate)) return null;
  return candidate as `0x${string}`;
}

export function computeSafeSmokeOrderSpec(input: {
  markPx: number;
  bestBid: number;
  szDecimals: number;
  discountFactor?: number;
  targetNotionalUsd?: number;
}): {
  limitPx: string;
  sz: string;
  notionalUsd: number;
} | null {
  const {
    markPx,
    bestBid,
    szDecimals,
    discountFactor = 0.92,
    targetNotionalUsd = 15,
  } = input;

  const basePx = bestBid > 0 ? bestBid : markPx;
  if (!Number.isFinite(basePx) || basePx <= 0) return null;

  const rawLimitPx = basePx * discountFactor;
  const limitPx = formatHyperliquidPrice(rawLimitPx, szDecimals, false);
  const parsedLimitPx = Number(limitPx);
  if (!Number.isFinite(parsedLimitPx) || parsedLimitPx <= 0) return null;

  const decimals = Math.max(0, szDecimals);
  const step = 10 ** -decimals;
  const minStepsForNotional = Math.ceil(targetNotionalUsd / parsedLimitPx / step);
  const rawSz = Math.max(1, minStepsForNotional) * step;
  const sz = rawSz.toFixed(decimals);
  const actualNotional = Number((Number(sz) * parsedLimitPx).toFixed(2));

  return {
    limitPx,
    sz,
    notionalUsd: actualNotional,
  };
}

interface RawBridgeExplorerTx {
  time?: unknown;
  block?: unknown;
  hash?: unknown;
  error?: unknown;
  action?: {
    type?: unknown;
    destination?: unknown;
    token?: unknown;
    wei?: unknown;
  };
}

export function summarizeHyperCoreBridgeRejections(input: {
  userAddress: string;
  mainnetRole: string;
  bridgeSystemTxs?: RawBridgeExplorerTx[];
  coreDepositTxs?: RawBridgeExplorerTx[];
}): BridgeDiagnosticsSummary {
  const userLower = input.userAddress.toLowerCase();
  const mainnetRole = input.mainnetRole || 'unknown';
  const mainnetActivated = mainnetRole !== 'missing' && mainnetRole !== 'unknown';

  const candidates = [
    ...(Array.isArray(input.bridgeSystemTxs) ? input.bridgeSystemTxs : []),
    ...(Array.isArray(input.coreDepositTxs) ? input.coreDepositTxs : []),
  ];

  const seenHashes = new Set<string>();
  const rejections: BridgeRejectionRecord[] = [];

  for (const tx of candidates) {
    const errText = typeof tx?.error === 'string' ? tx.error.trim() : '';
    if (!errText) continue;
    const actionType = String(tx?.action?.type ?? '');
    if (actionType !== 'SystemSpotSendAction' && actionType !== 'SystemSendAssetAction') continue;
    const destLower = String(tx?.action?.destination ?? '').toLowerCase();
    if (destLower !== userLower) continue;
    const tokenIdx = Number(tx?.action?.token ?? -1);
    if (tokenIdx !== 0) continue;

    const hash = String(tx?.hash ?? '');
    if (hash && seenHashes.has(hash)) continue;
    if (hash) seenHashes.add(hash);

    const wei = Number(tx?.action?.wei ?? 0);
    const amountUsdc = Number.isFinite(wei) && wei > 0 ? Number((wei / 1e8).toFixed(6)) : 0;
    if (amountUsdc <= 0) continue;

    rejections.push({
      time: Number(tx?.time ?? 0),
      block: Number(tx?.block ?? 0),
      hash,
      bridgeKind: actionType === 'SystemSendAssetAction' ? 'perp_core_deposit' : 'spot_bridge',
      amountUsdc,
      error: errText,
    });
  }

  rejections.sort((a, b) => b.time - a.time);
  const totalRejectedUsdc = Number(
    rejections.reduce((sum, item) => sum + item.amountUsdc, 0).toFixed(2),
  );

  let headline = '跨链桥接状态正常';
  let recoveryAdvice = '当前地址可正常使用 Testnet 保证金与合约签名流程。';

  if (totalRejectedUsdc > 0 && !mainnetActivated) {
    headline = `检测到 ${totalRejectedUsdc.toFixed(2)} USDC HyperEVM → HyperCore 跨链被 L1 拦截（Mainnet 角色为 missing）`;
    recoveryAdvice =
      'Hyperliquid Testnet L1 对 HyperEVM CoreDepositWallet 跨链实施 Mainnet 地址反女巫限制（Can only transfer up to 1000 USDC to HyperCore per mainnet user）。未在 Mainnet 激活过该地址时，HyperEVM 扣款会成功但资金滞留在系统合约（0x2000...0000 / 0x0b80...c206）且无 EVM 退回入口。请先用同一地址在 Mainnet 完成一笔入金以激活（并解锁官方 Faucet 1,000 mock USDC），或让已持仓 Testnet 账户通过 L1 内部转账 usdSend 发送至少 2 USDC 至该地址继续实盘验证。';
  } else if (!mainnetActivated) {
    headline = '当前地址在 Mainnet 状态为 missing（未激活），请勿从 HyperEVM CoreDepositWallet 转入 USDC';
    recoveryAdvice =
      '未在 Mainnet 充值激活的地址直接走 CoreDepositWallet 会导致资金被 HyperCore L1 拦截滞留。建议先用同一地址在 Mainnet 激活，或使用 HyperCore L1 内部转账 usdSend 转入 Testnet USDC。';
  } else if (totalRejectedUsdc > 0) {
    headline = `检测到 ${totalRejectedUsdc.toFixed(2)} USDC 跨链 L1 异常拦截`;
    recoveryAdvice = `请核对单地址 1,000 USDC Testnet 跨链上限与最近一笔 L1 拒绝原因：${rejections[0]?.error ?? '未知错误'}`;
  }

  return {
    mainnetRole,
    mainnetActivated,
    totalRejectedUsdc,
    rejections: rejections.slice(0, 10),
    headline,
    recoveryAdvice,
  };
}

export function isUnifiedAccountMode(abstraction: string | null | undefined): boolean {
  return abstraction === 'unifiedAccount' || abstraction === 'portfolioMargin';
}

export function summarizeAccountLedgerUpdates(
  updates: unknown,
  userAddress: string,
  limit = 6,
): AccountLedgerEvent[] {
  if (!Array.isArray(updates) || updates.length === 0) return [];
  const userLower = userAddress.toLowerCase();
  const events: AccountLedgerEvent[] = [];

  for (const raw of updates) {
    if (!raw || typeof raw !== 'object') continue;
    const item = raw as { time?: unknown; delta?: Record<string, unknown> };
    const time = Number(item.time ?? 0);
    const delta = item.delta;
    if (!Number.isFinite(time) || time <= 0 || !delta || typeof delta !== 'object') continue;
    const type = String(delta.type ?? 'unknown');

    if (type === 'accountClassTransfer') {
      const usdc = Number(delta.usdc ?? 0);
      const toPerp = Boolean(delta.toPerp);
      events.push({
        time,
        type,
        amountUsd: Number.isFinite(usdc) ? Number(usdc.toFixed(2)) : null,
        summary: `${toPerp ? 'Spot → Perp' : 'Perp → Spot'} 划转 $${Number.isFinite(usdc) ? usdc.toFixed(2) : '0.00'}`,
      });
    } else if (type === 'deposit') {
      const usdc = Number(delta.usdc ?? 0);
      events.push({
        time,
        type,
        amountUsd: Number.isFinite(usdc) ? Number(usdc.toFixed(2)) : null,
        summary: `链上充值 +$${Number.isFinite(usdc) ? usdc.toFixed(2) : '0.00'} USDC`,
      });
    } else if (type === 'withdraw') {
      const usdc = Number(delta.usdc ?? 0);
      events.push({
        time,
        type,
        amountUsd: Number.isFinite(usdc) ? Number((-Math.abs(usdc)).toFixed(2)) : null,
        summary: `链上提现 -$${Number.isFinite(usdc) ? Math.abs(usdc).toFixed(2) : '0.00'} USDC`,
      });
    } else if (type === 'internalTransfer') {
      const usdc = Number(delta.usdc ?? 0);
      const dest = String(delta.destination ?? '').toLowerCase();
      const incoming = dest === userLower;
      events.push({
        time,
        type,
        amountUsd: Number.isFinite(usdc)
          ? Number((incoming ? usdc : -usdc).toFixed(2))
          : null,
        summary: incoming
          ? `L1 内部转入 +$${Number.isFinite(usdc) ? usdc.toFixed(2) : '0.00'} USDC`
          : `L1 内部转出 -$${Number.isFinite(usdc) ? usdc.toFixed(2) : '0.00'} USDC`,
      });
    } else if (type === 'send') {
      const amount = Number(delta.usdcValue ?? delta.amount ?? 0);
      const token = String(delta.token ?? 'USDC');
      const srcDex = String(delta.sourceDex ?? '') || 'Perp';
      const dstDex = String(delta.destinationDex ?? '') || 'Perp';
      const dest = String(delta.destination ?? '').toLowerCase();
      const isSelf = dest === userLower;
      events.push({
        time,
        type,
        amountUsd: Number.isFinite(amount)
          ? Number((isSelf ? amount : -amount).toFixed(2))
          : null,
        summary: isSelf
          ? `${srcDex} → ${dstDex} 划转 $${Number.isFinite(amount) ? amount.toFixed(2) : '0.00'} ${token}`
          : `发送 $${Number.isFinite(amount) ? amount.toFixed(2) : '0.00'} ${token} 至 ${maskEthAddress(dest)}`,
      });
    } else if (type === 'liquidation') {
      const ntl = Number(delta.liquidatedNtlPos ?? 0);
      events.push({
        time,
        type,
        amountUsd: Number.isFinite(ntl) ? Number((-Math.abs(ntl)).toFixed(2)) : null,
        summary: `触发强平清算 · 清算名义 $${Number.isFinite(ntl) ? ntl.toFixed(2) : '0.00'}`,
      });
    } else if (type === 'vaultDeposit' || type === 'vaultWithdraw' || type === 'vaultCreate') {
      const usdc = Number(delta.usdc ?? 0);
      events.push({
        time,
        type,
        amountUsd: Number.isFinite(usdc) ? Number(usdc.toFixed(2)) : null,
        summary: `${type === 'vaultWithdraw' ? '金库赎回' : '金库存入'} $${Number.isFinite(usdc) ? usdc.toFixed(2) : '0.00'}`,
      });
    } else if (type === 'spotTransfer') {
      const val = Number(delta.usdcValue ?? delta.amount ?? 0);
      const token = String(delta.token ?? 'USDC');
      const dest = String(delta.destination ?? '').toLowerCase();
      const incoming = dest === userLower;
      events.push({
        time,
        type,
        amountUsd: Number.isFinite(val) ? Number((incoming ? val : -val).toFixed(2)) : null,
        summary: `${incoming ? '现货转入' : '现货转出'} ${token} ($${Number.isFinite(val) ? val.toFixed(2) : '0.00'})`,
      });
    }
  }

  return events.sort((a, b) => b.time - a.time).slice(0, Math.max(1, limit));
}
