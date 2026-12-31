import type { BacktestParams, StrategyType } from './types';

export const STRATEGY_PRESETS_STORAGE_KEY = 'hyperquant_strategy_presets_v1';
export const MAX_CUSTOM_PRESETS = 20;

export interface StrategyPreset {
  id: string;
  name: string;
  description: string;
  builtIn: boolean;
  savedAt: number;
  params: BacktestParams;
}

const STRATEGY_SHORT: Record<StrategyType, string> = {
  funding_arb: '费率套利',
  market_making: '双边做市',
  neutral_grid: '中性网格',
};

export const BUILTIN_STRATEGY_PRESETS: StrategyPreset[] = [
  {
    id: 'builtin-conservative-hype',
    name: '保守型-HYPE',
    description: '1x 低杠杆中性对冲 · 纯挂单低滑点 · 高开仓费率门槛',
    builtIn: true,
    savedAt: 1794816000000,
    params: {
      strategy: 'funding_arb',
      coin: 'HYPE',
      capitalUsd: 25000,
      feeTier: 'tier0',
      leverage: 1,
      usePostOnly: true,
      slippageBps: 1.5,
      fundingRateMode: 'historical_hourly',
      minFundingAprThreshold: 12,
      exitFundingAprThreshold: 2,
      hedgeRatio: 1.0,
      quoteSpreadBps: 4.5,
      inventorySkewGamma: 1.0,
      maxInventoryPct: 25,
      gridRangePct: 6,
      gridCount: 14,
    },
  },
  {
    id: 'builtin-aggressive-btc',
    name: '激进型-BTC',
    description: '4x 高杠杆 · 120% 超额空头对冲 · 低门槛全天候吃息',
    builtIn: true,
    savedAt: 1794816000000,
    params: {
      strategy: 'funding_arb',
      coin: 'BTC',
      capitalUsd: 50000,
      feeTier: 'tier2',
      leverage: 4,
      usePostOnly: true,
      slippageBps: 2.0,
      fundingRateMode: 'historical_hourly',
      minFundingAprThreshold: 4,
      exitFundingAprThreshold: -4,
      hedgeRatio: 1.2,
      quoteSpreadBps: 3.0,
      inventorySkewGamma: 0.6,
      maxInventoryPct: 45,
      gridRangePct: 10,
      gridCount: 24,
    },
  },
  {
    id: 'builtin-mm-eth',
    name: '稳健做市-ETH',
    description: 'Avellaneda-Stoikov 纯挂单做市 · 严格库存偏斜风控',
    builtIn: true,
    savedAt: 1794816000000,
    params: {
      strategy: 'market_making',
      coin: 'ETH',
      capitalUsd: 30000,
      feeTier: 'mm_rebate',
      leverage: 2,
      usePostOnly: true,
      slippageBps: 1.0,
      fundingRateMode: 'historical_hourly',
      minFundingAprThreshold: 8,
      exitFundingAprThreshold: 0,
      hedgeRatio: 1.0,
      quoteSpreadBps: 3.5,
      inventorySkewGamma: 1.1,
      maxInventoryPct: 30,
      gridRangePct: 8,
      gridCount: 16,
    },
  },
  {
    id: 'builtin-grid-sol',
    name: '区间网格-SOL',
    description: '±8% 等距 18 格震荡套利 · 2x 温和杠杆',
    builtIn: true,
    savedAt: 1794816000000,
    params: {
      strategy: 'neutral_grid',
      coin: 'SOL',
      capitalUsd: 20000,
      feeTier: 'tier0',
      leverage: 2,
      usePostOnly: true,
      slippageBps: 2.0,
      fundingRateMode: 'historical_hourly',
      minFundingAprThreshold: 8,
      exitFundingAprThreshold: 0,
      hedgeRatio: 1.0,
      quoteSpreadBps: 4.0,
      inventorySkewGamma: 0.8,
      maxInventoryPct: 30,
      gridRangePct: 8,
      gridCount: 18,
    },
  },
];

export function suggestPresetName(params: BacktestParams): string {
  const style =
    params.leverage <= 1
      ? '保守型'
      : params.leverage >= 4
        ? '激进型'
        : params.strategy === 'market_making'
          ? '做市型'
          : params.strategy === 'neutral_grid'
            ? '网格型'
            : '均衡型';
  return `${style}-${params.coin}`;
}

export function formatPresetMeta(params: BacktestParams): string {
  return `${params.coin} · ${STRATEGY_SHORT[params.strategy]} · ${params.leverage}x · $${Math.round(params.capitalUsd / 1000)}k`;
}

/**
 * Parses custom presets from localStorage safely, discarding malformed items.
 */
export function parseStoredCustomPresets(raw: string | null): StrategyPreset[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: StrategyPreset[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        item.name.trim().length > 0 &&
        item.params &&
        typeof item.params === 'object' &&
        typeof item.params.coin === 'string' &&
        typeof item.params.strategy === 'string'
      ) {
        valid.push({
          id: item.id,
          name: item.name.trim(),
          description:
            typeof item.description === 'string' && item.description.trim()
              ? item.description.trim()
              : formatPresetMeta(item.params),
          builtIn: false,
          savedAt: typeof item.savedAt === 'number' ? item.savedAt : Date.now(),
          params: { ...item.params },
        });
      }
    }
    return valid.slice(0, MAX_CUSTOM_PRESETS);
  } catch {
    return [];
  }
}

/**
 * Saves or overwrites (if same name exists in custom presets) a named BacktestParams preset.
 */
export function upsertCustomPreset(
  existingCustom: StrategyPreset[],
  name: string,
  params: BacktestParams,
  nowMs = Date.now(),
): { presets: StrategyPreset[]; saved: StrategyPreset } {
  const cleanName = name.trim() || suggestPresetName(params);
  const existingIdx = existingCustom.findIndex(
    (p) => p.name.toLowerCase() === cleanName.toLowerCase(),
  );

  const nextPreset: StrategyPreset = {
    id: existingIdx >= 0 ? existingCustom[existingIdx].id : `custom-preset-${nowMs}-${existingCustom.length + 1}`,
    name: cleanName,
    description: formatPresetMeta(params),
    builtIn: false,
    savedAt: nowMs,
    params: { ...params },
  };

  if (existingIdx >= 0) {
    const updated = [...existingCustom];
    updated.splice(existingIdx, 1);
    return {
      presets: [nextPreset, ...updated].slice(0, MAX_CUSTOM_PRESETS),
      saved: nextPreset,
    };
  }

  return {
    presets: [nextPreset, ...existingCustom].slice(0, MAX_CUSTOM_PRESETS),
    saved: nextPreset,
  };
}

export function deleteCustomPreset(
  existingCustom: StrategyPreset[],
  id: string,
): StrategyPreset[] {
  return existingCustom.filter((p) => p.id !== id);
}

/**
 * Finds if current BacktestParams exactly match a known preset's key fields.
 */
export function findMatchingPresetId(
  allPresets: StrategyPreset[],
  current: BacktestParams,
): string | null {
  for (const p of allPresets) {
    const a = p.params;
    if (
      a.strategy === current.strategy &&
      a.coin === current.coin &&
      a.capitalUsd === current.capitalUsd &&
      a.leverage === current.leverage &&
      a.feeTier === current.feeTier &&
      a.usePostOnly === current.usePostOnly &&
      a.slippageBps === current.slippageBps &&
      a.minFundingAprThreshold === current.minFundingAprThreshold &&
      a.exitFundingAprThreshold === current.exitFundingAprThreshold &&
      (a.hedgeRatio ?? 1) === (current.hedgeRatio ?? 1) &&
      a.quoteSpreadBps === current.quoteSpreadBps &&
      a.inventorySkewGamma === current.inventorySkewGamma &&
      a.maxInventoryPct === current.maxInventoryPct &&
      a.gridRangePct === current.gridRangePct &&
      a.gridCount === current.gridCount
    ) {
      return p.id;
    }
  }
  return null;
}
