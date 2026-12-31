import { resolveDepthImpactConfig } from './depthImpact';
import { resolveHedgeRatio } from './engine';
import { EXTREME_STRESS_PRESETS } from './stressInjection';
import type { BacktestParams, StrategyType } from './types';

export interface ParamDiffItem {
  label: string;
  baselineValue: string;
  currentValue: string;
}

const STRATEGY_NAMES: Record<StrategyType, string> = {
  funding_arb: '费率期现套利',
  market_making: '做市商返佣',
  neutral_grid: '中性区间网格',
};

function fmtUsdAbs(val: number): string {
  return `$${val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function feeTierShort(tier: BacktestParams['feeTier']): string {
  if (tier === 'mm_rebate') return 'Maker 返佣档';
  if (tier === 'tier2') return 'Tier 2';
  return 'Tier 0';
}

export function summarizeBacktestParams(params: BacktestParams): string {
  const stressTag = params.enableExtremeStressTest ? ' · 极端压力' : '';
  const depthCfg = resolveDepthImpactConfig(params);
  const depthTag = depthCfg.enabled ? ` · 深度冲击 +${depthCfg.spreadExpansionBps}bps` : '';
  return `${params.coin} · ${STRATEGY_NAMES[params.strategy]} · ${params.leverage}x · ${feeTierShort(params.feeTier)}${stressTag}${depthTag}`;
}

export function computeParamDiffs(baseline: BacktestParams, current: BacktestParams): ParamDiffItem[] {
  const diffs: ParamDiffItem[] = [];

  if (baseline.strategy !== current.strategy) {
    diffs.push({
      label: '策略模型',
      baselineValue: STRATEGY_NAMES[baseline.strategy],
      currentValue: STRATEGY_NAMES[current.strategy],
    });
  }
  if (baseline.coin !== current.coin) {
    diffs.push({
      label: '交易标的',
      baselineValue: `${baseline.coin}-USD`,
      currentValue: `${current.coin}-USD`,
    });
  }
  if (baseline.capitalUsd !== current.capitalUsd) {
    diffs.push({
      label: '投入本金',
      baselineValue: fmtUsdAbs(baseline.capitalUsd),
      currentValue: fmtUsdAbs(current.capitalUsd),
    });
  }
  if (baseline.feeTier !== current.feeTier) {
    diffs.push({
      label: '费率等级',
      baselineValue: feeTierShort(baseline.feeTier),
      currentValue: feeTierShort(current.feeTier),
    });
  }
  if (baseline.usePostOnly !== current.usePostOnly) {
    diffs.push({
      label: 'Post-Only',
      baselineValue: baseline.usePostOnly ? 'ALO 纯挂单' : '允许吃单',
      currentValue: current.usePostOnly ? 'ALO 纯挂单' : '允许吃单',
    });
  }
  if (baseline.leverage !== current.leverage) {
    diffs.push({
      label: '杠杆倍数',
      baselineValue: `${baseline.leverage}x`,
      currentValue: `${current.leverage}x`,
    });
  }
  const baseStress = Boolean(baseline.enableExtremeStressTest);
  const currStress = Boolean(current.enableExtremeStressTest);
  if (baseStress !== currStress) {
    diffs.push({
      label: '极端行情压力',
      baselineValue: baseStress ? '已开启' : '关闭',
      currentValue: currStress ? '已开启' : '关闭',
    });
  } else if (currStress) {
    const basePreset = baseline.extremeStressPreset ?? 'combined_black_swan';
    const currPreset = current.extremeStressPreset ?? 'combined_black_swan';
    if (basePreset !== currPreset) {
      diffs.push({
        label: '极端压力场景',
        baselineValue: EXTREME_STRESS_PRESETS[basePreset].label,
        currentValue: EXTREME_STRESS_PRESETS[currPreset].label,
      });
    }
  }
  const baseDepth = resolveDepthImpactConfig(baseline);
  const currDepth = resolveDepthImpactConfig(current);
  if (baseDepth.enabled !== currDepth.enabled) {
    diffs.push({
      label: '市场深度冲击模型',
      baselineValue: baseDepth.enabled ? `开启 (+${baseDepth.spreadExpansionBps} bps)` : '关闭',
      currentValue: currDepth.enabled ? `开启 (+${currDepth.spreadExpansionBps} bps)` : '关闭',
    });
  } else if (currDepth.enabled) {
    if (baseDepth.refVolumeUsd !== currDepth.refVolumeUsd) {
      diffs.push({
        label: '冲击基准交易量',
        baselineValue: fmtUsdAbs(baseDepth.refVolumeUsd),
        currentValue: fmtUsdAbs(currDepth.refVolumeUsd),
      });
    }
    if (baseDepth.spreadExpansionBps !== currDepth.spreadExpansionBps) {
      diffs.push({
        label: '预期价差扩展',
        baselineValue: `+${baseDepth.spreadExpansionBps} bps`,
        currentValue: `+${currDepth.spreadExpansionBps} bps`,
      });
    }
  }
  if (baseline.strategy === 'funding_arb' && current.strategy === 'funding_arb') {
    if (baseline.minFundingAprThreshold !== current.minFundingAprThreshold) {
      diffs.push({
        label: '开仓门槛',
        baselineValue: `${baseline.minFundingAprThreshold}%`,
        currentValue: `${current.minFundingAprThreshold}%`,
      });
    }
    if (baseline.exitFundingAprThreshold !== current.exitFundingAprThreshold) {
      diffs.push({
        label: '平仓阈值',
        baselineValue: `${baseline.exitFundingAprThreshold}%`,
        currentValue: `${current.exitFundingAprThreshold}%`,
      });
    }
    const baseHedge = resolveHedgeRatio(baseline);
    const currHedge = resolveHedgeRatio(current);
    if (Math.abs(baseHedge - currHedge) > 1e-6) {
      diffs.push({
        label: '动态对冲比率',
        baselineValue: `${Math.round(baseHedge * 100)}%`,
        currentValue: `${Math.round(currHedge * 100)}%`,
      });
    }
  }
  if (baseline.strategy === 'market_making' && current.strategy === 'market_making') {
    if (baseline.quoteSpreadBps !== current.quoteSpreadBps) {
      diffs.push({
        label: '报价点差',
        baselineValue: `${baseline.quoteSpreadBps.toFixed(1)} bps`,
        currentValue: `${current.quoteSpreadBps.toFixed(1)} bps`,
      });
    }
    if (baseline.inventorySkewGamma !== current.inventorySkewGamma) {
      diffs.push({
        label: '偏斜系数 γ',
        baselineValue: baseline.inventorySkewGamma.toFixed(1),
        currentValue: current.inventorySkewGamma.toFixed(1),
      });
    }
    if (baseline.maxInventoryPct !== current.maxInventoryPct) {
      diffs.push({
        label: '库存上限',
        baselineValue: `${baseline.maxInventoryPct}%`,
        currentValue: `${current.maxInventoryPct}%`,
      });
    }
  }
  if (baseline.strategy === 'neutral_grid' && current.strategy === 'neutral_grid') {
    if (baseline.gridRangePct !== current.gridRangePct) {
      diffs.push({
        label: '网格区间',
        baselineValue: `±${baseline.gridRangePct}%`,
        currentValue: `±${current.gridRangePct}%`,
      });
    }
    if (baseline.gridCount !== current.gridCount) {
      diffs.push({
        label: '网格档位',
        baselineValue: `${baseline.gridCount} 格`,
        currentValue: `${current.gridCount} 格`,
      });
    }
  }

  return diffs;
}
