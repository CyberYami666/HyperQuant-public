import type {
  DeltaNeutralFundingPair,
  TestnetArbOpportunity,
} from './testnetArb';

export type AutoArbMode = 'scan_only' | 'auto_alo_harvest' | 'auto_funding_pair';

export interface AutoArbConfig {
  mode: AutoArbMode;
  intervalSec: number;
  leverage: number;
  notionalUsd: number;
  maxTotalExposureUsd: number;
  minNetCaptureBps: number;
  minDayVolumeUsd: number;
  maxConsecutiveErrors: number;
  allowedCoins: string[];
}

export interface AutoArbOpenPosition {
  coin: string;
  szi: number;
  entryPx: number;
  unrealizedPnlUsd: number;
  positionValueUsd: number;
}

export interface AutoArbOpenOrder {
  coin: string;
  side: string;
  limitPx: string;
  sz: string;
  oid: number;
  reduceOnly?: boolean;
}

export interface AutoArbLogEntry {
  id: string;
  timestamp: number;
  cycle: number;
  action: 'scan' | 'quote_alo' | 'manage_inventory' | 'deploy_funding_pair' | 'skip' | 'error' | 'lifecycle';
  coin: string | null;
  summary: string;
  detail?: string;
}

export type AutoArbDecision =
  | {
      action: 'skip';
      reason: string;
      topCoin: string | null;
    }
  | {
      action: 'manage_inventory';
      coin: string;
      assetIndex: number;
      szDecimals: number;
      currentSzi: number;
      entryPx: number;
      reason: string;
    }
  | {
      action: 'quote_alo';
      coin: string;
      assetIndex: number;
      szDecimals: number;
      opportunity: TestnetArbOpportunity;
      preserveFlatCoins?: string[];
      reason: string;
    }
  | {
      action: 'deploy_funding_pair';
      pair: DeltaNeutralFundingPair;
      reason: string;
    };

export const DYNAMIC_MARGIN_BUDGET_RATIO = 0.55;
export const MAX_CONCURRENT_FLAT_QUOTES = 3;

/**
 * Computes exponential self-healing cooldown (60s -> 120s -> 240s -> 300s cap)
 * so transient upstream errors pause briefly and recover automatically instead of
 * permanently stopping the autonomous engine.
 */
export function computeAutoArbCooldownMs(
  consecutiveErrors: number,
  maxConsecutiveErrors: number,
): number {
  const threshold = Math.max(1, Math.floor(maxConsecutiveErrors));
  if (consecutiveErrors < threshold) return 0;
  const excessBatches = Math.max(0, Math.floor(consecutiveErrors - threshold));
  const raw = 60_000 * Math.pow(2, Math.min(excessBatches, 3));
  return Math.min(300_000, raw);
}

export const DEFAULT_AUTO_ARB_CONFIG: AutoArbConfig = {
  mode: 'auto_alo_harvest',
  intervalSec: 25,
  leverage: 4,
  notionalUsd: 120,
  maxTotalExposureUsd: 1200,
  minNetCaptureBps: 2.5,
  minDayVolumeUsd: 20_000,
  maxConsecutiveErrors: 3,
  allowedCoins: [],
};

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (value === null || value === undefined || typeof value === 'boolean') return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeAutoArbConfig(raw: Partial<Record<keyof AutoArbConfig, unknown>> | null | undefined): AutoArbConfig {
  const input = raw ?? {};
  const mode: AutoArbMode =
    input.mode === 'scan_only' ||
    input.mode === 'auto_alo_harvest' ||
    input.mode === 'auto_funding_pair'
      ? input.mode
      : DEFAULT_AUTO_ARB_CONFIG.mode;

  const allowedCoins = Array.isArray(input.allowedCoins)
    ? Array.from(
        new Set(
          input.allowedCoins
            .filter((c): c is string => typeof c === 'string')
            .map((c) => c.trim().toUpperCase())
            .filter((c) => /^[A-Z0-9]{1,12}$/.test(c)),
        ),
      ).slice(0, 20)
    : [];

  return {
    mode,
    intervalSec: Math.round(clampNumber(input.intervalSec, DEFAULT_AUTO_ARB_CONFIG.intervalSec, 15, 300)),
    leverage: Math.round(clampNumber(input.leverage, DEFAULT_AUTO_ARB_CONFIG.leverage, 1, 5)),
    notionalUsd: Number(clampNumber(input.notionalUsd, DEFAULT_AUTO_ARB_CONFIG.notionalUsd, 15, 300).toFixed(2)),
    maxTotalExposureUsd: Number(
      clampNumber(input.maxTotalExposureUsd, DEFAULT_AUTO_ARB_CONFIG.maxTotalExposureUsd, 50, 3000).toFixed(2),
    ),
    minNetCaptureBps: Number(
      clampNumber(input.minNetCaptureBps, DEFAULT_AUTO_ARB_CONFIG.minNetCaptureBps, 0.5, 50).toFixed(2),
    ),
    minDayVolumeUsd: Math.round(
      clampNumber(input.minDayVolumeUsd, DEFAULT_AUTO_ARB_CONFIG.minDayVolumeUsd, 10_000, 10_000_000),
    ),
    maxConsecutiveErrors: Math.round(
      clampNumber(input.maxConsecutiveErrors, DEFAULT_AUTO_ARB_CONFIG.maxConsecutiveErrors, 1, 10),
    ),
    allowedCoins,
  };
}

/**
 * Computes the effective nominal exposure ceiling as the stricter of:
 * 1) user-configured maxTotalExposureUsd, and
 * 2) 55% of (effective equity * leverage), keeping initial margin strictly below the 65% breaker.
 */
export function computeDynamicExposureCapUsd(
  perpAccountValueUsd: number,
  config: Pick<AutoArbConfig, 'leverage' | 'maxTotalExposureUsd'>,
): {
  effectiveCapUsd: number;
  equityBoundCapUsd: number;
  limitedByEquity: boolean;
} {
  const safeEquity = Number.isFinite(perpAccountValueUsd) ? Math.max(0, perpAccountValueUsd) : 0;
  const safeLev = Math.max(1, Math.min(5, Math.round(Number(config.leverage) || DEFAULT_AUTO_ARB_CONFIG.leverage)));
  const equityBoundCapUsd = Number((safeEquity * safeLev * DYNAMIC_MARGIN_BUDGET_RATIO).toFixed(2));
  const effectiveCapUsd = Number(Math.min(config.maxTotalExposureUsd, equityBoundCapUsd).toFixed(2));
  return {
    effectiveCapUsd,
    equityBoundCapUsd,
    limitedByEquity: equityBoundCapUsd < config.maxTotalExposureUsd,
  };
}

/**
 * Checks whether an open position already has a single matching take-profit exit order
 * resting on the book, so auto_alo_harvest does not stall forever on an already-managed
 * position instead of managing other positions or quoting flat coins.
 */
export function hasProtectiveExitOrder(
  position: AutoArbOpenPosition,
  openOrders: AutoArbOpenOrder[],
): boolean {
  const absPos = Math.abs(position.szi);
  if (!Number.isFinite(absPos) || absPos <= 1e-8) return true;
  const coinOrders = openOrders.filter((o) => o.coin === position.coin);
  if (coinOrders.length !== 1) return false;
  const ord = coinOrders[0];
  const expectedSide = position.szi > 0 ? 'A' : 'B';
  if (ord.side !== expectedSide) return false;
  const ordSz = Math.abs(Number(ord.sz));
  const ordPx = Number(ord.limitPx);
  if (!Number.isFinite(ordSz) || !Number.isFinite(ordPx) || ordSz <= 0 || ordPx <= 0) return false;
  if (ordSz < absPos * 0.9 || ordSz > absPos * 1.05) return false;
  if (position.entryPx > 0) {
    if (position.szi > 0 && ordPx <= position.entryPx) return false;
    if (position.szi < 0 && ordPx >= position.entryPx) return false;
  }
  return true;
}

/**
 * Computes true risk-increasing exposure without double-counting reduce-only or closing
 * take-profit orders against the positions they unwind, and uses worst-case single-side
 * directional risk for two-sided quotes on flat coins.
 */
export function computeEffectiveExposureUsd(
  positions: AutoArbOpenPosition[],
  openOrders: AutoArbOpenOrder[],
): {
  positionExposureUsd: number;
  riskIncreasingOrderNotionalUsd: number;
  totalEffectiveExposureUsd: number;
} {
  const activePositions = positions.filter((p) => Math.abs(p.szi) > 1e-8);
  const posByCoin = new Map<string, AutoArbOpenPosition>();
  let positionExposureUsd = 0;
  for (const p of activePositions) {
    posByCoin.set(p.coin, p);
    positionExposureUsd += Math.abs(Number.isFinite(p.positionValueUsd) ? p.positionValueUsd : 0);
  }

  const ordersByCoin = new Map<string, AutoArbOpenOrder[]>();
  for (const o of openOrders) {
    if (o.reduceOnly) continue;
    const list = ordersByCoin.get(o.coin) ?? [];
    list.push(o);
    ordersByCoin.set(o.coin, list);
  }

  let riskIncreasingOrderNotionalUsd = 0;
  for (const [coin, orders] of ordersByCoin.entries()) {
    const pos = posByCoin.get(coin);
    let buySz = 0;
    let sellSz = 0;
    let buyNtl = 0;
    let sellNtl = 0;
    for (const o of orders) {
      const px = Number(o.limitPx);
      const sz = Math.abs(Number(o.sz));
      if (!Number.isFinite(px) || !Number.isFinite(sz) || px <= 0 || sz <= 0) continue;
      if (o.side === 'B') {
        buySz += sz;
        buyNtl += px * sz;
      } else if (o.side === 'A') {
        sellSz += sz;
        sellNtl += px * sz;
      }
    }

    if (!pos) {
      // On a flat coin, two-sided Buy+Sell quotes only open directional risk on one side at a time.
      riskIncreasingOrderNotionalUsd += Math.max(buyNtl, sellNtl);
    } else if (pos.szi > 0) {
      // Long position: buys add risk; sells up to pos.szi reduce risk, only excess flips short.
      const excessSellNtl =
        sellSz > pos.szi && sellSz > 0 ? sellNtl * ((sellSz - pos.szi) / sellSz) : 0;
      riskIncreasingOrderNotionalUsd += buyNtl + excessSellNtl;
    } else {
      // Short position: sells add risk; buys up to |pos.szi| reduce risk, only excess flips long.
      const absSzi = Math.abs(pos.szi);
      const excessBuyNtl =
        buySz > absSzi && buySz > 0 ? buyNtl * ((buySz - absSzi) / buySz) : 0;
      riskIncreasingOrderNotionalUsd += sellNtl + excessBuyNtl;
    }
  }

  return {
    positionExposureUsd: Number(positionExposureUsd.toFixed(2)),
    riskIncreasingOrderNotionalUsd: Number(riskIncreasingOrderNotionalUsd.toFixed(2)),
    totalEffectiveExposureUsd: Number((positionExposureUsd + riskIncreasingOrderNotionalUsd).toFixed(2)),
  };
}

export function hasTwoSidedOpeningQuotes(
  coin: string,
  openOrders: AutoArbOpenOrder[],
): boolean {
  const coinOrders = openOrders.filter((o) => o.coin === coin && !o.reduceOnly);
  if (coinOrders.length !== 2) return false;
  const hasBuy = coinOrders.some((o) => o.side === 'B' && Number(o.sz) > 0 && Number(o.limitPx) > 0);
  const hasSell = coinOrders.some((o) => o.side === 'A' && Number(o.sz) > 0 && Number(o.limitPx) > 0);
  return hasBuy && hasSell;
}

/**
 * Selects only flat-coin, non-reduce-only stale orders to cancel before rotating ALO quotes,
 * guaranteeing that resting take-profit orders on open positions (and healthy quotes in
 * preserveFlatCoins) are never canceled.
 */
export function selectStaleFlatOrdersToCancel(
  openOrders: AutoArbOpenOrder[],
  positions: AutoArbOpenPosition[],
  perpMetaLookup: Record<string, { assetIndex: number; szDecimals: number }>,
  preserveFlatCoins?: ReadonlySet<string>,
): Array<{ a: number; o: number }> {
  const positionedCoins = new Set(
    positions.filter((p) => Math.abs(p.szi) > 1e-8).map((p) => p.coin),
  );
  const cancels: Array<{ a: number; o: number }> = [];
  for (const o of openOrders) {
    if (o.reduceOnly) continue;
    if (positionedCoins.has(o.coin)) continue;
    if (preserveFlatCoins?.has(o.coin)) continue;
    const meta = perpMetaLookup[o.coin];
    if (meta) {
      cancels.push({ a: meta.assetIndex, o: o.oid });
    }
  }
  return cancels;
}

export function selectAutoArbAction(input: {
  network?: 'mainnet' | 'testnet';
  config: AutoArbConfig;
  opportunities: TestnetArbOpportunity[];
  fundingPair: DeltaNeutralFundingPair | null;
  positions: AutoArbOpenPosition[];
  openOrders: AutoArbOpenOrder[];
  perpAccountValueUsd: number;
  marginUtilizationPct?: number;
  marginBreakerPct?: number;
  perpMetaLookup?: Record<string, { assetIndex: number; szDecimals: number }>;
}): AutoArbDecision {
  const {
    network = 'testnet',
    config,
    opportunities,
    fundingPair,
    positions,
    openOrders = [],
    perpAccountValueUsd,
    marginUtilizationPct,
    marginBreakerPct = 65,
    perpMetaLookup = {},
  } = input;
  const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';

  const allowedSet = config.allowedCoins.length > 0 ? new Set(config.allowedCoins) : null;
  const filteredOpps = allowedSet
    ? opportunities.filter((o) => allowedSet.has(o.coin.toUpperCase()))
    : opportunities;
  const topOpp = filteredOpps[0] ?? null;

  if (config.mode === 'scan_only') {
    return {
      action: 'skip',
      topCoin: topOpp?.coin ?? null,
      reason: topOpp
        ? `仅扫描模式：首推 ${topOpp.coin}-USD（净点差 +${topOpp.netCaptureAfterMakerFeesBps} bps，费率 ${topOpp.fundingAprPct > 0 ? '+' : ''}${topOpp.fundingAprPct}% APR）`
        : `仅扫描模式：暂未发现满足流动性的 ${netLabel} 套利标的`,
    };
  }

  if (!Number.isFinite(perpAccountValueUsd) || perpAccountValueUsd < 15) {
    return {
      action: 'skip',
      topCoin: topOpp?.coin ?? null,
      reason: `${netLabel} 永续可用保证金 $${Math.max(0, perpAccountValueUsd).toFixed(2)} 低于 $15 安全门槛，已暂停自动下单。`,
    };
  }

  const activePositions = positions.filter((p) => Math.abs(p.szi) > 1e-8);
  const positionedCoins = new Set(activePositions.map((p) => p.coin));
  const {
    positionExposureUsd,
    riskIncreasingOrderNotionalUsd,
    totalEffectiveExposureUsd,
  } = computeEffectiveExposureUsd(activePositions, openOrders);

  // Risk-first rule in ALO harvest mode: ensure every open position has a protective take-profit
  // exit order BEFORE opening new quotes (runs even when margin >= 65% since TP is reduce-only).
  // Once all existing positions already have resting exit orders, continue to quote flat coins.
  if (config.mode === 'auto_alo_harvest' && activePositions.length > 0) {
    const unmanagedPositions = [...activePositions]
      .sort((a, b) => Math.abs(b.positionValueUsd) - Math.abs(a.positionValueUsd))
      .filter((p) => !hasProtectiveExitOrder(p, openOrders));

    for (const pos of unmanagedPositions) {
      const matchedOpp = opportunities.find((o) => o.coin === pos.coin);
      const meta = matchedOpp
        ? { assetIndex: matchedOpp.assetIndex, szDecimals: matchedOpp.szDecimals }
        : perpMetaLookup[pos.coin];
      if (meta) {
        return {
          action: 'manage_inventory',
          coin: pos.coin,
          assetIndex: meta.assetIndex,
          szDecimals: meta.szDecimals,
          currentSzi: pos.szi,
          entryPx: pos.entryPx,
          reason: `优先为 ${pos.coin} 未挂止盈库存（${pos.szi > 0 ? '多' : '空'} ${Math.abs(pos.szi)} @ ${pos.entryPx}，约 $${Math.abs(pos.positionValueUsd).toFixed(2)}）补挂 Reduce-Only ALO 止盈单。`,
        };
      }
    }
  }

  // Enforce 65% margin utilization circuit breaker before opening any new positions.
  if (
    marginUtilizationPct !== undefined &&
    Number.isFinite(marginUtilizationPct) &&
    marginUtilizationPct >= marginBreakerPct
  ) {
    return {
      action: 'skip',
      topCoin: topOpp?.coin ?? null,
      reason: `当前保证金占用率 ${marginUtilizationPct.toFixed(1)}% 已触及 ${marginBreakerPct}% 熔断红线，已阻断新开仓。`,
    };
  }

  const { effectiveCapUsd, limitedByEquity } = computeDynamicExposureCapUsd(
    perpAccountValueUsd,
    config,
  );
  const capLabel = limitedByEquity
    ? `$${effectiveCapUsd.toFixed(2)}（净值×${config.leverage}x×55% 动态风控上限）`
    : `$${effectiveCapUsd.toFixed(2)}`;

  if (config.mode === 'auto_funding_pair') {
    if (totalEffectiveExposureUsd >= effectiveCapUsd) {
      return {
        action: 'skip',
        topCoin: fundingPair?.shortLeg.coin ?? topOpp?.coin ?? null,
        reason: `当前有效风险敞口 $${totalEffectiveExposureUsd.toFixed(2)}（持仓 $${positionExposureUsd.toFixed(2)} + 开仓挂单 $${riskIncreasingOrderNotionalUsd.toFixed(2)}）已触及上限 ${capLabel}，停止新开仓。`,
      };
    }
    if (!fundingPair) {
      return {
        action: 'skip',
        topCoin: topOpp?.coin ?? null,
        reason: '当前未扫描到同时满足高正费率与负费率的 Delta 中性双腿组合，等待下一轮。',
      };
    }
    if (
      allowedSet &&
      (!allowedSet.has(fundingPair.shortLeg.coin.toUpperCase()) ||
        !allowedSet.has(fundingPair.longLeg.coin.toUpperCase()))
    ) {
      return {
        action: 'skip',
        topCoin: topOpp?.coin ?? null,
        reason: `双腿吃息标的 ${fundingPair.shortLeg.coin}/${fundingPair.longLeg.coin} 不在白名单内，已跳过。`,
      };
    }
    const shortPos = activePositions.find((p) => p.coin === fundingPair.shortLeg.coin);
    const longPos = activePositions.find((p) => p.coin === fundingPair.longLeg.coin);
    if (shortPos && longPos && shortPos.szi < 0 && longPos.szi > 0) {
      return {
        action: 'skip',
        topCoin: fundingPair.shortLeg.coin,
        reason: `当前已持有双腿吃息仓位（空 ${fundingPair.shortLeg.coin} + 多 ${fundingPair.longLeg.coin}，总持仓 $${positionExposureUsd.toFixed(2)}），持续吃息观察中。`,
      };
    }
    if (shortPos || longPos) {
      const held = shortPos ?? longPos!;
      return {
        action: 'skip',
        topCoin: held.coin,
        reason: `检测到单腿持仓 ${held.coin}（$${Math.abs(held.positionValueUsd).toFixed(2)}），暂停重复部署双腿，请先人工核对或平仓对齐。`,
      };
    }
    const pairOpenOrders = openOrders.filter(
      (o) =>
        !o.reduceOnly &&
        (o.coin === fundingPair.shortLeg.coin || o.coin === fundingPair.longLeg.coin),
    );
    if (pairOpenOrders.length > 0) {
      return {
        action: 'skip',
        topCoin: pairOpenOrders[0].coin,
        reason: `当前在 ${fundingPair.shortLeg.coin}/${fundingPair.longLeg.coin} 已有 ${pairOpenOrders.length} 笔活动开仓挂单等待成交，避免重复叠单。`,
      };
    }
    if (fundingPair.breakEvenHours > 48 || fundingPair.combinedFundingHourlyBps <= 0) {
      return {
        action: 'skip',
        topCoin: fundingPair.shortLeg.coin,
        reason: `双腿吃息组合回本周期 ${fundingPair.breakEvenHours}h 偏长（门槛 ≤48h），跳过本轮。`,
      };
    }
    if (totalEffectiveExposureUsd + fundingPair.totalNotionalUsd > effectiveCapUsd) {
      return {
        action: 'skip',
        topCoin: fundingPair.shortLeg.coin,
        reason: `部署双腿组合需 $${fundingPair.totalNotionalUsd.toFixed(2)} 敞口（当前有效敞口 $${totalEffectiveExposureUsd.toFixed(2)}），将超出上限 ${capLabel}，已跳过。`,
      };
    }
    return {
      action: 'deploy_funding_pair',
      pair: fundingPair,
      reason: `发现双腿吃息机会：空 ${fundingPair.shortLeg.coin} (+${fundingPair.shortLeg.fundingAprPct}%) + 多 ${fundingPair.longLeg.coin} (${fundingPair.longLeg.fundingAprPct}%)，合计 +${fundingPair.combinedFundingHourlyBps} bps/h，自动提交 ${config.leverage}x ALO 双腿挂单。`,
    };
  }

  // Default: auto_alo_harvest — quote up to MAX_CONCURRENT_FLAT_QUOTES top flat qualifying
  // coins within effective exposure cap so active markets stay quoted simultaneously.
  if (positionExposureUsd >= effectiveCapUsd) {
    return {
      action: 'skip',
      topCoin: topOpp?.coin ?? null,
      reason: `当前持仓敞口 $${positionExposureUsd.toFixed(2)} 已触及风控上限 ${capLabel}（已有 ${activePositions.length} 笔持仓均已挂止盈），等待止盈释放额度。`,
    };
  }

  const flatOpps = filteredOpps.filter((o) => !positionedCoins.has(o.coin));
  const topFlatOpp = flatOpps[0] ?? null;
  const qualifyingFlat = flatOpps.filter(
    (o) =>
      o.executable &&
      o.netCaptureAfterMakerFeesBps >= config.minNetCaptureBps &&
      o.dayNtlVlmUsd >= config.minDayVolumeUsd,
  );

  const flatRiskByCoin = (coin: string): number => {
    let buyNtl = 0;
    let sellNtl = 0;
    for (const o of openOrders) {
      if (o.coin !== coin || o.reduceOnly) continue;
      const ntl = Number(o.limitPx) * Math.abs(Number(o.sz));
      if (!Number.isFinite(ntl) || ntl <= 0) continue;
      if (o.side === 'B') buyNtl += ntl;
      else if (o.side === 'A') sellNtl += ntl;
    }
    return Math.max(buyNtl, sellNtl);
  };

  const activeQuotedOpps = qualifyingFlat.filter((o) => hasTwoSidedOpeningQuotes(o.coin, openOrders));
  const activeQuotedCoins = new Set(activeQuotedOpps.map((o) => o.coin));
  const unquotedQualifying = qualifyingFlat.filter((o) => !activeQuotedCoins.has(o.coin));

  const newCandidate =
    activeQuotedOpps.length < MAX_CONCURRENT_FLAT_QUOTES
      ? unquotedQualifying.find((o) => {
          const existingCoinRisk = flatRiskByCoin(o.coin);
          return totalEffectiveExposureUsd - existingCoinRisk + o.quoteNotionalUsd <= effectiveCapUsd;
        })
      : undefined;

  if (newCandidate) {
    const preserveFlatCoins = Array.from(activeQuotedCoins);
    const activeNote =
      activeQuotedOpps.length > 0
        ? `保留 ${activeQuotedOpps.map((o) => o.coin).join('/')} 盘口挂单，继续向 ${newCandidate.coin}-USD`
        : activePositions.length > 0
          ? `已有 ${activePositions.length} 笔库存均已挂妥止盈，继续向空仓首推 ${newCandidate.coin}-USD`
          : `命中首推标的 ${newCandidate.coin}-USD`;
    return {
      action: 'quote_alo',
      coin: newCandidate.coin,
      assetIndex: newCandidate.assetIndex,
      szDecimals: newCandidate.szDecimals,
      opportunity: newCandidate,
      preserveFlatCoins,
      reason: `${activeNote}（评分 ${newCandidate.score} · 净点差 +${newCandidate.netCaptureAfterMakerFeesBps} bps）提交双边 ALO 挂单。`,
    };
  }

  if (activeQuotedOpps.length > 0) {
    const leadQuoted = activeQuotedOpps[0];
    const preserveFlatCoins = activeQuotedOpps.map((o) => o.coin).filter((c) => c !== leadQuoted.coin);
    return {
      action: 'quote_alo',
      coin: leadQuoted.coin,
      assetIndex: leadQuoted.assetIndex,
      szDecimals: leadQuoted.szDecimals,
      opportunity: leadQuoted,
      preserveFlatCoins,
      reason:
        activeQuotedOpps.length > 1
          ? `维持 ${activeQuotedOpps.map((o) => o.coin).join(' / ')} 共 ${activeQuotedOpps.length} 组空仓双边 ALO 挂单排队，实时追价监控成交。`
          : `维持 ${leadQuoted.coin}-USD 双边 ALO 挂单排队，实时追价监控成交。`,
    };
  }

  if (qualifyingFlat.length > 0) {
    const nextBest = qualifyingFlat[0];
    return {
      action: 'skip',
      topCoin: nextBest.coin,
      reason: `当前持仓敞口 $${positionExposureUsd.toFixed(2)} + 新开 ${nextBest.coin} 约 $${nextBest.quoteNotionalUsd.toFixed(2)} 将超总敞口上限 ${capLabel}，等待现有止盈单成交释放额度。`,
    };
  }

  if (flatOpps.length === 0 && filteredOpps.length > 0) {
    return {
      action: 'skip',
      topCoin: topOpp?.coin ?? null,
      reason: `全部 ${filteredOpps.length} 个候选标的均已有持仓且已挂止盈（共 ${activePositions.length} 笔持仓），等待止盈释放槽位。`,
    };
  }

  const flatReasons: string[] = [];
  if (topFlatOpp) {
    if (topFlatOpp.netCaptureAfterMakerFeesBps < config.minNetCaptureBps) {
      flatReasons.push(`净点差 +${topFlatOpp.netCaptureAfterMakerFeesBps} bps < ${config.minNetCaptureBps} bps`);
    }
    if (topFlatOpp.dayNtlVlmUsd < config.minDayVolumeUsd) {
      flatReasons.push(
        `24h量 $${topFlatOpp.dayNtlVlmUsd.toLocaleString('en-US')} < $${config.minDayVolumeUsd.toLocaleString('en-US')}`,
      );
    }
    if (!topFlatOpp.executable && flatReasons.length === 0) {
      flatReasons.push('盘口深度或点差暂不满足可执行条件');
    }
  }
  return {
    action: 'skip',
    topCoin: topFlatOpp?.coin ?? topOpp?.coin ?? null,
    reason: topFlatOpp
      ? `空仓候选中暂未找到同时达标的标的（${activePositions.length > 0 ? `已持仓 ${activePositions.length} 个标的均已挂止盈；` : ''}空仓首推 ${topFlatOpp.coin}-USD ${flatReasons.join('、')}，要求净点差 ≥${config.minNetCaptureBps} bps & 24h量 ≥$${config.minDayVolumeUsd.toLocaleString('en-US')}）。`
      : `未扫描到符合门槛的 ${netLabel} 永续流动性标的，等待下一轮。`,
  };
}

export function shouldKeepExistingAloQuotes(input: {
  coin: string;
  openOrders: AutoArbOpenOrder[];
  targetBidPx: number;
  targetAskPx: number;
  bestBid: number;
  bestAsk: number;
  maxDriftRatio?: number;
}): { keep: boolean; existingBidPx?: string; existingAskPx?: string } {
  const {
    coin,
    openOrders,
    targetBidPx,
    targetAskPx,
    bestBid,
    bestAsk,
    maxDriftRatio = 0.0012,
  } = input;
  const coinOrders = openOrders.filter((o) => o.coin === coin && !o.reduceOnly);
  if (
    !Number.isFinite(targetBidPx) ||
    !Number.isFinite(targetAskPx) ||
    targetBidPx <= 0 ||
    targetAskPx <= 0 ||
    coinOrders.length !== 2
  ) {
    return { keep: false };
  }
  const buyOrder = coinOrders.find((o) => o.side === 'B');
  const sellOrder = coinOrders.find((o) => o.side === 'A');
  if (!buyOrder || !sellOrder) return { keep: false };

  const openBid = Number(buyOrder.limitPx);
  const openAsk = Number(sellOrder.limitPx);
  if (!Number.isFinite(openBid) || !Number.isFinite(openAsk) || openBid <= 0 || openAsk <= 0) {
    return { keep: false };
  }
  if (bestAsk > 0 && openBid >= bestAsk) return { keep: false };
  if (bestBid > 0 && openAsk <= bestBid) return { keep: false };

  const bidDrift = Math.abs(openBid - targetBidPx) / targetBidPx;
  const askDrift = Math.abs(openAsk - targetAskPx) / targetAskPx;
  if (bidDrift <= maxDriftRatio && askDrift <= maxDriftRatio) {
    return { keep: true, existingBidPx: buyOrder.limitPx, existingAskPx: sellOrder.limitPx };
  }
  return { keep: false };
}

export function appendAutoArbLog(
  logs: AutoArbLogEntry[],
  entry: AutoArbLogEntry,
  maxEntries = 40,
): AutoArbLogEntry[] {
  const safeMax = Math.max(1, maxEntries);
  return [entry, ...logs].slice(0, safeMax);
}
