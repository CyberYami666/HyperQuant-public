import { calcFundingArbCapitalProfile, resolveHedgeRatio } from './engine';
import type { BacktestParams, HourlyCandle, StrategyType } from './types';

export type LiquidationRiskLevel = 'safe' | 'warning' | 'danger';
export type LiquidationMarginMode = 'cross' | 'isolated';
export type LiquidationViewSide = 'auto' | 'short' | 'long' | 'both';

export interface LiquidationBreachPoint {
  index: number;
  timestamp: number;
  price: number;
  side: 'short' | 'long';
}

export interface LiquidationProfile {
  coin: string;
  strategy: StrategyType;
  marginMode: LiquidationMarginMode;
  leverage: number;
  maintenanceMarginRate: number;
  currentMarkPx: number;
  positionNotionalUsd: number;
  positionUnits: number;
  marginBalanceUsd: number;
  effectiveLeverage: number;
  positionBasisLabel: string;
  showShortLine: boolean;
  showLongLine: boolean;
  shortLiquidationPx: number;
  shortDistancePct: number;
  longLiquidationPx: number | null;
  longDistancePct: number | null;
  nearestDistancePct: number;
  nearestSide: 'short' | 'long';
  nearestLiquidationPx: number;
  riskLevel: LiquidationRiskLevel;
  riskLabel: string;
  riskSummary: string;
  historicalHighPx: number;
  historicalLowPx: number;
  breachPoints: LiquidationBreachPoint[];
  shortBreached: boolean;
  longBreached: boolean;
}

/**
 * Standard conservative maintenance margin rate for Hyperliquid perpetuals (2.5%).
 * At high leverage, liquidation occurs once remaining margin hits notional * MMR.
 */
export const DEFAULT_MAINTENANCE_MARGIN_RATE = 0.025;

export function calculateLiquidationProfile(
  params: BacktestParams,
  candles: HourlyCandle[],
  options?: {
    currentMarkPx?: number;
    marginMode?: LiquidationMarginMode;
    viewSide?: LiquidationViewSide;
    maintenanceMarginRate?: number;
  },
): LiquidationProfile {
  const marginMode: LiquidationMarginMode = options?.marginMode ?? 'cross';
  const viewSide: LiquidationViewSide = options?.viewSide ?? 'auto';
  const mmr = options?.maintenanceMarginRate ?? DEFAULT_MAINTENANCE_MARGIN_RATE;

  const latestClose = candles.length > 0 ? candles[candles.length - 1].close : 100;
  const currentMarkPx =
    options?.currentMarkPx && Number.isFinite(options.currentMarkPx) && options.currentMarkPx > 0
      ? options.currentMarkPx
      : Math.max(latestClose, 1e-6);

  const safeCapital = Math.max(100, Number.isFinite(params.capitalUsd) ? params.capitalUsd : 10000);
  const safeLev = Math.max(1, Number.isFinite(params.leverage) ? params.leverage : 1);

  let positionNotionalUsd = 0;
  let crossMarginBalanceUsd = safeCapital;
  let positionBasisLabel = '';

  if (params.strategy === 'funding_arb') {
    const hedgeRatio = resolveHedgeRatio(params);
    const cap = calcFundingArbCapitalProfile(safeCapital, safeLev, hedgeRatio);
    positionNotionalUsd = Math.max(1, cap.perpNotionalUsd);
    crossMarginBalanceUsd = Math.max(1, cap.perpCollateralPoolUsd);
    positionBasisLabel = `永续空头名义仓位 (对冲 ${Math.round(hedgeRatio * 100)}%)`;
  } else if (params.strategy === 'market_making') {
    const invFrac = Math.max(0.05, Math.min(1, (params.maxInventoryPct || 35) / 100));
    positionNotionalUsd = Math.max(1, safeCapital * safeLev * invFrac);
    crossMarginBalanceUsd = safeCapital;
    positionBasisLabel = `满库存单边峰值 (${params.maxInventoryPct}% × ${safeLev}x)`;
  } else {
    // neutral_grid: active peak directional grid accumulation ~75% of leveraged capital
    positionNotionalUsd = Math.max(1, safeCapital * safeLev * 0.75);
    crossMarginBalanceUsd = safeCapital;
    positionBasisLabel = `网格单边满格敞口 (75% × ${safeLev}x)`;
  }

  const isolatedMarginBalanceUsd = Math.max(1, positionNotionalUsd / safeLev);
  const marginBalanceUsd =
    marginMode === 'isolated' ? isolatedMarginBalanceUsd : crossMarginBalanceUsd;
  const marginRatio = marginBalanceUsd / positionNotionalUsd; // M / N
  const effectiveLeverage = positionNotionalUsd / marginBalanceUsd;
  const positionUnits = positionNotionalUsd / currentMarkPx;

  // Exact perp Mark Price liquidation formulas:
  // Short: M + N * (1 - P / P0) = N * (P / P0) * mmr  =>  P_liq_short = P0 * (1 + M/N) / (1 + mmr)
  const rawShortMult = (1 + marginRatio) / (1 + mmr);
  const shortMult = Math.max(1.005, rawShortMult);
  const shortLiquidationPx = currentMarkPx * shortMult;
  const shortDistancePct = ((shortLiquidationPx - currentMarkPx) / currentMarkPx) * 100;

  // Long: M + N * (P / P0 - 1) = N * (P / P0) * mmr  =>  P_liq_long = P0 * (1 - M/N) / (1 - mmr)
  // If M/N >= 1, full collateral covers a -100% drop -> no liquidation above $0
  let longLiquidationPx: number | null = null;
  let longDistancePct: number | null = null;
  if (marginRatio < 1 - mmr) {
    const rawLongMult = (1 - marginRatio) / (1 - mmr);
    if (rawLongMult > 0.01) {
      longLiquidationPx = currentMarkPx * rawLongMult;
      longDistancePct = ((currentMarkPx - longLiquidationPx) / currentMarkPx) * 100;
    }
  }

  // Determine which side(s) to display on the historical price chart
  let showShortLine = true;
  let showLongLine = false;
  if (viewSide === 'short') {
    showShortLine = true;
    showLongLine = false;
  } else if (viewSide === 'long') {
    showShortLine = false;
    showLongLine = longLiquidationPx !== null;
  } else if (viewSide === 'both') {
    showShortLine = true;
    showLongLine = longLiquidationPx !== null;
  } else {
    // auto: funding_arb hedges via short perp; MM & grid hold symmetric long/short inventory
    if (params.strategy === 'funding_arb') {
      showShortLine = true;
      showLongLine = false;
    } else {
      showShortLine = true;
      showLongLine = longLiquidationPx !== null;
    }
  }

  // Fallback if user selected 'long' when long is fully collateralized (unliquidatable)
  const activeDistances: Array<{ side: 'short' | 'long'; dist: number; px: number }> = [];
  if (showShortLine) {
    activeDistances.push({ side: 'short', dist: shortDistancePct, px: shortLiquidationPx });
  }
  if (showLongLine && longLiquidationPx !== null && longDistancePct !== null) {
    activeDistances.push({ side: 'long', dist: longDistancePct, px: longLiquidationPx });
  }
  if (activeDistances.length === 0) {
    activeDistances.push({ side: 'short', dist: shortDistancePct, px: shortLiquidationPx });
  }
  activeDistances.sort((a, b) => a.dist - b.dist);
  const nearest = activeDistances[0];

  // Scan historical candles for mark price breaches
  let historicalHighPx = currentMarkPx;
  let historicalLowPx = currentMarkPx;
  const breachPoints: LiquidationBreachPoint[] = [];
  let shortBreached = false;
  let longBreached = false;

  candles.forEach((c, idx) => {
    if (c.high > historicalHighPx) historicalHighPx = c.high;
    if (c.low < historicalLowPx) historicalLowPx = c.low;

    if (showShortLine && c.high >= shortLiquidationPx) {
      shortBreached = true;
      breachPoints.push({
        index: idx,
        timestamp: c.timestamp,
        price: c.high,
        side: 'short',
      });
    }
    if (showLongLine && longLiquidationPx !== null && c.low <= longLiquidationPx) {
      longBreached = true;
      breachPoints.push({
        index: idx,
        timestamp: c.timestamp,
        price: c.low,
        side: 'long',
      });
    }
  });

  // Check how close historical extremes got to the liquidation point
  const shortHistGapPct =
    showShortLine && historicalHighPx > 0
      ? ((shortLiquidationPx - historicalHighPx) / currentMarkPx) * 100
      : Number.POSITIVE_INFINITY;
  const longHistGapPct =
    showLongLine && longLiquidationPx !== null
      ? ((historicalLowPx - longLiquidationPx) / currentMarkPx) * 100
      : Number.POSITIVE_INFINITY;
  const minHistGapPct = Math.min(shortHistGapPct, longHistGapPct);

  let riskLevel: LiquidationRiskLevel;
  let riskLabel: string;
  let riskSummary: string;

  if (shortBreached || longBreached || nearest.dist <= 15) {
    riskLevel = 'danger';
    riskLabel = shortBreached || longBreached ? '历史极值已触及强平' : '高危强平区';
    riskSummary =
      shortBreached || longBreached
        ? `近 168h 历史极值共有 ${breachPoints.length} 个小时触及或穿透当前强平标记价，建议立即降低杠杆或缩减仓位规模。`
        : `当前标记价格距强平线仅 ${nearest.dist.toFixed(1)}%，剧烈插针行情极易耗尽保证金并触发强平。`;
  } else if (nearest.dist <= 35 || minHistGapPct <= 8) {
    riskLevel = 'warning';
    riskLabel = '警戒缓冲区';
    riskSummary = `强平距离为 ${nearest.dist.toFixed(1)}%，在单日高波动行情下安全边际偏窄，建议控制杠杆或预留额外保证金。`;
  } else {
    riskLevel = 'safe';
    riskLabel = '安全缓冲充足';
    riskSummary = `强平标记价位于当前价格 ${nearest.dist.toFixed(1)}% 之外，近 7 日历史波动区间均处于安全缓冲区内。`;
  }

  return {
    coin: params.coin,
    strategy: params.strategy,
    marginMode,
    leverage: safeLev,
    maintenanceMarginRate: mmr,
    currentMarkPx,
    positionNotionalUsd: Number(positionNotionalUsd.toFixed(2)),
    positionUnits: Number(positionUnits.toFixed(4)),
    marginBalanceUsd: Number(marginBalanceUsd.toFixed(2)),
    effectiveLeverage: Number(effectiveLeverage.toFixed(2)),
    positionBasisLabel,
    showShortLine,
    showLongLine,
    shortLiquidationPx,
    shortDistancePct: Number(shortDistancePct.toFixed(2)),
    longLiquidationPx,
    longDistancePct: longDistancePct !== null ? Number(longDistancePct.toFixed(2)) : null,
    nearestDistancePct: Number(nearest.dist.toFixed(2)),
    nearestSide: nearest.side,
    nearestLiquidationPx: nearest.px,
    riskLevel,
    riskLabel,
    riskSummary,
    historicalHighPx,
    historicalLowPx,
    breachPoints,
    shortBreached,
    longBreached,
  };
}
