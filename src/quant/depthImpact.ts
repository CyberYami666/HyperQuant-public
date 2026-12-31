import type { BacktestParams } from './types';

export interface DepthImpactConfig {
  enabled: boolean;
  refVolumeUsd: number;
  spreadExpansionBps: number;
  exponent: number;
}

export interface DepthImpactTierPreview {
  volumeUsd: number;
  spreadExpansionBps: number;
  oneWayDragBps: number;
  oneWayCostUsd: number;
}

export interface DepthImpactPreview {
  config: DepthImpactConfig;
  estimatedOrderNotionalUsd: number;
  spreadExpansionBps: number;
  oneWayDragBps: number;
  oneWayCostUsd: number;
  severity: 'low' | 'moderate' | 'high';
  tiers: DepthImpactTierPreview[];
}

export const DEFAULT_DEPTH_IMPACT = {
  refVolumeUsd: 50_000,
  spreadExpansionBps: 12,
  exponent: 1.0,
} as const;

export const DEPTH_IMPACT_CURVE_PRESETS: Array<{
  value: number;
  label: string;
  desc: string;
}> = [
  { value: 0.5, label: '平方根 (深盘口)', desc: 'ΔSpread ∝ √(V/V₀)' },
  { value: 1.0, label: '线性冲击 (标准)', desc: 'ΔSpread ∝ V/V₀' },
  { value: 1.35, label: '凸性击穿 (浅盘口)', desc: 'ΔSpread ∝ (V/V₀)^1.35' },
];

export function resolveDepthImpactConfig(
  params: Pick<
    BacktestParams,
    | 'enableDepthImpactModel'
    | 'depthImpactRefVolumeUsd'
    | 'depthImpactSpreadExpansionBps'
    | 'depthImpactExponent'
  >,
): DepthImpactConfig {
  const refRaw = params.depthImpactRefVolumeUsd ?? DEFAULT_DEPTH_IMPACT.refVolumeUsd;
  const expBpsRaw = params.depthImpactSpreadExpansionBps ?? DEFAULT_DEPTH_IMPACT.spreadExpansionBps;
  const powRaw = params.depthImpactExponent ?? DEFAULT_DEPTH_IMPACT.exponent;

  return {
    enabled: Boolean(params.enableDepthImpactModel),
    refVolumeUsd: Math.max(2_000, Math.min(5_000_000, Number.isFinite(refRaw) ? refRaw : DEFAULT_DEPTH_IMPACT.refVolumeUsd)),
    spreadExpansionBps: Math.max(
      0,
      Math.min(200, Number.isFinite(expBpsRaw) ? expBpsRaw : DEFAULT_DEPTH_IMPACT.spreadExpansionBps),
    ),
    exponent: Math.max(0.5, Math.min(1.5, Number.isFinite(powRaw) ? powRaw : DEFAULT_DEPTH_IMPACT.exponent)),
  };
}

/**
 * Computes expected bid-ask spread expansion (in bps) for a single execution order
 * of `orderNotionalUsd`, anchored to user-configured spread expansion at `refVolumeUsd`.
 */
export function calcSpreadExpansionBps(
  orderNotionalUsd: number,
  config: DepthImpactConfig,
  volRangePct = 0,
  depthMultiplier = 1,
): number {
  if (!config.enabled || orderNotionalUsd <= 0 || config.spreadExpansionBps <= 0) {
    return 0;
  }
  const effectiveRefVol = Math.max(1_000, config.refVolumeUsd * Math.max(0.15, depthMultiplier));
  const volumeRatio = Math.max(0, orderNotionalUsd / effectiveRefVol);
  const volFactor = 1 + Math.max(0, volRangePct) * 10;
  const rawExpansion = config.spreadExpansionBps * Math.pow(volumeRatio, config.exponent) * volFactor;
  return Number(Math.min(500, rawExpansion).toFixed(3));
}

/**
 * Converts spread expansion into one-way execution slippage cost (USD) for an order leg.
 * Post-Only (passive) orders experience reduced spread-crossing drag (adverse fill/queue jump),
 * while aggressive/taker orders pay the full half-spread expansion.
 */
export function calcDepthImpactSlippageUsd(
  orderNotionalUsd: number,
  config: DepthImpactConfig,
  usePostOnly: boolean,
  volRangePct = 0,
  depthMultiplier = 1,
): number {
  if (!config.enabled || orderNotionalUsd <= 0 || config.spreadExpansionBps <= 0) {
    return 0;
  }
  const expansionBps = calcSpreadExpansionBps(orderNotionalUsd, config, volRangePct, depthMultiplier);
  const executionFactor = usePostOnly ? 0.5 : 1.0;
  const oneWayDragBps = expansionBps * 0.5 * executionFactor;
  return orderNotionalUsd * (oneWayDragBps / 10_000);
}

export function estimateStrategyOrderNotionalUsd(params: BacktestParams): number {
  const safeCap = Math.max(100, params.capitalUsd || 10_000);
  const safeLev = Math.max(1, params.leverage || 1);
  if (params.strategy === 'funding_arb') {
    const hedge = params.hedgeRatio ?? 1.0;
    const spotWeight = safeLev / (safeLev + 1.5);
    return Number((safeCap * spotWeight * Math.max(0.5, hedge)).toFixed(2));
  }
  if (params.strategy === 'market_making') {
    const maxPos = safeCap * (Math.max(5, params.maxInventoryPct || 35) / 100) * Math.min(safeLev, 5);
    return Number((maxPos * 0.16).toFixed(2));
  }
  // neutral_grid: per-grid order notional
  return Number(((safeCap * Math.min(safeLev, 3)) / Math.max(4, params.gridCount || 16)).toFixed(2));
}

export function previewDepthImpactCurve(params: BacktestParams): DepthImpactPreview {
  const config = resolveDepthImpactConfig(params);
  const activeConfig: DepthImpactConfig = { ...config, enabled: true };
  const estimatedOrderNotionalUsd = estimateStrategyOrderNotionalUsd(params);
  const executionFactor = params.usePostOnly ? 0.5 : 1.0;

  const spreadExpansionBps = calcSpreadExpansionBps(estimatedOrderNotionalUsd, activeConfig, 0, 1);
  const oneWayDragBps = Number((spreadExpansionBps * 0.5 * executionFactor).toFixed(2));
  const oneWayCostUsd = Number((estimatedOrderNotionalUsd * (oneWayDragBps / 10_000)).toFixed(2));

  const severity: 'low' | 'moderate' | 'high' =
    spreadExpansionBps >= 20 ? 'high' : spreadExpansionBps >= 8 ? 'moderate' : 'low';

  const tierVolumes = [
    Math.round(config.refVolumeUsd * 0.25),
    Math.round(config.refVolumeUsd),
    Math.round(config.refVolumeUsd * 2.5),
    Math.round(config.refVolumeUsd * 5),
  ];

  const tiers: DepthImpactTierPreview[] = tierVolumes.map((vol) => {
    const expBps = calcSpreadExpansionBps(vol, activeConfig, 0, 1);
    const dragBps = Number((expBps * 0.5 * executionFactor).toFixed(2));
    return {
      volumeUsd: vol,
      spreadExpansionBps: Number(expBps.toFixed(1)),
      oneWayDragBps: dragBps,
      oneWayCostUsd: Number((vol * (dragBps / 10_000)).toFixed(2)),
    };
  });

  return {
    config,
    estimatedOrderNotionalUsd,
    spreadExpansionBps: Number(spreadExpansionBps.toFixed(2)),
    oneWayDragBps,
    oneWayCostUsd,
    severity,
    tiers,
  };
}
