export type PositionNetwork = 'testnet' | 'mainnet';
export type PositionSide = 'long' | 'short';
export type PositionRiskLevel = 'safe' | 'warn' | 'critical';
export type CircuitBreakerStatus = 'nominal' | 'warning' | 'tripped';
export type AuditVerdict = 'pass' | 'warn' | 'fail';

export interface LivePerpPosition {
  coin: string;
  side: PositionSide;
  size: number;
  absSize: number;
  entryPx: number;
  markPx: number;
  liquidationPx: number | null;
  liqDistancePct: number | null;
  positionValueUsd: number;
  marginUsedUsd: number;
  leverageValue: number;
  leverageType: 'cross' | 'isolated';
  unrealizedPnlUsd: number;
  returnOnEquityPct: number;
  cumFundingSinceOpenUsd: number;
  riskLevel: PositionRiskLevel;
  riskReason: string;
}

export interface LiveSpotBalance {
  coin: string;
  total: number;
  hold: number;
  available: number;
  priceUsd: number;
  valueUsd: number;
}

export interface LiveOpenOrder {
  coin: string;
  oid: number;
  side: 'buy' | 'sell';
  limitPx: number;
  sz: number;
  notionalUsd: number;
  reduceOnly: boolean;
  timestamp: number;
}

export interface DeltaHedgeRow {
  coin: string;
  spotCoin: string | null;
  spotQty: number;
  perpQty: number;
  markPx: number;
  netDeltaQty: number;
  netDeltaUsd: number;
  grossLegUsd: number;
  hedgeDriftPct: number;
  hedgeStatus: 'hedged' | 'drift_warn' | 'unhedged';
  statusLabel: string;
}

export interface PositionRiskSummary {
  totalEquityUsd: number;
  perpAccountValueUsd: number;
  perpWithdrawableUsd: number;
  perpMarginUsedUsd: number;
  spotTotalValueUsd: number;
  spotUsdcTotal: number;
  totalNotionalUsd: number;
  netExposureUsd: number;
  effectiveLeverage: number;
  marginUtilizationPct: number;
  totalUnrealizedPnlUsd: number;
  totalCumFundingSinceOpenUsd: number;
  maxPositionLeverage: number;
  minLiqDistancePct: number | null;
  maxHedgeDriftPct: number;
  openPositionsCount: number;
  openOrdersCount: number;
  circuitBreakerStatus: CircuitBreakerStatus;
  circuitBreakerReason: string;
}

export interface PositionSnapshotResponse {
  configured: boolean;
  isDemo: boolean;
  network: PositionNetwork;
  addressSource: 'env' | 'watch' | 'demo' | 'none';
  addressMasked: string | null;
  agentAddressMasked: string | null;
  agentAuthorized: boolean | null;
  agentIsMainWallet: boolean | null;
  userAbstraction?: string | null;
  isUnifiedAccount?: boolean;
  checkedAt: number;
  latencyMs: number;
  positions: LivePerpPosition[];
  spotBalances: LiveSpotBalance[];
  openOrders: LiveOpenOrder[];
  deltaHedges: DeltaHedgeRow[];
  riskSummary: PositionRiskSummary;
  error?: string;
}

export interface HealthSnapshotForAudit {
  ok: boolean;
  env?: string;
  uptimeSec?: number;
  memoryRssMb?: number;
  aiConfigured?: boolean;
  hlMainConfigured?: boolean;
  hlAgentConfigured?: boolean;
  hlMainFormatWarning?: string | null;
  hlAgentFormatWarning?: string | null;
  hlNetwork?: string;
  allowMainnetTrading?: boolean;
  metrics?: {
    totalRequests: number;
    error5xxCount: number;
    rateLimited429Count: number;
    upstreamRetries: number;
    upstreamFallbacks: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
  };
}

export interface LaunchAuditItem {
  id: string;
  category: 'account' | 'risk' | 'hedge' | 'infra';
  title: string;
  verdict: AuditVerdict;
  metricText: string;
  detail: string;
  actionHint: string;
}

export interface LaunchAuditSummary {
  overallStatus: 'ready' | 'caution' | 'blocked';
  headline: string;
  passCount: number;
  warnCount: number;
  failCount: number;
  items: LaunchAuditItem[];
}

export const MARGIN_WARN_PCT = 50;
export const MARGIN_BREAKER_PCT = 65;
export const DELTA_DRIFT_WARN_PCT = 3;
export const DELTA_DRIFT_BREAKER_PCT = 5;
export const LIQ_DISTANCE_WARN_PCT = 20;
export const LIQ_DISTANCE_CRITICAL_PCT = 12;
export const LEVERAGE_SAFE_MAX = 5;
export const LEVERAGE_CRITICAL_MAX = 8;

export function normalizeSpotBaseSymbol(spotCoin: string): string {
  const clean = spotCoin.trim().toUpperCase();
  if (clean.startsWith('U') && clean.length >= 4 && clean !== 'USDC' && clean !== 'USDT') {
    return clean.slice(1);
  }
  return clean;
}

export interface RawPerpAssetPosition {
  position?: {
    coin?: string;
    szi?: string;
    entryPx?: string | null;
    positionValue?: string;
    unrealizedPnl?: string;
    returnOnEquity?: string;
    liquidationPx?: string | null;
    marginUsed?: string;
    leverage?: {
      type?: string;
      value?: number | string;
    };
    cumFunding?: {
      allTime?: string;
      sinceOpen?: string;
      sinceChange?: string;
    };
  };
}

export interface RawSpotBalance {
  coin?: string;
  total?: string;
  hold?: string;
  entryNtl?: string;
}

export interface RawOpenOrder {
  coin?: string;
  oid?: number;
  side?: string;
  limitPx?: string;
  sz?: string;
  reduceOnly?: boolean;
  timestamp?: number;
}

export function computeLiqDistancePct(
  markPx: number,
  liquidationPx: number | null,
  side: PositionSide,
): number | null {
  if (!Number.isFinite(markPx) || markPx <= 0) return null;
  if (liquidationPx === null || !Number.isFinite(liquidationPx) || liquidationPx <= 0) return null;
  const dist =
    side === 'long'
      ? ((markPx - liquidationPx) / markPx) * 100
      : ((liquidationPx - markPx) / markPx) * 100;
  return Number(Math.max(0, dist).toFixed(2));
}

export function classifyPositionRisk(input: {
  leverageValue: number;
  liqDistancePct: number | null;
}): { riskLevel: PositionRiskLevel; riskReason: string } {
  const { leverageValue, liqDistancePct } = input;
  if (
    (liqDistancePct !== null && liqDistancePct < LIQ_DISTANCE_CRITICAL_PCT) ||
    leverageValue > LEVERAGE_CRITICAL_MAX
  ) {
    return {
      riskLevel: 'critical',
      riskReason:
        liqDistancePct !== null && liqDistancePct < LIQ_DISTANCE_CRITICAL_PCT
          ? `距强平价仅 ${liqDistancePct.toFixed(1)}%（< ${LIQ_DISTANCE_CRITICAL_PCT}% 危险线）`
          : `杠杆 ${leverageValue.toFixed(1)}x 超过 ${LEVERAGE_CRITICAL_MAX}x 强风控红线`,
    };
  }
  if (
    (liqDistancePct !== null && liqDistancePct < LIQ_DISTANCE_WARN_PCT) ||
    leverageValue > LEVERAGE_SAFE_MAX
  ) {
    return {
      riskLevel: 'warn',
      riskReason:
        liqDistancePct !== null && liqDistancePct < LIQ_DISTANCE_WARN_PCT
          ? `强平缓冲 ${liqDistancePct.toFixed(1)}% 偏窄，建议补足保证金或减仓`
          : `杠杆 ${leverageValue.toFixed(1)}x 高于可控风控建议上限 (${LEVERAGE_SAFE_MAX}x)`,
    };
  }
  return {
    riskLevel: 'safe',
    riskReason: '杠杆与强平缓冲均在安全边界内',
  };
}

export function normalizeHyperliquidPositionSnapshot(input: {
  configured: boolean;
  isDemo?: boolean;
  network: PositionNetwork;
  addressSource: 'env' | 'watch' | 'demo' | 'none';
  addressMasked: string | null;
  agentAddressMasked: string | null;
  agentAuthorized: boolean | null;
  agentIsMainWallet?: boolean | null;
  userAbstraction?: string | null;
  checkedAt?: number;
  latencyMs?: number;
  perpState: {
    marginSummary?: {
      accountValue?: string;
      totalNtlPos?: string;
      totalMarginUsed?: string;
    };
    crossMarginSummary?: {
      accountValue?: string;
      totalMarginUsed?: string;
    };
    withdrawable?: string;
    assetPositions?: RawPerpAssetPosition[];
  } | null;
  spotState: {
    balances?: RawSpotBalance[];
  } | null;
  openOrders?: RawOpenOrder[];
  perpMarkPrices?: Record<string, number>;
  spotPricesUsd?: Record<string, number>;
  error?: string;
}): PositionSnapshotResponse {
  const markMap = input.perpMarkPrices ?? {};
  const spotPriceMap = input.spotPricesUsd ?? {};

  const perpAccountValueUsd = Number(input.perpState?.marginSummary?.accountValue ?? 0) || 0;
  const perpWithdrawableUsd = Number(input.perpState?.withdrawable ?? 0) || 0;
  const perpMarginUsedUsd = Number(input.perpState?.marginSummary?.totalMarginUsed ?? 0) || 0;

  const positions: LivePerpPosition[] = [];
  for (const raw of input.perpState?.assetPositions ?? []) {
    const p = raw?.position;
    if (!p?.coin) continue;
    const size = Number(p.szi ?? 0);
    if (!Number.isFinite(size) || Math.abs(size) <= 1e-12) continue;

    const side: PositionSide = size > 0 ? 'long' : 'short';
    const absSize = Math.abs(size);
    const entryPx = Number(p.entryPx ?? 0) || 0;
    const rawValue = Math.abs(Number(p.positionValue ?? 0)) || 0;
    const fallbackMark = absSize > 0 && rawValue > 0 ? rawValue / absSize : entryPx;
    const markPx = markMap[p.coin] && markMap[p.coin] > 0 ? markMap[p.coin] : fallbackMark;
    const positionValueUsd = rawValue > 0 ? rawValue : absSize * markPx;

    const liqRaw = p.liquidationPx !== null && p.liquidationPx !== undefined ? Number(p.liquidationPx) : NaN;
    const liquidationPx = Number.isFinite(liqRaw) && liqRaw > 0 ? liqRaw : null;
    const liqDistancePct = computeLiqDistancePct(markPx, liquidationPx, side);

    const marginUsedUsd = Number(p.marginUsed ?? 0) || 0;
    const leverageValue =
      Number(p.leverage?.value ?? 0) ||
      (marginUsedUsd > 0 ? Number((positionValueUsd / marginUsedUsd).toFixed(2)) : 1);
    const leverageType: 'cross' | 'isolated' =
      p.leverage?.type === 'isolated' ? 'isolated' : 'cross';

    const unrealizedPnlUsd = Number(p.unrealizedPnl ?? 0) || 0;
    const rawRoe = Number(p.returnOnEquity ?? NaN);
    const returnOnEquityPct = Number.isFinite(rawRoe)
      ? Number((rawRoe * 100).toFixed(2))
      : marginUsedUsd > 0
        ? Number(((unrealizedPnlUsd / marginUsedUsd) * 100).toFixed(2))
        : 0;

    // Hyperliquid cumFunding.sinceOpen: positive = paid by user, negative = received by user
    // Normalize so positive = net received by user, negative = net paid
    const rawSinceOpen = Number(p.cumFunding?.sinceOpen ?? 0) || 0;
    const cumFundingSinceOpenUsd = Number((-rawSinceOpen).toFixed(4));

    const { riskLevel, riskReason } = classifyPositionRisk({ leverageValue, liqDistancePct });

    positions.push({
      coin: p.coin,
      side,
      size,
      absSize,
      entryPx,
      markPx,
      liquidationPx,
      liqDistancePct,
      positionValueUsd: Number(positionValueUsd.toFixed(2)),
      marginUsedUsd: Number(marginUsedUsd.toFixed(2)),
      leverageValue: Number(leverageValue.toFixed(2)),
      leverageType,
      unrealizedPnlUsd: Number(unrealizedPnlUsd.toFixed(4)),
      returnOnEquityPct,
      cumFundingSinceOpenUsd,
      riskLevel,
      riskReason,
    });
  }
  positions.sort((a, b) => b.positionValueUsd - a.positionValueUsd);

  const spotBalances: LiveSpotBalance[] = [];
  for (const b of input.spotState?.balances ?? []) {
    const coin = String(b.coin ?? '').trim();
    const total = Number(b.total ?? 0);
    const hold = Number(b.hold ?? 0);
    if (!coin || !Number.isFinite(total) || total <= 1e-9) continue;

    const normBase = normalizeSpotBaseSymbol(coin);
    const priceUsd =
      coin === 'USDC' || coin === 'USDT'
        ? 1
        : spotPriceMap[coin] || markMap[normBase] || (total > 0 ? Number(b.entryNtl ?? 0) / total : 0);
    const cleanPrice = Number.isFinite(priceUsd) && priceUsd > 0 ? priceUsd : 0;
    const valueUsd = Number((total * cleanPrice).toFixed(2));

    spotBalances.push({
      coin,
      total: Number(total.toFixed(6)),
      hold: Number(Math.max(0, hold).toFixed(6)),
      available: Number(Math.max(0, total - hold).toFixed(6)),
      priceUsd: cleanPrice,
      valueUsd,
    });
  }
  spotBalances.sort((a, b) => b.valueUsd - a.valueUsd);

  const openOrders: LiveOpenOrder[] = (input.openOrders ?? [])
    .map((o) => {
      const limitPx = Number(o.limitPx ?? 0) || 0;
      const sz = Number(o.sz ?? 0) || 0;
      return {
        coin: String(o.coin ?? ''),
        oid: Number(o.oid ?? 0),
        side: (o.side === 'B' || o.side === 'buy' ? 'buy' : 'sell') as 'buy' | 'sell',
        limitPx,
        sz,
        notionalUsd: Number((limitPx * sz).toFixed(2)),
        reduceOnly: Boolean(o.reduceOnly),
        timestamp: Number(o.timestamp ?? 0),
      };
    })
    .filter((o) => Boolean(o.coin) && o.sz > 0)
    .sort((a, b) => b.timestamp - a.timestamp);

  // Spot-Perp Delta Reconciliation
  const spotByNormalized = new Map<string, { spotCoin: string; qty: number; priceUsd: number }>();
  for (const sb of spotBalances) {
    if (sb.coin === 'USDC' || sb.coin === 'USDT') continue;
    const norm = normalizeSpotBaseSymbol(sb.coin);
    const prev = spotByNormalized.get(norm);
    spotByNormalized.set(norm, {
      spotCoin: prev ? `${prev.spotCoin}+${sb.coin}` : sb.coin,
      qty: (prev?.qty ?? 0) + sb.total,
      priceUsd: sb.priceUsd || prev?.priceUsd || 0,
    });
  }

  const allExposureCoins = new Set<string>([
    ...positions.map((p) => p.coin),
    ...Array.from(spotByNormalized.keys()),
  ]);

  const deltaHedges: DeltaHedgeRow[] = [];
  for (const coin of allExposureCoins) {
    const perp = positions.find((p) => p.coin === coin);
    const spot = spotByNormalized.get(coin);
    const spotQty = spot?.qty ?? 0;
    const perpQty = perp?.size ?? 0;
    const markPx = perp?.markPx || spot?.priceUsd || markMap[coin] || 0;
    const netDeltaQty = Number((spotQty + perpQty).toFixed(6));
    const netDeltaUsd = Number((netDeltaQty * markPx).toFixed(2));
    const grossLegUsd = Number((Math.max(Math.abs(spotQty), Math.abs(perpQty)) * markPx).toFixed(2));

    if (grossLegUsd < 1) continue;

    const hedgeDriftPct =
      grossLegUsd > 0 ? Number(((Math.abs(netDeltaUsd) / grossLegUsd) * 100).toFixed(2)) : 0;

    let hedgeStatus: DeltaHedgeRow['hedgeStatus'] = 'hedged';
    let statusLabel = 'Delta 中性已对冲';
    if (spotQty > 0 && perpQty < 0) {
      if (hedgeDriftPct >= DELTA_DRIFT_BREAKER_PCT) {
        hedgeStatus = 'unhedged';
        statusLabel = `对冲偏移 ${hedgeDriftPct.toFixed(1)}%（超 5% 熔断线）`;
      } else if (hedgeDriftPct >= DELTA_DRIFT_WARN_PCT) {
        hedgeStatus = 'drift_warn';
        statusLabel = `轻度偏移 ${hedgeDriftPct.toFixed(1)}%（建议再平衡）`;
      }
    } else if (perp && !spot) {
      hedgeStatus = 'unhedged';
      statusLabel = perp.side === 'short' ? '纯永续空头敞口（无现货对冲）' : '纯永续多头库存敞口';
    } else if (spot && !perp) {
      hedgeStatus = 'unhedged';
      statusLabel = '纯现货持仓（无永续空头对冲）';
    } else {
      hedgeStatus = 'unhedged';
      statusLabel = '同向叠加敞口（非对冲）';
    }

    deltaHedges.push({
      coin,
      spotCoin: spot?.spotCoin ?? null,
      spotQty: Number(spotQty.toFixed(6)),
      perpQty: Number(perpQty.toFixed(6)),
      markPx,
      netDeltaQty,
      netDeltaUsd,
      grossLegUsd,
      hedgeDriftPct,
      hedgeStatus,
      statusLabel,
    });
  }
  deltaHedges.sort((a, b) => Math.abs(b.netDeltaUsd) - Math.abs(a.netDeltaUsd));

  const spotTotalValueUsd = Number(
    spotBalances.reduce((sum, b) => sum + b.valueUsd, 0).toFixed(2),
  );
  const spotUsdcRow = spotBalances.find((b) => b.coin === 'USDC');
  const spotUsdcTotal = Number((spotUsdcRow?.total ?? 0).toFixed(2));
  const spotUsdcHold = Number((spotUsdcRow?.hold ?? 0).toFixed(2));
  const totalUnrealizedPnlUsd = Number(
    positions.reduce((sum, p) => sum + p.unrealizedPnlUsd, 0).toFixed(4),
  );
  // Hyperliquid Unified Account Abstraction holds Perp initial margin inside Spot USDC `hold`
  // while mirroring that exact allocated margin in `perpState.marginSummary.accountValue`.
  // When flat on a Unified Account, perpAccountValueUsd is $0 while idle USDC sits in Spot.
  const explicitUnified =
    input.userAbstraction === 'unifiedAccount' || input.userAbstraction === 'portfolioMargin';
  const inferredUnifiedSpotMargin =
    spotUsdcHold > 0 &&
    perpMarginUsedUsd > 0 &&
    spotUsdcHold >= perpMarginUsedUsd * 0.85 &&
    Math.abs(perpAccountValueUsd - perpMarginUsedUsd) <= Math.max(2, perpMarginUsedUsd * 0.05);
  const isUnifiedSpotMargin = explicitUnified || inferredUnifiedSpotMargin;
  const unifiedMarginOverlapUsd = isUnifiedSpotMargin
    ? Math.min(perpAccountValueUsd, spotUsdcHold)
    : 0;
  const effectiveMarginCollateralUsd = isUnifiedSpotMargin
    ? Math.max(perpAccountValueUsd, spotUsdcTotal + totalUnrealizedPnlUsd)
    : perpAccountValueUsd;

  const totalEquityUsd = Number(
    Math.max(0, perpAccountValueUsd + spotTotalValueUsd - unifiedMarginOverlapUsd).toFixed(2),
  );
  const totalNotionalUsd = Number(
    positions.reduce((sum, p) => sum + p.positionValueUsd, 0).toFixed(2),
  );
  const netExposureUsd = Number(
    deltaHedges.reduce((sum, h) => sum + h.netDeltaUsd, 0).toFixed(2),
  );
  const effectiveLeverage =
    effectiveMarginCollateralUsd > 0
      ? Number((totalNotionalUsd / effectiveMarginCollateralUsd).toFixed(2))
      : 0;
  const marginUtilizationPct =
    effectiveMarginCollateralUsd > 0
      ? Number(((perpMarginUsedUsd / effectiveMarginCollateralUsd) * 100).toFixed(2))
      : 0;
  const totalCumFundingSinceOpenUsd = Number(
    positions.reduce((sum, p) => sum + p.cumFundingSinceOpenUsd, 0).toFixed(4),
  );
  const maxPositionLeverage =
    positions.length > 0 ? Math.max(...positions.map((p) => p.leverageValue)) : 0;
  const liqDists = positions
    .map((p) => p.liqDistancePct)
    .filter((d): d is number => d !== null);
  const minLiqDistancePct = liqDists.length > 0 ? Math.min(...liqDists) : null;
  const maxHedgeDriftPct =
    deltaHedges.length > 0 ? Math.max(...deltaHedges.map((h) => h.hedgeDriftPct)) : 0;

  let circuitBreakerStatus: CircuitBreakerStatus = 'nominal';
  let circuitBreakerReason = '保证金水位与持仓强平缓冲均处于安全区间';

  const hasCriticalPos = positions.some((p) => p.riskLevel === 'critical');
  if (marginUtilizationPct >= MARGIN_BREAKER_PCT || hasCriticalPos) {
    circuitBreakerStatus = 'tripped';
    circuitBreakerReason =
      marginUtilizationPct >= MARGIN_BREAKER_PCT
        ? `保证金占用率 ${marginUtilizationPct.toFixed(1)}% 已触及 ${MARGIN_BREAKER_PCT}% 熔断线，须立即减仓或补充保证金`
        : '存在高危强平仓位，须立即介入风控';
  } else if (
    marginUtilizationPct >= MARGIN_WARN_PCT ||
    positions.some((p) => p.riskLevel === 'warn') ||
    deltaHedges.some((h) => h.hedgeStatus === 'unhedged' && Math.abs(h.netDeltaUsd) > 100)
  ) {
    circuitBreakerStatus = 'warning';
    circuitBreakerReason =
      marginUtilizationPct >= MARGIN_WARN_PCT
        ? `保证金占用率 ${marginUtilizationPct.toFixed(1)}% 进入预警区间（≥ ${MARGIN_WARN_PCT}%）`
        : '存在未完全对冲敞口或偏高杠杆持仓，上线前请复核';
  }

  return {
    configured: input.configured,
    isDemo: Boolean(input.isDemo),
    network: input.network,
    addressSource: input.addressSource,
    addressMasked: input.addressMasked,
    agentAddressMasked: input.agentAddressMasked,
    agentAuthorized: input.agentAuthorized,
    agentIsMainWallet: input.agentIsMainWallet ?? null,
    userAbstraction: input.userAbstraction ?? null,
    isUnifiedAccount: isUnifiedSpotMargin,
    checkedAt: input.checkedAt ?? Date.now(),
    latencyMs: input.latencyMs ?? 0,
    positions,
    spotBalances,
    openOrders,
    deltaHedges,
    riskSummary: {
      totalEquityUsd,
      perpAccountValueUsd: Number(perpAccountValueUsd.toFixed(2)),
      perpWithdrawableUsd: Number(perpWithdrawableUsd.toFixed(2)),
      perpMarginUsedUsd: Number(perpMarginUsedUsd.toFixed(2)),
      spotTotalValueUsd,
      spotUsdcTotal,
      totalNotionalUsd,
      netExposureUsd,
      effectiveLeverage,
      marginUtilizationPct,
      totalUnrealizedPnlUsd,
      totalCumFundingSinceOpenUsd,
      maxPositionLeverage,
      minLiqDistancePct,
      maxHedgeDriftPct,
      openPositionsCount: positions.length,
      openOrdersCount: openOrders.length,
      circuitBreakerStatus,
      circuitBreakerReason,
    },
    ...(input.error ? { error: input.error } : {}),
  };
}

export function evaluateLaunchPositionAudit(
  snapshot: PositionSnapshotResponse | null,
  health: HealthSnapshotForAudit | null,
): LaunchAuditSummary {
  const items: LaunchAuditItem[] = [];

  // 1. Account & Credentials Readiness
  const mainValid = Boolean(health?.hlMainConfigured) && !health?.hlMainFormatWarning;
  const agentValid = Boolean(health?.hlAgentConfigured) && !health?.hlAgentFormatWarning;
  if (snapshot?.isDemo) {
    items.push({
      id: 'audit-credentials',
      category: 'account',
      title: '账户地址与 Agent 密钥就绪度',
      verdict: 'warn',
      metricText: '当前为演练示例视图',
      detail: '正在使用演练仓位预览风控看板，切换真实账户前需核验环境变量 HL_MAIN_ADDRESS 与 Agent Wallet 授权。',
      actionHint: '在 Secrets 配置真实 42 位 0x 主地址后切换回链上实时数据。',
    });
  } else if (!snapshot && mainValid) {
    items.push({
      id: 'audit-credentials',
      category: 'account',
      title: '账户地址与 Agent 密钥就绪度',
      verdict: 'warn',
      metricText: agentValid ? '服务端已配置 · 待令牌解锁' : '主地址已配置 · 待解锁复核',
      detail:
        '服务端已检测到有效的 HL_MAIN_ADDRESS 配置，当前尚未输入 TRADING_API_TOKEN 解锁实时账户，暂无法拉取链上余额与 Agent 授权状态。',
      actionHint: '在上方输入 TRADING_API_TOKEN 解锁真实链上账户，或填写只读观察地址验证。',
    });
  } else if (!snapshot?.configured) {
    items.push({
      id: 'audit-credentials',
      category: 'account',
      title: '账户地址与 Agent 密钥就绪度',
      verdict: 'fail',
      metricText: health?.hlMainFormatWarning ? '地址格式异常' : '未配置有效地址',
      detail:
        health?.hlMainFormatWarning ||
        snapshot?.error ||
        '未检测到合法的 42 位以太坊地址（0x...），无法自动追踪实盘账户仓位与强平缓冲。',
      actionHint: '在 Secrets 核对 HL_MAIN_ADDRESS（需 0x 开头 42 位）或先输入只读观察地址验证。',
    });
  } else if (snapshot.addressSource === 'watch') {
    items.push({
      id: 'audit-credentials',
      category: 'account',
      title: '账户地址与 Agent 密钥就绪度',
      verdict: mainValid && agentValid ? 'pass' : 'warn',
      metricText: `只读观察 ${snapshot.addressMasked}`,
      detail: '当前通过公开 Info API 只读追踪自定义观察地址；实盘 Bot 执行仍需确认服务端环境变量已绑定目标地址与 Agent 私钥。',
      actionHint: '切入实盘前核对 HL_MAIN_ADDRESS 与观察地址一致。',
    });
  } else if (snapshot.agentAuthorized === false) {
    items.push({
      id: 'audit-credentials',
      category: 'account',
      title: '账户地址与 Agent 密钥就绪度',
      verdict: 'fail',
      metricText: 'Agent 未获主地址授权',
      detail: `已识别主地址 ${snapshot.addressMasked}，但配置的 Agent ${snapshot.agentAddressMasked ?? ''} 未出现在链上授权列表中。`,
      actionHint: '前往 Hyperliquid App > API 页面重新授权该 Agent 地址（严禁开启提现权限）。',
    });
  } else if (snapshot.agentIsMainWallet === true) {
    items.push({
      id: 'audit-credentials',
      category: 'account',
      title: '账户地址与 Agent 密钥就绪度',
      verdict: snapshot.network === 'mainnet' ? 'fail' : 'warn',
      metricText: `密钥未隔离（Agent 与主地址相同 ${snapshot.addressMasked}）`,
      detail:
        snapshot.network === 'mainnet'
          ? '检测到 HL_AGENT_PRIVATE_KEY 对应主钱包地址，具备完整提现与转账权限，违反主网最小权限安全门禁。'
          : 'Testnet 当前使用主钱包私钥签名，可用于联调；但在切入主网实盘前，必须替换为无提现权限的专用 API Agent Wallet 私钥。',
      actionHint: '前往 Hyperliquid 官网 API 页面生成独立 API Agent 钱包，将主钱包私钥离线冷存。',
    });
  } else {
    items.push({
      id: 'audit-credentials',
      category: 'account',
      title: '账户地址与 Agent 密钥就绪度',
      verdict: agentValid ? 'pass' : 'warn',
      metricText: agentValid ? '主地址与独立 Agent 授权有效' : '主地址只读就绪（缺 Agent 私钥）',
      detail: agentValid
        ? `已连接 ${snapshot.addressMasked}，独立 API Agent (${snapshot.agentAddressMasked}) 授权校验通过且主钱包私钥离线隔离。`
        : `已连接 ${snapshot.addressMasked} 读取实时仓位；若需执行 Bot 自动挂单，请在服务端配置无提现权限的 HL_AGENT_PRIVATE_KEY。`,
      actionHint: agentValid ? '满足权限最小化门禁。' : '实盘执行服务器需注入独立 Agent 私钥。',
    });
  }

  const isSnapshotUnavailable = !snapshot?.configured && !snapshot?.isDemo;

  // 2. Margin Utilization & 65% Circuit Breaker
  const marginPct = snapshot?.riskSummary.marginUtilizationPct ?? 0;
  const marginVerdict: AuditVerdict = isSnapshotUnavailable
    ? 'warn'
    : marginPct >= MARGIN_BREAKER_PCT
      ? 'fail'
      : marginPct >= MARGIN_WARN_PCT
        ? 'warn'
        : 'pass';
  items.push({
    id: 'audit-margin',
    category: 'risk',
    title: '保证金占用与 65% 熔断缓冲',
    verdict: marginVerdict,
    metricText: isSnapshotUnavailable ? '待解锁拉取' : `${marginPct.toFixed(1)}% / 65.0% 熔断线`,
    detail: isSnapshotUnavailable
      ? '账户尚未解锁或未接入链上快照，解锁后自动实时校核保证金占用率与 65% 熔断缓冲。'
      : marginVerdict === 'fail'
        ? `当前保证金占用率 ${marginPct.toFixed(1)}% 已触发 Runbook 65% 熔断阈值，存在连环强平风险。`
        : marginVerdict === 'warn'
          ? `保证金占用率 ${marginPct.toFixed(1)}% 接近预警水位，请确认充裕保证金缓冲。`
          : `保证金占用率 ${marginPct.toFixed(1)}%，距离 65% 停机熔断线留有充足安全垫。`,
    actionHint: isSnapshotUnavailable
      ? '在上方输入交易令牌解锁链上账户后自动校核。'
      : marginVerdict === 'pass'
        ? '符合主网灰度保证金安全标准。'
        : '建议补充 USDC 保证金或降低名义敞口。',
  });

  // 3. Leverage Cap & Liquidation Buffer
  const maxLev = snapshot?.riskSummary.maxPositionLeverage ?? 0;
  const minLiq = snapshot?.riskSummary.minLiqDistancePct ?? null;
  const levVerdict: AuditVerdict = isSnapshotUnavailable
    ? 'warn'
    : maxLev > LEVERAGE_CRITICAL_MAX || (minLiq !== null && minLiq < LIQ_DISTANCE_CRITICAL_PCT)
      ? 'fail'
      : maxLev > LEVERAGE_SAFE_MAX || (minLiq !== null && minLiq < LIQ_DISTANCE_WARN_PCT)
        ? 'warn'
        : 'pass';
  items.push({
    id: 'audit-leverage-liq',
    category: 'risk',
    title: `杠杆上限（≤${LEVERAGE_SAFE_MAX}x）与强平距离`,
    verdict: levVerdict,
    metricText: isSnapshotUnavailable
      ? '待解锁拉取'
      : maxLev > 0
        ? `最高 ${maxLev.toFixed(1)}x · 最近强平 ${minLiq !== null ? `${minLiq.toFixed(1)}%` : '无强平价'}`
        : '当前空仓 (0x)',
    detail: isSnapshotUnavailable
      ? `账户尚未解锁或未接入链上快照，解锁后自动校核持仓杠杆上限（≤${LEVERAGE_SAFE_MAX}x）与强平安全距离。`
      : levVerdict === 'fail'
        ? `持仓杠杆或强平缓冲已突破安全红线（最高 ${maxLev.toFixed(1)}x，最近强平 ${minLiq?.toFixed(1) ?? '-'}%）。`
        : levVerdict === 'warn'
          ? `持仓杠杆超过可控上限 ${LEVERAGE_SAFE_MAX}x 或强平缓冲偏窄，请降低单币种杠杆。`
          : `全部活跃仓位杠杆控制在 ${LEVERAGE_SAFE_MAX}x 以内且距强平价留有 20%+ 安全空间。`,
    actionHint: isSnapshotUnavailable
      ? '在上方输入交易令牌解锁链上账户后自动校核。'
      : levVerdict === 'pass'
        ? '满足可控风险杠杆纪律。'
        : `将单币种杠杆降至 ≤ ${LEVERAGE_SAFE_MAX}x。`,
  });

  // 4. Spot-Perp Delta Hedge Neutrality
  const unhedgedLarge = (snapshot?.deltaHedges ?? []).filter(
    (h) => h.hedgeStatus === 'unhedged' && Math.abs(h.netDeltaUsd) > 100,
  );
  const driftWarnCount = (snapshot?.deltaHedges ?? []).filter(
    (h) => h.hedgeStatus === 'drift_warn',
  ).length;
  const deltaVerdict: AuditVerdict = isSnapshotUnavailable
    ? 'warn'
    : unhedgedLarge.length > 0
      ? 'warn'
      : driftWarnCount > 0
        ? 'warn'
        : 'pass';
  items.push({
    id: 'audit-delta-hedge',
    category: 'hedge',
    title: '期现对冲 Delta 偏移校验（<5%）',
    verdict: deltaVerdict,
    metricText: isSnapshotUnavailable
      ? '待解锁拉取'
      : snapshot && snapshot.deltaHedges.length > 0
        ? `净敞口 $${snapshot.riskSummary.netExposureUsd.toFixed(2)} · 最大偏移 ${snapshot.riskSummary.maxHedgeDriftPct.toFixed(1)}%`
        : '无未对冲裸敞口',
    detail: isSnapshotUnavailable
      ? '账户尚未解锁或未接入链上快照，解锁后自动比对现货与永续头寸 Delta 偏移。'
      : unhedgedLarge.length > 0
        ? `检测到 ${unhedgedLarge.length} 个标的（${unhedgedLarge.map((x) => x.coin).join(', ')}）存在 >$100 单边净敞口，请确认是否为做市预期库存或补齐对冲腿。`
        : driftWarnCount > 0
          ? `检测到 ${driftWarnCount} 个期现对冲标的偏移达到 3%-5% 预警带，建议触发 Delta 再平衡。`
          : '现货与永续头寸数量匹配良好，未发现超阈值的单腿裸敞口。',
    actionHint: isSnapshotUnavailable
      ? '在上方输入交易令牌解锁链上账户后自动校核。'
      : deltaVerdict === 'pass'
        ? '满足 Delta 中性风控门禁。'
        : '核查单腿成交并执行 Reduce-Only 对齐。',
  });

  // 5. Open Orders & Mainnet Write Gate Safety
  const openOrdersCount = snapshot?.openOrders.length ?? 0;
  const mainnetWriteUnlocked = Boolean(health?.allowMainnetTrading);
  const ordersPrefix = isSnapshotUnavailable ? '活动挂单 待拉取' : `活动挂单 ${openOrdersCount} 笔`;
  items.push({
    id: 'audit-orders-safety',
    category: 'account',
    title: '挂单清洁度与主网写门禁',
    verdict: openOrdersCount > 20 || mainnetWriteUnlocked ? 'warn' : 'pass',
    metricText: mainnetWriteUnlocked
      ? `${ordersPrefix} · Mainnet 实盘写权限已解锁`
      : `${ordersPrefix} · 主网 API 只读隔离`,
    detail: mainnetWriteUnlocked
      ? '服务端已显式开启 ALLOW_MAINNET_TRADING=true，主网下单/平仓接口处于激活状态，请确认单腿规模、总敞口与紧急熔断规则。'
      : openOrdersCount > 20
        ? `当前活动挂单达 ${openOrdersCount} 笔，上线切换前请确认均为当前策略维护且已配置 scheduleCancel 断网全撤。`
        : '服务端 ALLOW_MAINNET_TRADING 默认关闭，主网接口仅限只读查询，活动挂单规模可控。',
    actionHint: mainnetWriteUnlocked
      ? '实盘运行务必监控 65% 保证金红线与 Webhook 熔断告警。'
      : '实盘 Bot 务必开启 15s 周期 scheduleCancel Dead-Man Switch。',
  });

  // 6. Server Health & API SLO Baseline
  const p95 = health?.metrics?.p95LatencyMs ?? 0;
  const err5xx = health?.metrics?.error5xxCount ?? 0;
  const healthVerdict: AuditVerdict = !health?.ok
    ? 'fail'
    : err5xx > 0 || p95 > 800
      ? 'warn'
      : 'pass';
  const sloReasons = [
    p95 > 800 ? `接口 P95 (${p95}ms) 超过 800ms` : null,
    err5xx > 0 ? `存在 ${err5xx} 次 5xx 错误` : null,
  ].filter(Boolean);
  items.push({
    id: 'audit-server-slo',
    category: 'infra',
    title: '服务端健康探针与 SLO 基线',
    verdict: healthVerdict,
    metricText: health?.ok
      ? `P95 ${p95}ms · 5xx ${err5xx} 次 · RSS ${health.memoryRssMb ?? 0}MB`
      : '健康探针异常',
    detail:
      healthVerdict === 'fail'
        ? '/api/health 未返回正常状态，禁止上线放量。'
        : healthVerdict === 'warn'
          ? `${sloReasons.join('且')}，建议排查上游重试日志。`
          : `后端服务在线运行 ${health?.uptimeSec ?? 0}s，限流与 Singleflight 并发合并运行正常，0 次 5xx 错误。`,
    actionHint: healthVerdict === 'pass' ? '符合生产部署 SLO 基线。' : '查看服务日志并确认上游连接稳定。',
  });

  const passCount = items.filter((i) => i.verdict === 'pass').length;
  const warnCount = items.filter((i) => i.verdict === 'warn').length;
  const failCount = items.filter((i) => i.verdict === 'fail').length;

  let overallStatus: LaunchAuditSummary['overallStatus'] = 'ready';
  let headline = '仓位风控与系统基线审查通过，可按 Phase 1（5% 资金）启动主网灰度';
  if (failCount > 0) {
    overallStatus = 'blocked';
    headline = `存在 ${failCount} 项上线阻断问题，修复前禁止切入主网实盘资金`;
  } else if (warnCount > 0) {
    overallStatus = 'caution';
    headline = `核心门禁无硬阻断，但有 ${warnCount} 项预警待人工复核确认`;
  }

  return {
    overallStatus,
    headline,
    passCount,
    warnCount,
    failCount,
    items,
  };
}

/**
 * Deterministic preview snapshot so operators can inspect the full position risk board,
 * Spot-Perp delta reconciliation, and 65% circuit-breaker gauges before injecting live keys.
 */
export function buildDemoPositionSnapshot(network: PositionNetwork): PositionSnapshotResponse {
  const now = Date.now();
  return normalizeHyperliquidPositionSnapshot({
    configured: true,
    isDemo: true,
    network,
    addressSource: 'demo',
    addressMasked: '0x7a2F...91eC',
    agentAddressMasked: '0x3b8A...44d1',
    agentAuthorized: true,
    checkedAt: now,
    latencyMs: 42,
    perpState: {
      marginSummary: {
        accountValue: '12680.45',
        totalNtlPos: '13190.00',
        totalMarginUsed: '5180.20',
      },
      withdrawable: '7500.25',
      assetPositions: [
        {
          position: {
            coin: 'HYPE',
            szi: '-420',
            entryPx: '24.65',
            positionValue: '10416.00',
            unrealizedPnl: '-63.00',
            returnOnEquity: '-0.0121',
            liquidationPx: '46.20',
            marginUsed: '4166.40',
            leverage: { type: 'cross', value: 2 },
            cumFunding: { sinceOpen: '-48.35' },
          },
        },
        {
          position: {
            coin: 'ETH',
            szi: '-0.82',
            entryPx: '3285.00',
            positionValue: '2676.48',
            unrealizedPnl: '17.22',
            returnOnEquity: '0.0172',
            liquidationPx: '5140.00',
            marginUsed: '1002.40',
            leverage: { type: 'cross', value: 2 },
            cumFunding: { sinceOpen: '-9.40' },
          },
        },
      ],
    },
    spotState: {
      balances: [
        { coin: 'USDC', total: '2140.50', hold: '120.00' },
        { coin: 'HYPE', total: '418.0', hold: '0' },
        { coin: 'UETH', total: '0.85', hold: '0' },
      ],
    },
    openOrders: [
      {
        coin: 'ETH',
        oid: 882410912,
        side: 'B',
        limitPx: '3258.5',
        sz: '0.15',
        reduceOnly: false,
        timestamp: now - 140_000,
      },
      {
        coin: 'ETH',
        oid: 882410918,
        side: 'A',
        limitPx: '3269.5',
        sz: '0.15',
        reduceOnly: true,
        timestamp: now - 110_000,
      },
      {
        coin: 'BTC',
        oid: 882410945,
        side: 'B',
        limitPx: '89420',
        sz: '0.005',
        reduceOnly: false,
        timestamp: now - 45_000,
      },
    ],
    perpMarkPrices: {
      HYPE: 24.8,
      ETH: 3264.0,
      BTC: 89680.0,
    },
    spotPricesUsd: {
      USDC: 1,
      HYPE: 24.79,
      UETH: 3263.5,
    },
  });
}
