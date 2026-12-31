import type { ExtremeStressPreset, HourlyCandle, HourlyFundingPoint } from './types';

export interface StressBarModifier {
  slippageMultiplier: number;
  spreadMultiplier: number;
  depthMultiplier: number;
  fillEfficiency: number;
  forcedTakerBoost: number;
  extraSlippageBps: number;
  stressTag?: 'slippage_pulse' | 'low_liquidity' | 'funding_jump';
}

export interface StressInjectionSummary {
  preset: ExtremeStressPreset;
  label: string;
  description: string;
  pulseCount: number;
  lowLiquidityHours: number;
  fundingJumpHours: number;
  peakSlippageMultiplier: number;
  minDepthMultiplier: number;
  extremeFundingRangeApr: string;
}

export interface StressedMarketSeries {
  candles: HourlyCandle[];
  fundingHistory: HourlyFundingPoint[];
  barModifiers: StressBarModifier[];
  summary: StressInjectionSummary;
}

export const EXTREME_STRESS_PRESETS: Record<
  ExtremeStressPreset,
  { label: string; description: string }
> = {
  combined_black_swan: {
    label: '综合黑天鹅 (脉冲+枯竭+费率跳变)',
    description: '同步注入 5.5x 滑点脉冲插针、78% 盘口深度枯竭窗口与 +330% / -315% APR 极端费率反转',
  },
  liquidity_slippage_crisis: {
    label: '流动性枯竭与滑点脉冲',
    description: '重点模拟做市商撤单导致的 7x 滑点脉冲与 85% 盘口深度塌陷窗口',
  },
  funding_whipsaw_shock: {
    label: '资金费率极端倒挂跳变',
    description: '重点模拟多空情绪急转下的 +420% / -420% APR 剧烈资金费率跳变与插针冲击',
  },
};

const NEUTRAL_MODIFIER: StressBarModifier = {
  slippageMultiplier: 1,
  spreadMultiplier: 1,
  depthMultiplier: 1,
  fillEfficiency: 1,
  forcedTakerBoost: 0,
  extraSlippageBps: 0,
};

export function applyExtremeMarketStress(
  candles: HourlyCandle[],
  fundingHistory: HourlyFundingPoint[],
  preset: ExtremeStressPreset = 'combined_black_swan',
): StressedMarketSeries {
  const n = Math.min(candles.length, fundingHistory.length);
  const outCandles: HourlyCandle[] = candles.map((c) => ({ ...c }));
  const outFunding: HourlyFundingPoint[] = fundingHistory.map((f) => ({ ...f }));
  const barModifiers: StressBarModifier[] = Array.from({ length: n }, () => ({
    ...NEUTRAL_MODIFIER,
  }));

  if (n < 12) {
    return {
      candles: outCandles,
      fundingHistory: outFunding,
      barModifiers,
      summary: {
        preset,
        label: EXTREME_STRESS_PRESETS[preset].label,
        description: EXTREME_STRESS_PRESETS[preset].description,
        pulseCount: 0,
        lowLiquidityHours: 0,
        fundingJumpHours: 0,
        peakSlippageMultiplier: 1,
        minDepthMultiplier: 1,
        extremeFundingRangeApr: '0%',
      },
    };
  }

  const isLiqFocus = preset === 'liquidity_slippage_crisis';
  const isFundFocus = preset === 'funding_whipsaw_shock';

  const pulseSlipMult = isLiqFocus ? 7.0 : isFundFocus ? 4.2 : 5.5;
  const pulseExtraBps = isLiqFocus ? 28 : isFundFocus ? 14 : 18;
  const lowLiqDepthMult = isLiqFocus ? 0.15 : isFundFocus ? 0.35 : 0.22;
  const lowLiqSpreadMult = isLiqFocus ? 4.8 : isFundFocus ? 2.5 : 3.8;
  const posJumpRate = isFundFocus ? 0.00048 : isLiqFocus ? 0.00024 : 0.00038;
  const negJumpRate = isFundFocus ? -0.00048 : isLiqFocus ? -0.00022 : -0.00036;

  // Deterministic window boundaries proportional to sample length
  const pulse1Start = Math.floor(n * 0.22);
  const pulse1End = Math.min(n - 1, pulse1Start + 2);
  const pulse2Start = Math.floor(n * 0.66);
  const pulse2End = Math.min(n - 1, pulse2Start + 2);

  const liq1Start = Math.floor(n * 0.34);
  const liq1End = Math.min(n - 1, Math.floor(n * 0.42));
  const liq2Start = Math.floor(n * 0.77);
  const liq2End = Math.min(n - 1, Math.floor(n * 0.84));

  const fundPosStart = Math.floor(n * 0.46);
  const fundPosEnd = Math.min(n - 1, Math.floor(n * 0.54));
  const fundNegStart = Math.floor(n * 0.67);
  const fundNegEnd = Math.min(n - 1, Math.floor(n * 0.75));

  let lowLiquidityHours = 0;
  let fundingJumpHours = 0;
  let pulseCount = 0;

  for (let i = 0; i < n; i++) {
    const cIdx = outCandles.length - n + i;
    const fIdx = outFunding.length - n + i;
    const c = outCandles[cIdx];
    const f = outFunding[fIdx];
    const mod = barModifiers[i];

    const inPulse1 = i >= pulse1Start && i <= pulse1End;
    const inPulse2 = i >= pulse2Start && i <= pulse2End;
    const inLiq = (i >= liq1Start && i <= liq1End) || (i >= liq2Start && i <= liq2End);
    const inFundPos = i >= fundPosStart && i <= fundPosEnd;
    const inFundNeg = i >= fundNegStart && i <= fundNegEnd;

    if (inPulse1 || inPulse2) {
      if (i === pulse1Start || i === pulse2Start) pulseCount += 1;
      const isDownShock = inPulse2 || i === pulse1Start;
      const shockMag = isLiqFocus ? 0.085 : 0.068;
      if (isDownShock) {
        c.low = Number((c.low * (1 - shockMag * 1.45)).toFixed(6));
        c.close = Number((c.close * (1 - shockMag)).toFixed(6));
      } else {
        c.high = Number((c.high * (1 + shockMag * 1.35)).toFixed(6));
        c.close = Number((c.close * (1 + shockMag * 0.75)).toFixed(6));
      }
      c.high = Math.max(c.high, c.open, c.close);
      c.low = Math.min(c.low, c.open, c.close);

      mod.slippageMultiplier = pulseSlipMult;
      mod.spreadMultiplier = lowLiqSpreadMult;
      mod.depthMultiplier = lowLiqDepthMult * 1.25;
      mod.fillEfficiency = 0.55;
      mod.forcedTakerBoost = 0.48;
      mod.extraSlippageBps = pulseExtraBps;
      mod.stressTag = 'slippage_pulse';
    } else if (inLiq) {
      lowLiquidityHours += 1;
      // Thin liquidity widens bar wick jitter
      const mid = (c.high + c.low) / 2;
      const half = Math.max((c.high - c.low) / 2, mid * 0.008);
      c.high = Number((mid + half * 1.65).toFixed(6));
      c.low = Number((mid - half * 1.65).toFixed(6));

      mod.slippageMultiplier = isLiqFocus ? 4.2 : 3.2;
      mod.spreadMultiplier = lowLiqSpreadMult;
      mod.depthMultiplier = lowLiqDepthMult;
      mod.fillEfficiency = 0.45;
      mod.forcedTakerBoost = 0.32;
      mod.extraSlippageBps = isLiqFocus ? 14 : 8;
      mod.stressTag = 'low_liquidity';
    }

    if (inFundPos) {
      fundingJumpHours += 1;
      f.fundingRate = posJumpRate;
      if (!mod.stressTag) mod.stressTag = 'funding_jump';
    } else if (inFundNeg) {
      fundingJumpHours += 1;
      f.fundingRate = negJumpRate;
      if (!mod.stressTag) mod.stressTag = 'funding_jump';
    }
  }

  const maxApr = Math.round(posJumpRate * 24 * 365 * 100);
  const minApr = Math.round(negJumpRate * 24 * 365 * 100);

  return {
    candles: outCandles,
    fundingHistory: outFunding,
    barModifiers,
    summary: {
      preset,
      label: EXTREME_STRESS_PRESETS[preset].label,
      description: EXTREME_STRESS_PRESETS[preset].description,
      pulseCount,
      lowLiquidityHours,
      fundingJumpHours,
      peakSlippageMultiplier: pulseSlipMult,
      minDepthMultiplier: lowLiqDepthMult,
      extremeFundingRangeApr: `${minApr}% ~ +${maxApr}%`,
    },
  };
}
