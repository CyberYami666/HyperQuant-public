import type {
  AvellanedaQuoteOutput,
  BacktestParams,
  BacktestPoint,
  BacktestResult,
  FeeTierId,
  FeeTierSpec,
  HourlyCandle,
  HourlyFundingPoint,
  StrategyType,
  StrategyViabilityStatus,
} from './types';
import { calcDepthImpactSlippageUsd, resolveDepthImpactConfig } from './depthImpact';
import {
  buildTheoreticalConstantFunding,
  matchHourlyFundingToCandles,
  resolveFundingRateMode,
} from './historicalFunding';
import { applyExtremeMarketStress, type StressBarModifier } from './stressInjection';

export const DEFAULT_HEDGE_RATIO = 1.0;

export function resolveHedgeRatio(params: Pick<BacktestParams, 'hedgeRatio'>): number {
  const raw = params.hedgeRatio ?? DEFAULT_HEDGE_RATIO;
  if (!Number.isFinite(raw)) return DEFAULT_HEDGE_RATIO;
  return Number(Math.max(0.5, Math.min(1.5, raw)).toFixed(2));
}

export interface FundingArbCapitalProfile {
  hedgeRatio: number;
  spotNotionalUsd: number;
  perpNotionalUsd: number;
  perpCollateralPoolUsd: number;
  perpInitialMarginUsd: number;
  deployedCapitalUsd: number;
  totalMarginUtilizationPct: number;
  perpMarginUtilizationPct: number;
  freeMarginBufferPct: number;
  netDeltaPct: number;
}

/**
 * Computes Spot + Dynamic Perp Hedge capital split and margin utilization.
 * Direct spot leg occupies L / (L + 1.5) of account equity, reserving 1.5 / (L + 1.5)
 * as the perp collateral pool so dynamic hedge ratios up to 1.5x (150%) map cleanly
 * onto [33.3%, 100%] perp margin utilization and monotonic portfolio margin utilization.
 *
 * The 1.5 is the MAXIMUM hedge ratio this policy funds — not the configured `hedgeRatio`.
 * It deliberately leaves (1.5 - h) / (L + 1.5) of equity idle so a position opened at `h` can
 * still be re-hedged up to 1.5x. Consequences worth knowing before changing it:
 *  - at the default h = 1 the backtest deploys (L + 1) / (L + 1.5) of equity (~85.7% at L = 2),
 *    preserving spare collateral for re-hedging up to 1.5x;
 *  - perp margin utilization is h / 1.5, independent of leverage;
 *  - substituting L / (L + h) here would make perp margin exactly equal the collateral pool,
 *    pinning utilization at 100% and tripping every margin guardrail on every bar.
 */
export function calcFundingArbCapitalProfile(
  equityUsd: number,
  leverage: number,
  hedgeRatio: number = DEFAULT_HEDGE_RATIO,
): FundingArbCapitalProfile {
  const safeEquity = Math.max(0, equityUsd);
  const safeLev = Math.max(1, leverage);
  const h = Math.max(0.5, Math.min(1.5, Number.isFinite(hedgeRatio) ? hedgeRatio : DEFAULT_HEDGE_RATIO));

  const spotWeight = safeLev / (safeLev + 1.5);
  const spotNotionalUsd = safeEquity * spotWeight;
  const perpCollateralPoolUsd = Math.max(0, safeEquity - spotNotionalUsd);
  const perpNotionalUsd = spotNotionalUsd * h;
  const perpInitialMarginUsd = perpNotionalUsd / safeLev;
  const deployedCapitalUsd = spotNotionalUsd + perpInitialMarginUsd;

  const totalMarginUtilizationPct =
    safeEquity > 0 ? Math.min(100, (deployedCapitalUsd / safeEquity) * 100) : 0;
  const perpMarginUtilizationPct =
    perpCollateralPoolUsd > 0 ? Math.min(100, (perpInitialMarginUsd / perpCollateralPoolUsd) * 100) : 0;
  const freeMarginBufferPct = Math.max(0, 100 - totalMarginUtilizationPct);
  const netDeltaPct =
    safeEquity > 0 ? ((spotNotionalUsd - perpNotionalUsd) / safeEquity) * 100 : 0;

  return {
    hedgeRatio: Number(h.toFixed(2)),
    spotNotionalUsd: Number(spotNotionalUsd.toFixed(2)),
    perpNotionalUsd: Number(perpNotionalUsd.toFixed(2)),
    perpCollateralPoolUsd: Number(perpCollateralPoolUsd.toFixed(2)),
    perpInitialMarginUsd: Number(perpInitialMarginUsd.toFixed(2)),
    deployedCapitalUsd: Number(deployedCapitalUsd.toFixed(2)),
    totalMarginUtilizationPct: Number(totalMarginUtilizationPct.toFixed(1)),
    perpMarginUtilizationPct: Number(perpMarginUtilizationPct.toFixed(1)),
    freeMarginBufferPct: Number(freeMarginBufferPct.toFixed(1)),
    netDeltaPct: Number(netDeltaPct.toFixed(1)),
  };
}

export const FEE_TIERS: Record<FeeTierId, FeeTierSpec> = {
  tier0: {
    id: 'tier0',
    label: 'Tier 0 基础用户 (<$5M 14D)',
    volumeRequirement: '< $5M 14日成交量',
    makerBps: 1.5, // 0.015%
    takerBps: 4.5, // 0.045%
    spotMakerBps: 4.0, // 0.040%
    spotTakerBps: 7.0, // 0.070%
  },
  tier2: {
    id: 'tier2',
    label: 'Tier 2 进阶做市 ($25M+ 14D)',
    volumeRequirement: '≥ $25M 14日成交量',
    makerBps: 0.8, // 0.008%
    takerBps: 3.5, // 0.035%
    spotMakerBps: 2.0, // 0.020%
    spotTakerBps: 5.0, // 0.050%
  },
  mm_rebate: {
    id: 'mm_rebate',
    label: 'Maker 返佣档 (>3% 挂单份额)',
    volumeRequirement: '返佣 -0.003% 需 >3% 挂单份额；Taker 按 $7B 档 0.024% 估算',
    makerBps: -0.3, // -0.003% rebate (official threshold: >3% maker volume share)
    takerBps: 2.4, // 0.024%
    spotMakerBps: 0.0, // 0%
    spotTakerBps: 4.0, // 0.040%
  },
};

export function calcFundingApr(hourlyFundingRate: number): number {
  return Number((hourlyFundingRate * 24 * 365 * 100).toFixed(2));
}

export function calcSpotPerpRoundTripBps(feeTier: FeeTierId, usePostOnly: boolean): number {
  const tier = FEE_TIERS[feeTier];
  // Spot + Perp open and close = 2 spot trades + 2 perp trades
  const spotLegBps = usePostOnly ? tier.spotMakerBps : tier.spotTakerBps;
  const perpLegBps = usePostOnly ? tier.makerBps : tier.takerBps;
  return Number((2 * spotLegBps + 2 * perpLegBps).toFixed(2));
}

export function calcBreakevenDays(roundTripCostBps: number, hourlyFundingRate: number): number | null {
  if (hourlyFundingRate <= 0) return null;
  if (roundTripCostBps <= 0) return 0;
  const dailyFundingBps = hourlyFundingRate * 24 * 10000;
  if (dailyFundingBps <= 0) return null;
  return Number((roundTripCostBps / dailyFundingBps).toFixed(2));
}

export function calcAvellanedaStoikovQuotes(input: {
  midPx: number;
  inventoryRatio: number; // -1 (full short) to +1 (full long)
  volatility1h: number; // decimal e.g. 0.008 = 0.8% hourly vol
  gamma: number; // risk aversion
  baseSpreadBps: number;
}): AvellanedaQuoteOutput {
  const { midPx, inventoryRatio, volatility1h, gamma, baseSpreadBps } = input;
  const safeMid = Math.max(midPx, 1e-8);
  // Reservation price shifts away from inventory risk: r = mid * (1 - q * gamma * sigma^2 * k)
  const varianceScaled = Math.max(volatility1h, 0.001) ** 2 * 120;
  const skewFrac = inventoryRatio * gamma * varianceScaled;
  const clampedSkewFrac = Math.max(-0.015, Math.min(0.015, skewFrac));
  const reservationPx = safeMid * (1 - clampedSkewFrac);
  const halfSpreadFrac = Math.max(baseSpreadBps, 0.5) / 10000;

  return {
    reservationPx,
    bidPx: reservationPx * (1 - halfSpreadFrac),
    askPx: reservationPx * (1 + halfSpreadFrac),
    skewBps: Number((-clampedSkewFrac * 10000).toFixed(2)),
    effectiveSpreadBps: Number((halfSpreadFrac * 2 * 10000).toFixed(2)),
  };
}

export function runStrategyBacktest(
  params: BacktestParams,
  candles: HourlyCandle[],
  fundingHistory: HourlyFundingPoint[],
): BacktestResult {
  const safeCapital = Math.max(100, params.capitalUsd);
  const tier = FEE_TIERS[params.feeTier];
  const fundingRateMode = resolveFundingRateMode(params);

  if (candles.length < 2 || fundingHistory.length < 2) {
    return {
      params,
      kpis: {
        initialCapitalUsd: safeCapital,
        finalEquityUsd: safeCapital,
        netReturnPct: 0,
        annualizedApy: 0,
        maxDrawdownPct: 0,
        sharpeRatio: 0,
        winRatePct: 0,
        totalFundingUsd: 0,
        totalSpreadUsd: 0,
        totalFeesUsd: 0,
        totalSlippageUsd: 0,
        grossPnlUsd: 0,
        netPnlUsd: 0,
        frictionDragPct: null,
        viabilityStatus: 'unprofitable',
        tradeCount: 0,
        breakevenDays: null,
        hoursSimulated: 0,
        avgMarginUtilizationPct: 0,
        peakMarginUtilizationPct: 0,
        fundingRateMode,
        matchedFundingHours: 0,
        fundingMatchCoveragePct: 0,
        positiveFundingSettlements: 0,
        negativeFundingSettlements: 0,
      },
      points: [],
    };
  }

  // Match each candle hour to its exact UTC-hour funding settlement point
  const aligned = matchHourlyFundingToCandles(candles, fundingHistory);
  const rawCandles = aligned.candles;
  const baseFunding =
    fundingRateMode === 'theoretical_estimate'
      ? buildTheoreticalConstantFunding(
          aligned.fundingPoints,
          params.theoreticalFundingAprOverride,
        ).series
      : aligned.fundingPoints;
  const n = rawCandles.length;

  const stressSeries = params.enableExtremeStressTest
    ? applyExtremeMarketStress(rawCandles, baseFunding, params.extremeStressPreset ?? 'combined_black_swan')
    : null;
  const sliceCandles = stressSeries ? stressSeries.candles : rawCandles;
  const sliceFunding = stressSeries ? stressSeries.fundingHistory : baseFunding;
  const barModifiers: StressBarModifier[] | null = stressSeries ? stressSeries.barModifiers : null;

  const points: BacktestPoint[] = [];
  let equity = safeCapital;
  let peakEquity = safeCapital;
  let maxDrawdownPct = 0;

  let cumFundingUsd = 0;
  let cumSpreadUsd = 0;
  let cumFeesUsd = 0;
  let cumSlippageUsd = 0;
  let tradeCount = 0;
  let positiveHours = 0;
  let positiveFundingSettlements = 0;
  let negativeFundingSettlements = 0;
  let sumMarginUtilizationPct = 0;
  let peakMarginUtilizationPct = 0;
  const hourlyReturns: number[] = [];

  // Strategy state
  const hedgeRatio = resolveHedgeRatio(params);
  let arbInPosition = false;
  let mmInventoryRatio = 0; // -1 to +1
  const initialPx = sliceCandles[0].close;
  const gridHalfBand = Math.max(0.01, params.gridRangePct / 100);
  const gridStep = (2 * gridHalfBand) / Math.max(4, params.gridCount);
  let lastGridIndex = 0;

  const perpFeeFrac = (params.usePostOnly ? tier.makerBps : tier.takerBps) / 10000;
  const spotFeeFrac = (params.usePostOnly ? tier.spotMakerBps : tier.spotTakerBps) / 10000;
  const slipFrac = (params.usePostOnly ? params.slippageBps * 0.2 : params.slippageBps) / 10000;
  const depthImpactCfg = resolveDepthImpactConfig(params);

  for (let i = 0; i < n; i++) {
    const candle = sliceCandles[i];
    const fundingRate = sliceFunding[i].fundingRate;
    const barMod = barModifiers ? barModifiers[i] : null;
    const prevEquity = equity;
    let hourFunding = 0;
    let hourSpread = 0;
    let hourFees = 0;
    let hourSlippage = 0;

    const prevClose = i > 0 ? sliceCandles[i - 1].close : candle.open;
    const ret1h = (candle.close - prevClose) / Math.max(prevClose, 1e-8);
    const rangePct = (candle.high - candle.low) / Math.max(candle.open, 1e-8);
    const stressSlipAddon = barMod ? barMod.extraSlippageBps / 10000 : 0;
    const stressSlipMult = barMod ? barMod.slippageMultiplier : 1;
    const stressFillEff = barMod ? barMod.fillEfficiency : 1;

    let hourMarginUtilizationPct = 0;

    if (params.strategy === 'funding_arb') {
      const profile = calcFundingArbCapitalProfile(equity, params.leverage, hedgeRatio);
      const spotNotional = profile.spotNotionalUsd;
      const perpNotional = profile.perpNotionalUsd;
      const fundingAprNow = calcFundingApr(fundingRate);

      const barDepthMult = barMod ? barMod.depthMultiplier : 1;

      if (!arbInPosition && fundingAprNow >= params.minFundingAprThreshold) {
        arbInPosition = true;
        tradeCount += 2;
        hourFees += spotNotional * spotFeeFrac + perpNotional * perpFeeFrac;
        hourSlippage += (spotNotional + perpNotional) * (slipFrac * stressSlipMult + stressSlipAddon);
        if (depthImpactCfg.enabled) {
          hourSlippage +=
            calcDepthImpactSlippageUsd(spotNotional, depthImpactCfg, params.usePostOnly, rangePct, barDepthMult) +
            calcDepthImpactSlippageUsd(perpNotional, depthImpactCfg, params.usePostOnly, rangePct, barDepthMult);
        }
      } else if (arbInPosition && fundingAprNow < params.exitFundingAprThreshold) {
        arbInPosition = false;
        tradeCount += 2;
        hourFees += spotNotional * spotFeeFrac + perpNotional * perpFeeFrac;
        hourSlippage += (spotNotional + perpNotional) * (slipFrac * stressSlipMult + stressSlipAddon);
        if (depthImpactCfg.enabled) {
          hourSlippage +=
            calcDepthImpactSlippageUsd(spotNotional, depthImpactCfg, params.usePostOnly, rangePct, barDepthMult) +
            calcDepthImpactSlippageUsd(perpNotional, depthImpactCfg, params.usePostOnly, rangePct, barDepthMult);
        }
      }

      if (arbInPosition) {
        hourMarginUtilizationPct = profile.totalMarginUtilizationPct;

        // Short perp dynamic hedge collects positive funding proportionally to perpNotional
        hourFunding += perpNotional * fundingRate;

        // Basis tracking drag on matched spot-perp hedged notional
        const matchedNotional = Math.min(spotNotional, perpNotional);
        const basisShockFactor = barMod ? 0.015 * barMod.spreadMultiplier : 0.015;
        const basisNoise = -ret1h * matchedNotional * basisShockFactor;

        // Residual net delta exposure when hedgeRatio != 1.0 (long-biased if < 1, short-biased if > 1)
        const netDeltaNotional = spotNotional - perpNotional;
        const residualDeltaPnl = netDeltaNotional * ret1h;
        hourSpread += basisNoise + residualDeltaPnl;

        // Dynamic hedge rebalancing cost when maintaining non-1:1 ratio during hourly price moves
        const hedgeDeviation = Math.abs(hedgeRatio - 1.0);
        if (hedgeDeviation > 1e-4 && Math.abs(ret1h) > 0.002) {
          const rebalanceNotional = perpNotional * hedgeDeviation * Math.min(0.25, Math.abs(ret1h) * 2.5);
          hourFees += rebalanceNotional * Math.abs(perpFeeFrac);
          hourSlippage += rebalanceNotional * (slipFrac * stressSlipMult + stressSlipAddon);
          if (depthImpactCfg.enabled) {
            hourSlippage += calcDepthImpactSlippageUsd(
              rebalanceNotional,
              depthImpactCfg,
              params.usePostOnly,
              rangePct,
              barDepthMult,
            );
          }
        }

        // High perp margin utilization (>85%) triggers defensive margin-buffer drag during sharp short-squeeze rallies
        if (profile.perpMarginUtilizationPct > 85 && ret1h > 0.012) {
          const squeezeExcess = (profile.perpMarginUtilizationPct - 85) / 15;
          const emergencyDeleveragingNotional = perpNotional * 0.12 * squeezeExcess;
          hourSlippage +=
            emergencyDeleveragingNotional * Math.max(0.0008, slipFrac * 2.5 + stressSlipAddon);
        }
      }
    } else if (params.strategy === 'market_making') {
      const volEstimate = Math.max(0.002, rangePct);
      // Volatility-adaptive spread: widen slightly during high-vol hours like real AS MM
      const adaptiveHalfSpreadBps = params.quoteSpreadBps + volEstimate * 10000 * 0.03;
      const quote = calcAvellanedaStoikovQuotes({
        midPx: prevClose,
        inventoryRatio: mmInventoryRatio,
        volatility1h: volEstimate,
        gamma: params.inventorySkewGamma,
        baseSpreadBps: adaptiveHalfSpreadBps,
      });

      const halfSpreadFrac = quote.effectiveSpreadBps / 2 / 10000;
      const maxPosUsd = equity * (params.maxInventoryPct / 100) * Math.min(params.leverage, 5);
      const clipNotional = maxPosUsd * 0.16;

      // Intra-hour oscillation generates round-trip maker fills; wide spreads & illiquid windows decay fill probability
      const trendEfficiency = Math.abs(ret1h) / Math.max(rangePct, 0.0005);
      const twoSidedFactor = Math.max(0.2, 1 - trendEfficiency * 0.72);
      const spreadDecay = Math.min(1.1, 3.6 / Math.max(adaptiveHalfSpreadBps, 2.0));
      const roundTrips = Math.min(
        8.0,
        // No price range => no passive fills. The previous 0.5 floor let a completely flat
        // market accrue spread income every hour (positive APY with zero volatility).
        Math.max(0, (rangePct / 0.0028) * twoSidedFactor * spreadDecay * stressFillEff),
      );

      // Only resting post-only quotes earn the spread; taker-mode configs cross it instead.
      const grossSpreadCapture = params.usePostOnly
        ? clipNotional * roundTrips * halfSpreadFrac * 2
        : 0;

      // Adverse selection is a cost of getting filled; with no fills there is nothing to be adversely selected on.
      const directionalShock = Math.max(0, Math.abs(ret1h) - halfSpreadFrac * 2.4 - 0.0035);
      const adverseSelectionCost =
        roundTrips > 0
          ? clipNotional * directionalShock * (0.28 + 0.35 * trendEfficiency + 0.2 * Math.abs(mmInventoryRatio))
          : 0;

      // Inventory mean-reverts swiftly via AS reservation price skew (gamma-driven)
      const rawDelta = (-ret1h / Math.max(volEstimate, 0.006)) * 0.14;
      const skewMeanReversion = -mmInventoryRatio * (0.42 + 0.18 * params.inventorySkewGamma);
      const prevInv = mmInventoryRatio;
      mmInventoryRatio = Math.max(-1, Math.min(1, mmInventoryRatio + rawDelta + skewMeanReversion));

      const inventoryMtmPnl = prevInv * (maxPosUsd * 0.25) * ret1h;
      const inventoryFunding = -prevInv * (maxPosUsd * 0.25) * fundingRate;

      const tradedNotional = clipNotional * roundTrips * 2;
      const barDepthMult = barMod ? barMod.depthMultiplier : 1;
      // Maker fee can be negative (rebate)! Stress pulse forces partial emergency taker hedge slippage
      hourFees += tradedNotional * perpFeeFrac;
      hourSlippage += params.usePostOnly
        ? tradedNotional * stressSlipAddon * 0.45
        : tradedNotional * (slipFrac * stressSlipMult * 0.25 + stressSlipAddon);
      if (depthImpactCfg.enabled) {
        const fills = Math.max(1, roundTrips * 2);
        hourSlippage +=
          calcDepthImpactSlippageUsd(clipNotional, depthImpactCfg, params.usePostOnly, rangePct, barDepthMult) * fills;
      }

      hourSpread += grossSpreadCapture - adverseSelectionCost + inventoryMtmPnl;
      hourFunding += inventoryFunding;
      if (roundTrips > 0) tradeCount += Math.max(1, Math.round(roundTrips * 2));
      const activeInvNotional = Math.abs(mmInventoryRatio) * maxPosUsd * 0.5 + clipNotional;
      hourMarginUtilizationPct =
        equity > 0 ? Math.min(100, (activeInvNotional / (equity * Math.max(1, params.leverage))) * 100) : 0;
    } else if (params.strategy === 'neutral_grid') {
      const relMove = (candle.close - initialPx) / initialPx;
      const clampedMove = Math.max(-gridHalfBand, Math.min(gridHalfBand, relMove));
      const newGridIndex = Math.round(clampedMove / gridStep);
      const gridCrossings = Math.abs(newGridIndex - lastGridIndex);
      const intraBarCrossings = Math.floor((rangePct / Math.max(gridStep, 0.0015)) * stressFillEff);
      const totalFills = gridCrossings + Math.min(3, intraBarCrossings);

      const perGridNotional = (equity * Math.min(params.leverage, 3)) / Math.max(4, params.gridCount);
      if (totalFills > 0) {
        // Realized grid profit per full step reversal
        hourSpread += totalFills * perGridNotional * gridStep * 0.72;
        const gridTraded = totalFills * perGridNotional;
        const barDepthMult = barMod ? barMod.depthMultiplier : 1;
        hourFees += gridTraded * perpFeeFrac;
        hourSlippage += params.usePostOnly
          ? gridTraded * stressSlipAddon * 0.45
          : gridTraded * (slipFrac * stressSlipMult * 0.25 + stressSlipAddon);
        if (depthImpactCfg.enabled) {
          hourSlippage +=
            calcDepthImpactSlippageUsd(perGridNotional, depthImpactCfg, params.usePostOnly, rangePct, barDepthMult) *
            totalFills;
        }
        tradeCount += totalFills;
      }

      // Inventory exposure when price drifts away from center (mean-reverting short above, long below)
      const invExposureRatio = -clampedMove / gridHalfBand;
      const invNotional = invExposureRatio * equity * 0.45 * Math.min(params.leverage, 3);
      // Out-of-range tail drift penalty if price exits grid band
      const outOfBandExcess = Math.max(0, Math.abs(relMove) - gridHalfBand);
      const outOfBandMtm =
        outOfBandExcess > 0 ? -Math.sign(relMove) * ret1h * equity * 0.55 : invNotional * ret1h * 0.75;
      hourSpread += outOfBandMtm;
      hourFunding += -invNotional * fundingRate;
      lastGridIndex = newGridIndex;
      hourMarginUtilizationPct =
        equity > 0
          ? Math.min(100, ((Math.abs(invNotional) + perGridNotional * 2) / (equity * Math.max(1, params.leverage))) * 100)
          : 0;
    }

    const hourPnl = hourFunding + hourSpread - hourFees - hourSlippage;
    equity = Math.max(0, equity + hourPnl);
    if (hourPnl > 0) positiveHours += 1;

    sumMarginUtilizationPct += hourMarginUtilizationPct;
    if (hourMarginUtilizationPct > peakMarginUtilizationPct) {
      peakMarginUtilizationPct = hourMarginUtilizationPct;
    }

    cumFundingUsd += hourFunding;
    cumSpreadUsd += hourSpread;
    cumFeesUsd += hourFees;
    cumSlippageUsd += hourSlippage;

    if (equity > peakEquity) peakEquity = equity;
    const ddPct = peakEquity > 0 ? ((peakEquity - equity) / peakEquity) * 100 : 0;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    hourlyReturns.push(prevEquity > 0 ? hourPnl / prevEquity : 0);

    if (hourFunding > 1e-6) positiveFundingSettlements += 1;
    else if (hourFunding < -1e-6) negativeFundingSettlements += 1;

    points.push({
      timestamp: candle.timestamp,
      price: candle.close,
      fundingRate,
      equityUsd: Number(equity.toFixed(2)),
      drawdownPct: Number(ddPct.toFixed(3)),
      hourlyPnlUsd: Number(hourPnl.toFixed(2)),
      cumFundingUsd: Number(cumFundingUsd.toFixed(2)),
      cumSpreadUsd: Number(cumSpreadUsd.toFixed(2)),
      cumFeesUsd: Number(cumFeesUsd.toFixed(2)),
      cumSlippageUsd: Number(cumSlippageUsd.toFixed(2)),
      marginUtilizationPct: Number(hourMarginUtilizationPct.toFixed(1)),
      stressTag: barMod?.stressTag,
      fundingMatchedExact:
        fundingRateMode === 'historical_hourly' ? Boolean(aligned.exactMatchFlags[i]) : false,
    });
  }

  const netReturnPct = ((equity - safeCapital) / safeCapital) * 100;
  // Compound annualization; a linear netReturn * (8760/n) overstates short samples.
  const rawAnnualizedApy =
    equity > 0 ? (Math.exp(Math.log(equity / safeCapital) * (8760 / n)) - 1) * 100 : -100;
  // Extremely short windows can overflow Math.exp; never surface Infinity/NaN in KPIs.
  const annualizedApy = Number.isFinite(rawAnnualizedApy) ? rawAnnualizedApy : 0;

  const meanRet = hourlyReturns.reduce((a, b) => a + b, 0) / hourlyReturns.length;
  const variance =
    hourlyReturns.reduce((acc, r) => acc + (r - meanRet) ** 2, 0) / Math.max(1, hourlyReturns.length - 1);
  const stdDev = Math.sqrt(variance);
  const sharpeRatio = stdDev > 1e-9 ? (meanRet / stdDev) * Math.sqrt(8760) : 0;

  const avgFunding = sliceFunding.reduce((a, b) => a + b.fundingRate, 0) / sliceFunding.length;
  const breakevenDays =
    params.strategy === 'funding_arb'
      ? calcBreakevenDays(calcSpotPerpRoundTripBps(params.feeTier, params.usePostOnly), avgFunding)
      : null;

  const grossPnlUsd = cumFundingUsd + cumSpreadUsd;
  const netPnlUsd = equity - safeCapital;
  const totalFrictionUsd = cumFeesUsd + cumSlippageUsd;
  const frictionDragPct =
    grossPnlUsd > 1e-6 ? Number(((totalFrictionUsd / grossPnlUsd) * 100).toFixed(1)) : null;

  let viabilityStatus: StrategyViabilityStatus;
  // A zero-variance sample yields Sharpe 0 even when every hour is profitable,
  // so "no measurable risk" must not veto an otherwise profitable strategy.
  const sharpePositive = sharpeRatio > 0 || (stdDev < 1e-9 && netPnlUsd > 0);
  if (netPnlUsd > 0 && sharpePositive) {
    viabilityStatus = 'viable';
  } else if (grossPnlUsd > 0 && netPnlUsd <= 0) {
    viabilityStatus = 'eliminated_by_friction';
  } else {
    viabilityStatus = 'unprofitable';
  }

  return {
    params,
    kpis: {
      initialCapitalUsd: safeCapital,
      finalEquityUsd: Number(equity.toFixed(2)),
      netReturnPct: Number(netReturnPct.toFixed(2)),
      annualizedApy: Number(annualizedApy.toFixed(2)),
      maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
      sharpeRatio: Number(Math.max(-25, Math.min(30, sharpeRatio)).toFixed(2)),
      winRatePct: Number(((positiveHours / n) * 100).toFixed(1)),
      totalFundingUsd: Number(cumFundingUsd.toFixed(2)),
      totalSpreadUsd: Number(cumSpreadUsd.toFixed(2)),
      totalFeesUsd: Number(cumFeesUsd.toFixed(2)),
      totalSlippageUsd: Number(cumSlippageUsd.toFixed(2)),
      grossPnlUsd: Number(grossPnlUsd.toFixed(2)),
      netPnlUsd: Number(netPnlUsd.toFixed(2)),
      frictionDragPct,
      viabilityStatus,
      tradeCount,
      breakevenDays,
      hoursSimulated: n,
      avgMarginUtilizationPct: Number((sumMarginUtilizationPct / n).toFixed(1)),
      peakMarginUtilizationPct: Number(peakMarginUtilizationPct.toFixed(1)),
      fundingRateMode,
      matchedFundingHours:
        fundingRateMode === 'historical_hourly' ? aligned.matchedExactHours : 0,
      fundingMatchCoveragePct:
        fundingRateMode === 'historical_hourly' ? aligned.matchCoveragePct : 0,
      positiveFundingSettlements,
      negativeFundingSettlements,
    },
    points,
  };
}

export interface StrategyScreeningRow {
  strategy: StrategyType;
  result: BacktestResult;
}

export function evaluateAllStrategiesViability(
  baseParams: BacktestParams,
  candles: HourlyCandle[],
  fundingHistory: HourlyFundingPoint[],
): StrategyScreeningRow[] {
  const strategies: StrategyType[] = ['funding_arb', 'market_making', 'neutral_grid'];
  return strategies.map((strategy) => ({
    strategy,
    result: runStrategyBacktest({ ...baseParams, strategy }, candles, fundingHistory),
  }));
}
