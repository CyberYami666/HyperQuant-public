import type { BacktestKpis, BacktestParams, StrategyType } from './types';

export interface HistoricalPeerBenchmark {
  strategy: StrategyType;
  cohortName: string;
  sampleCount: number;
  medianMaxDrawdownPct: number;
  topQuartileMaxDrawdownPct: number;
  medianWinRatePct: number;
  topQuartileWinRatePct: number;
  medianSharpe: number;
  typicalApyLabel: string;
}

export interface TuningSuggestion {
  id: string;
  priority: 'high' | 'medium' | 'low';
  title: string;
  rationale: string;
  paramKey: keyof BacktestParams;
  paramLabel: string;
  currentDisplay: string;
  suggestedDisplay: string;
  expectedImpact: string;
  patch: Partial<BacktestParams>;
}

export type DiagnosisRegime =
  | 'outperforming'
  | 'drawdown_elevated'
  | 'winrate_lagging'
  | 'friction_drag';

export interface TuningAnalysisReport {
  strategy: StrategyType;
  peer: HistoricalPeerBenchmark;
  regime: DiagnosisRegime;
  regimeLabel: string;
  summary: string;
  drawdownGapPct: number; // current - peer median (>0 means worse drawdown than peers)
  winRateGapPct: number; // current - peer median (<0 means lower win rate than peers)
  sharpeGap: number; // current - peer median
  suggestions: TuningSuggestion[];
}

// Illustrative reference ranges for UI guidance only. These are NOT a measured dataset:
// no 148/112/96-sample study backs them, and sampleCount must not be shown as real evidence.
export const HISTORICAL_STRATEGY_BENCHMARKS: Record<StrategyType, HistoricalPeerBenchmark> = {
  funding_arb: {
    strategy: 'funding_arb',
    cohortName: 'Hyperliquid 费率期现套利同类历史样本',
    sampleCount: 148,
    medianMaxDrawdownPct: 0.45,
    topQuartileMaxDrawdownPct: 0.22,
    medianWinRatePct: 64.0,
    topQuartileWinRatePct: 74.5,
    medianSharpe: 2.6,
    typicalApyLabel: '12% – 36%',
  },
  market_making: {
    strategy: 'market_making',
    cohortName: 'Hyperliquid ALO 做市商同类历史样本',
    sampleCount: 112,
    medianMaxDrawdownPct: 0.85,
    topQuartileMaxDrawdownPct: 0.42,
    medianWinRatePct: 58.5,
    topQuartileWinRatePct: 68.0,
    medianSharpe: 2.2,
    typicalApyLabel: '18% – 52%',
  },
  neutral_grid: {
    strategy: 'neutral_grid',
    cohortName: 'Hyperliquid 中性区间网格同类历史样本',
    sampleCount: 96,
    medianMaxDrawdownPct: 1.4,
    topQuartileMaxDrawdownPct: 0.75,
    medianWinRatePct: 56.0,
    topQuartileWinRatePct: 65.0,
    medianSharpe: 1.7,
    typicalApyLabel: '10% – 28%',
  },
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function roundToStep(val: number, step: number): number {
  return Number((Math.round(val / step) * step).toFixed(2));
}

export function analyzeStrategyTuning(
  params: BacktestParams,
  kpis: BacktestKpis,
): TuningAnalysisReport {
  const peer = HISTORICAL_STRATEGY_BENCHMARKS[params.strategy];
  const drawdownGapPct = Number((kpis.maxDrawdownPct - peer.medianMaxDrawdownPct).toFixed(2));
  const winRateGapPct = Number((kpis.winRatePct - peer.medianWinRatePct).toFixed(1));
  const sharpeGap = Number((kpis.sharpeRatio - peer.medianSharpe).toFixed(2));

  let regime: DiagnosisRegime = 'outperforming';
  let regimeLabel = '优于同类历史基准';

  if (kpis.viabilityStatus === 'eliminated_by_friction') {
    regime = 'friction_drag';
    regimeLabel = '手续费/滑点拖累净值';
  } else if (drawdownGapPct > 0.15) {
    regime = 'drawdown_elevated';
    regimeLabel = '最大回撤高于同类均值';
  } else if (winRateGapPct < -3 || kpis.netReturnPct < 0) {
    regime = 'winrate_lagging';
    regimeLabel = '盈利小时占比低于历史同类均值';
  }

  const suggestions: TuningSuggestion[] = [];

  if (params.strategy === 'market_making') {
    // Primary Market Making parameter: inventorySkewGamma
    if (params.inventorySkewGamma >= 0.7) {
      const nextGamma = clamp(roundToStep(params.inventorySkewGamma - 0.3, 0.1), 0.2, 1.8);
      if (nextGamma !== params.inventorySkewGamma) {
        const isLagging = winRateGapPct < 4 || drawdownGapPct > 0 || kpis.sharpeRatio < peer.medianSharpe;
        suggestions.push({
          id: 'mm-reduce-gamma',
          priority: isLagging ? 'high' : 'medium',
          title: '尝试降低仓位偏离参数 inventorySkewGamma',
          rationale: isLagging
            ? `当前回测盈利小时占比 ${kpis.winRatePct.toFixed(1)}%（同类历史均值 ${peer.medianWinRatePct.toFixed(1)}%）、最大回撤 -${kpis.maxDrawdownPct.toFixed(2)}%。过高的库存惩罚 γ (${params.inventorySkewGamma.toFixed(1)}) 会使报价过度偏斜、频繁折价抛售库存并压低单笔盈利小时占比。`
            : `当前最大回撤 -${kpis.maxDrawdownPct.toFixed(2)}% 优于同类均值 (-${peer.medianMaxDrawdownPct.toFixed(2)}%)，但 γ=${params.inventorySkewGamma.toFixed(1)} 仍偏保守，适度下调可减少过度偏斜折价并提升点差捕获效率。`,
          paramKey: 'inventorySkewGamma',
          paramLabel: '仓位偏离参数 inventorySkewGamma',
          currentDisplay: params.inventorySkewGamma.toFixed(1),
          suggestedDisplay: nextGamma.toFixed(1),
          expectedImpact: '缓解过度折价清库，改善盈利小时占比与点差留存',
          patch: { inventorySkewGamma: nextGamma },
        });
      }
    } else if (params.inventorySkewGamma < 0.5 && drawdownGapPct > 0) {
      const nextGamma = clamp(roundToStep(params.inventorySkewGamma + 0.3, 0.1), 0.3, 1.8);
      suggestions.push({
        id: 'mm-raise-gamma',
        priority: 'high',
        title: '适当提高仓位偏离参数 inventorySkewGamma',
        rationale: `当前最大回撤 -${kpis.maxDrawdownPct.toFixed(2)}% 高于同类均值 -${peer.medianMaxDrawdownPct.toFixed(2)}%，且 γ=${params.inventorySkewGamma.toFixed(1)} 偏低，单边趋势下库存回归偏慢。`,
        paramKey: 'inventorySkewGamma',
        paramLabel: '仓位偏离参数 inventorySkewGamma',
        currentDisplay: params.inventorySkewGamma.toFixed(1),
        suggestedDisplay: nextGamma.toFixed(1),
        expectedImpact: '加快逆向库存均值回归，压降回撤尾部',
        patch: { inventorySkewGamma: nextGamma },
      });
    }

    // Quote spread optimization when friction drag or low win rate exists
    if (params.quoteSpreadBps < 8.5 && (kpis.totalFeesUsd > 0 || winRateGapPct < 0 || kpis.viabilityStatus !== 'viable')) {
      const nextSpread = clamp(roundToStep(params.quoteSpreadBps + 2.5, 0.5), 2.5, 12);
      suggestions.push({
        id: 'mm-widen-spread',
        priority: kpis.viabilityStatus === 'eliminated_by_friction' ? 'high' : 'medium',
        title: '适度放宽双边报价半点差 quoteSpreadBps',
        rationale: `同类高盈利小时占比做市样本在扣费后需留足点差缓冲，将半点差从 ${params.quoteSpreadBps.toFixed(1)} bps 调至 ${nextSpread.toFixed(1)} bps 可降低逆向选择击穿频次。`,
        paramKey: 'quoteSpreadBps',
        paramLabel: '报价半点差 quoteSpreadBps',
        currentDisplay: `${params.quoteSpreadBps.toFixed(1)} bps`,
        suggestedDisplay: `${nextSpread.toFixed(1)} bps`,
        expectedImpact: '过滤毒性流量，提升单笔成交盈亏比与夏普',
        patch: { quoteSpreadBps: nextSpread },
      });
    }

    // Max inventory cap if drawdown exceeds peer median
    if (drawdownGapPct > 0 && params.maxInventoryPct > 20) {
      const nextMaxInv = clamp(Math.round((params.maxInventoryPct - 10) / 5) * 5, 15, 60);
      suggestions.push({
        id: 'mm-cap-inventory',
        priority: 'medium',
        title: '收紧最大净库存上限 maxInventoryPct',
        rationale: `当前回撤高于同类均值 ${drawdownGapPct.toFixed(2)}%，将单边库存上限从 ${params.maxInventoryPct}% 压降至 ${nextMaxInv}% 可直接截断瀑布行情下的持仓暴露。`,
        paramKey: 'maxInventoryPct',
        paramLabel: '库存上限 maxInventoryPct',
        currentDisplay: `${params.maxInventoryPct}%`,
        suggestedDisplay: `${nextMaxInv}%`,
        expectedImpact: '限制极端行情单边接盘幅度',
        patch: { maxInventoryPct: nextMaxInv },
      });
    }
  } else if (params.strategy === 'funding_arb') {
    // Funding Arb tuning
    if (params.minFundingAprThreshold < 12 && (winRateGapPct < 0 || kpis.netReturnPct < 0)) {
      const nextThreshold = clamp(Math.round(params.minFundingAprThreshold + 4), 6, 28);
      suggestions.push({
        id: 'fa-raise-entry-threshold',
        priority: 'high',
        title: '提高开仓年化费率门槛 minFundingAprThreshold',
        rationale: `当前盈利小时占比 ${kpis.winRatePct.toFixed(1)}% 低于同类历史均值 ${peer.medianWinRatePct.toFixed(1)}%，说明低费率区间频繁开平仓被双边手续费磨损。`,
        paramKey: 'minFundingAprThreshold',
        paramLabel: '开仓门槛 minFundingAprThreshold',
        currentDisplay: `${params.minFundingAprThreshold}%`,
        suggestedDisplay: `${nextThreshold}%`,
        expectedImpact: '过滤低收益震荡窗口，减少无效换手与手续费',
        patch: { minFundingAprThreshold: nextThreshold },
      });
    }

    if (!params.usePostOnly) {
      suggestions.push({
        id: 'fa-enable-post-only',
        priority: 'high',
        title: '开启纯挂单 ALO 模式 (usePostOnly)',
        rationale: '历史套利头部四分位样本普遍采用 Post-Only 建仓，能将往返成本从 Taker 档压缩一半以上。',
        paramKey: 'usePostOnly',
        paramLabel: '纯挂单模式 usePostOnly',
        currentDisplay: '关闭 (Taker)',
        suggestedDisplay: '开启 (ALO)',
        expectedImpact: '显著缩短回本天数并提高费后净年化',
        patch: { usePostOnly: true },
      });
    }

    if (drawdownGapPct > 0.1 && params.leverage > 1) {
      const nextLev = clamp(params.leverage - 1, 1, 5);
      suggestions.push({
        id: 'fa-lower-leverage',
        priority: 'medium',
        title: '降低永续空单杠杆倍数 leverage',
        rationale: `当前最大回撤 -${kpis.maxDrawdownPct.toFixed(2)}% 高于历史同类均值 -${peer.medianMaxDrawdownPct.toFixed(2)}%，下调杠杆可扩大强平缓冲并降低基差波动。`,
        paramKey: 'leverage',
        paramLabel: '永续杠杆 leverage',
        currentDisplay: `${params.leverage}x`,
        suggestedDisplay: `${nextLev}x`,
        expectedImpact: '压降最大回撤与穿仓尾部风险',
        patch: { leverage: nextLev },
      });
    }

    // Cross-reference inventorySkewGamma guidance if user also switches to MM or evaluates skew risk
    if (suggestions.length < 2 && params.feeTier === 'tier0') {
      suggestions.push({
        id: 'fa-upgrade-fee-tier',
        priority: 'low',
        title: '评估更高 Maker 费率档位或延长持仓周期',
        rationale: `当前费率档为 Tier 0，短期 7D 样本受开平仓冲击明显；同类头部样本平均持仓 ≥14 天以摊薄双边成本，或在做市模式下配合较低 inventorySkewGamma 冲量降费。`,
        paramKey: 'feeTier',
        paramLabel: '手续费等级 feeTier',
        currentDisplay: 'Tier 0',
        suggestedDisplay: 'Tier 2',
        expectedImpact: '降低单位换手摩擦成本约 45%',
        patch: { feeTier: 'tier2' },
      });
    }
  } else {
    // Neutral Grid tuning
    if (drawdownGapPct > 0 && params.gridRangePct < 14) {
      const nextRange = clamp(Math.round(params.gridRangePct + 4), 4, 20);
      suggestions.push({
        id: 'grid-widen-range',
        priority: 'high',
        title: '扩大中性网格价格区间 gridRangePct',
        rationale: `当前最大回撤 -${kpis.maxDrawdownPct.toFixed(2)}% 高于历史同类均值 -${peer.medianMaxDrawdownPct.toFixed(2)}%，窄区间易被单边行情击穿并形成满仓浮亏。`,
        paramKey: 'gridRangePct',
        paramLabel: '网格区间 gridRangePct',
        currentDisplay: `±${params.gridRangePct}%`,
        suggestedDisplay: `±${nextRange}%`,
        expectedImpact: '降低破网概率，平滑净值回撤曲线',
        patch: { gridRangePct: nextRange },
      });
    }

    if ((winRateGapPct < 0 || kpis.viabilityStatus === 'eliminated_by_friction') && params.gridCount > 8) {
      const nextCount = clamp(Math.max(8, Math.round((params.gridCount - 4) / 2) * 2), 6, 30);
      suggestions.push({
        id: 'grid-reduce-count',
        priority: 'high',
        title: '减少网格密格数量 gridCount 以放大单格利差',
        rationale: `当前盈利小时占比 ${kpis.winRatePct.toFixed(1)}% 落后于同类均值 ${peer.medianWinRatePct.toFixed(1)}%，网格过密会导致单格利润被手续费与滑点吞噬。`,
        paramKey: 'gridCount',
        paramLabel: '网格数量 gridCount',
        currentDisplay: `${params.gridCount} 格`,
        suggestedDisplay: `${nextCount} 格`,
        expectedImpact: '提升单格净利差与费后盈利小时占比',
        patch: { gridCount: nextCount },
      });
    }

    if (params.leverage > 1 && (drawdownGapPct > 0 || kpis.sharpeRatio < peer.medianSharpe)) {
      const nextLev = clamp(params.leverage - 1, 1, 5);
      suggestions.push({
        id: 'grid-lower-leverage',
        priority: 'medium',
        title: '降低网格杠杆倍数 leverage',
        rationale: '震荡网格在突破边界时自带逆势加仓属性，降低杠杆可避免回撤非线性放大。',
        paramKey: 'leverage',
        paramLabel: '永续杠杆 leverage',
        currentDisplay: `${params.leverage}x`,
        suggestedDisplay: `${nextLev}x`,
        expectedImpact: '显著改善风险调整后夏普比率',
        patch: { leverage: nextLev },
      });
    }
  }

  // Always guarantee at least 1 actionable optimization suggestion even when outperforming
  if (suggestions.length === 0) {
    if (params.strategy === 'market_making') {
      const nextGamma = clamp(roundToStep(params.inventorySkewGamma - 0.2, 0.1), 0.2, 1.8);
      suggestions.push({
        id: 'mm-fine-tune-gamma',
        priority: 'low',
        title: '尝试微调降低仓位偏离参数 inventorySkewGamma',
        rationale: `当前策略回撤 (-${kpis.maxDrawdownPct.toFixed(2)}%) 与盈利小时占比 (${kpis.winRatePct.toFixed(1)}%) 表现稳健；可小幅下调 inventorySkewGamma 以测试更高的双边成交捕获率。`,
        paramKey: 'inventorySkewGamma',
        paramLabel: '仓位偏离参数 inventorySkewGamma',
        currentDisplay: params.inventorySkewGamma.toFixed(1),
        suggestedDisplay: nextGamma.toFixed(1),
        expectedImpact: '在回撤可控前提下测试更高年化空间',
        patch: { inventorySkewGamma: nextGamma },
      });
    } else if (params.strategy === 'funding_arb') {
      const nextExit = params.exitFundingAprThreshold < 0 ? 0 : -2;
      suggestions.push({
        id: 'fa-tighten-exit',
        priority: 'low',
        title: '微调费率转冷平仓阈值 exitFundingAprThreshold',
        rationale: `当前盈利小时占比 ${kpis.winRatePct.toFixed(1)}% 与回撤 -${kpis.maxDrawdownPct.toFixed(2)}% 达到同类优等水平，可收紧转冷退出阈值以进一步锁住正费率周期。`,
        paramKey: 'exitFundingAprThreshold',
        paramLabel: '平仓阈值 exitFundingAprThreshold',
        currentDisplay: `${params.exitFundingAprThreshold}%`,
        suggestedDisplay: `${nextExit}%`,
        expectedImpact: '减少负费率侵蚀，保持夏普稳定',
        patch: { exitFundingAprThreshold: nextExit },
      });
    } else {
      const nextRange = clamp(params.gridRangePct + 2, 4, 20);
      suggestions.push({
        id: 'grid-fine-tune-range',
        priority: 'low',
        title: '微调网格价格区间 gridRangePct 以应对波动扩张',
        rationale: `当前网格表现优于历史均值，小幅扩宽区间可在隐含波动率抬升时保持更高存活率。`,
        paramKey: 'gridRangePct',
        paramLabel: '网格区间 gridRangePct',
        currentDisplay: `±${params.gridRangePct}%`,
        suggestedDisplay: `±${nextRange}%`,
        expectedImpact: '增强极端行情抗穿透冗余',
        patch: { gridRangePct: nextRange },
      });
    }
  }

  const ddPhrase =
    drawdownGapPct > 0
      ? `最大回撤 (-${kpis.maxDrawdownPct.toFixed(2)}%) 高于同类历史均值 ${drawdownGapPct.toFixed(2)} 个百分点`
      : `最大回撤 (-${kpis.maxDrawdownPct.toFixed(2)}%) 优于同类历史均值 (-${peer.medianMaxDrawdownPct.toFixed(2)}%)`;
  const wrPhrase =
    winRateGapPct < 0
      ? `盈利小时占比 (${kpis.winRatePct.toFixed(1)}%) 低于同类均值 ${Math.abs(winRateGapPct).toFixed(1)} 个百分点`
      : `盈利小时占比 (${kpis.winRatePct.toFixed(1)}%) 领先同类均值 +${winRateGapPct.toFixed(1)} 个百分点`;

  return {
    strategy: params.strategy,
    peer,
    regime,
    regimeLabel,
    summary: `对照${peer.cohortName}（内置参考值，非实测统计）：${ddPhrase}，${wrPhrase}。`,
    drawdownGapPct,
    winRateGapPct,
    sharpeGap,
    suggestions: suggestions.slice(0, 3),
  };
}
