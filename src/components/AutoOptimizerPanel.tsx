import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, Play, SlidersHorizontal } from 'lucide-react';
import {
  getDefaultSelectedParamKeys,
  getOptimizableParamsForStrategy,
  OPTIMIZATION_OBJECTIVES,
  runAutoParameterOptimization,
  type AutoOptimizationReport,
  type OptimizableParamKey,
  type OptimizationCandidate,
  type OptimizationObjectiveId,
} from '../quant/autoOptimizer';
import type { BacktestParams, HourlyCandle, HourlyFundingPoint, StrategyType } from '../quant/types';
import { formatSignedPct } from './format';

interface AutoOptimizerPanelProps {
  params: BacktestParams;
  candles: HourlyCandle[];
  fundingHistory: HourlyFundingPoint[];
  onApplyParams: (next: BacktestParams) => void;
}

const STRATEGY_NAMES: Record<StrategyType, string> = {
  funding_arb: '费率期现套利',
  market_making: '做市商返佣',
  neutral_grid: '中性区间网格',
};

export function AutoOptimizerPanel({
  params,
  candles,
  fundingHistory,
  onApplyParams,
}: AutoOptimizerPanelProps) {
  const availableSpecs = useMemo(
    () => getOptimizableParamsForStrategy(params.strategy),
    [params.strategy],
  );

  const [selectedKeys, setSelectedKeys] = useState<OptimizableParamKey[]>(() =>
    getDefaultSelectedParamKeys(params.strategy),
  );
  const [objective, setObjective] = useState<OptimizationObjectiveId>('max_sharpe');
  const [report, setReport] = useState<AutoOptimizationReport | null>(null);
  const [reportSignature, setReportSignature] = useState<string | null>(null);
  const [appliedRank, setAppliedRank] = useState<number | null>(null);
  const [runCounter, setRunCounter] = useState(0);

  // A report is only valid for the exact params + data window it was computed from.
  const windowSignature =
    candles.length >= 2 ? `${candles[0].timestamp}:${candles[candles.length - 1].timestamp}:${candles.length}` : 'empty';
  const currentSignature = JSON.stringify({ params, objective, selectedKeys, windowSignature });

  // Sync default parameter selections when strategy changes
  useEffect(() => {
    const defaults = getDefaultSelectedParamKeys(params.strategy);
    setSelectedKeys(defaults);
    setAppliedRank(null);
    if (candles.length >= 4 && fundingHistory.length >= 4) {
      setReport(
        runAutoParameterOptimization(params, candles, fundingHistory, defaults, objective),
      );
      setReportSignature(currentSignature);
    }
    // Only reset defaults when strategy or coin switches
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params.strategy, params.coin]);

  // Run initial evaluation if report hasn't been populated yet
  useEffect(() => {
    if (!report && candles.length >= 4 && fundingHistory.length >= 4) {
      setReport(
        runAutoParameterOptimization(params, candles, fundingHistory, selectedKeys, objective),
      );
      setReportSignature(currentSignature);
    }
  }, [report, params, candles, fundingHistory, selectedKeys, objective]);

  const toggleParamKey = (key: OptimizableParamKey) => {
    setSelectedKeys((prev) => {
      if (prev.includes(key)) {
        // Keep at least 1 parameter selected
        if (prev.length <= 1) return prev;
        return prev.filter((k) => k !== key);
      }
      return [...prev, key];
    });
  };

  const handleRunOptimization = () => {
    if (candles.length < 4 || fundingHistory.length < 4) return;
    const nextReport = runAutoParameterOptimization(
      params,
      candles,
      fundingHistory,
      selectedKeys,
      objective,
    );
    setReport(nextReport);
    setReportSignature(currentSignature);
    setAppliedRank(null);
    setRunCounter((n) => n + 1);
  };

  const handleApplyCandidate = (cand: OptimizationCandidate) => {
    onApplyParams({ ...params, ...cand.patch });
    setAppliedRank(cand.rank);
    window.setTimeout(() => {
      setAppliedRank((curr) => (curr === cand.rank ? null : curr));
    }, 1800);
  };

  const activeObjectiveMeta =
    OPTIMIZATION_OBJECTIVES.find((o) => o.id === objective) ?? OPTIMIZATION_OBJECTIVES[0];

  const isStale = report !== null && reportSignature !== currentSignature;

  return (
    <section
      aria-label="参数自动寻优工具"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-teal-600 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900">参数自动寻优工具</h3>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              {params.coin}-USD · {STRATEGY_NAMES[params.strategy]}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            自由勾选 1 个或多个策略参数与目标优化函数，通过多轮回测自动遍历参数空间并推荐最优组合
          </p>
        </div>

        <button
          type="button"
          onClick={handleRunOptimization}
          disabled={candles.length < 4}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <Play className="w-3.5 h-3.5" />
          <span>{isStale ? '按新配置重新寻优' : '启动自动寻优'}</span>
        </button>
      </div>

      {/* Optimizer Controls: Multi-Parameter Checkboxes + Objective Function Selector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div className="lg:col-span-8 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-slate-700">1. 选择待优化参数（可多选组合）</span>
            <span className="text-[11px] font-mono tabular-nums text-slate-400">
              已选 {selectedKeys.length} 项
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {availableSpecs.map((spec) => {
              const checked = selectedKeys.includes(spec.key);
              return (
                <label
                  key={spec.key}
                  className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs rounded-lg border transition-colors cursor-pointer select-none ${
                    checked
                      ? 'bg-teal-50/70 border-teal-500 text-slate-900 font-medium'
                      : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleParamKey(spec.key)}
                    className="w-3.5 h-3.5 accent-teal-600 cursor-pointer"
                  />
                  <span className="whitespace-nowrap">{spec.label}</span>
                </label>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-4 space-y-1.5">
          <label
            htmlFor="auto-opt-objective"
            className="block text-xs font-medium text-slate-700"
          >
            2. 目标优化函数
          </label>
          <select
            id="auto-opt-objective"
            aria-label="目标优化函数"
            value={objective}
            onChange={(e) => setObjective(e.target.value as OptimizationObjectiveId)}
            className="w-full px-3 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-medium focus:outline-none focus:border-teal-600 cursor-pointer"
          >
            {OPTIMIZATION_OBJECTIVES.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
          <p className="text-[11px] text-slate-500 leading-snug">
            {activeObjectiveMeta.description}
          </p>
        </div>
      </div>

      {/* Optimization Results */}
      {report && (
        <div className="space-y-4 pt-2 border-t border-slate-200">
          {/* Best Parameter Recommendation Banner */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 bg-slate-50/90 border border-slate-200/90 rounded-lg">
            <div className="space-y-1 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="font-semibold text-teal-700">推荐最优参数组合</span>
                <span className="text-slate-400">·</span>
                <span className="font-mono tabular-nums text-slate-500">
                  共回测 {report.totalEvaluated} 组组合 ({report.durationMs}ms
                  {runCounter > 0 ? ` · 第 ${runCounter} 次搜索` : ''})
                </span>
                {isStale && (
                  <span className="text-amber-700 font-medium">
                    · 条件已变更，点击右上角重新寻优
                  </span>
                )}
              </div>
              <div className="text-sm font-semibold font-mono tabular-nums text-slate-900">
                {report.best.paramSummary}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600">
                <span>
                  夏普 {report.baseline.kpis.sharpeRatio.toFixed(2)} →{' '}
                  <strong className="text-teal-700">
                    {report.best.kpis.sharpeRatio.toFixed(2)}
                  </strong>
                  {report.improvement.sharpeDelta !== 0 && (
                    <span
                      className={
                        report.improvement.sharpeDelta > 0 ? 'text-teal-700' : 'text-red-600'
                      }
                    >
                      {' '}
                      ({report.improvement.sharpeDelta > 0 ? '+' : ''}
                      {report.improvement.sharpeDelta.toFixed(2)})
                    </span>
                  )}
                </span>
                <span>
                  APY {formatSignedPct(report.baseline.kpis.annualizedApy, 1)} →{' '}
                  <strong className="text-slate-900">
                    {formatSignedPct(report.best.kpis.annualizedApy, 1)}
                  </strong>
                </span>
                <span>
                  最大回撤 -{report.baseline.kpis.maxDrawdownPct.toFixed(2)}% →{' '}
                  <strong className="text-slate-900">
                    -{report.best.kpis.maxDrawdownPct.toFixed(2)}%
                  </strong>
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => handleApplyCandidate(report.best)}
              className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                appliedRank === report.best.rank
                  ? 'bg-teal-600 text-white'
                  : 'bg-teal-600 hover:bg-teal-700 text-white'
              }`}
            >
              {appliedRank === report.best.rank ? (
                <>
                  <Check className="w-3.5 h-3.5" />
                  <span>已应用最优参数</span>
                </>
              ) : (
                <>
                  <span>一键应用最优参数</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>

          {/* Top 6 Candidate Leaderboard */}
          <div className="space-y-1.5">
            <div className="sm:hidden text-[11px] text-slate-400">左右滑动查看候选组合指标</div>
            <div className="overflow-x-auto -mx-2 px-2">
              <table className="w-full text-left border-collapse text-xs min-w-[640px]">
                <thead>
                  <tr className="border-b border-slate-200 text-[11px] text-slate-500">
                    <th className="py-2 pr-2 font-medium whitespace-nowrap">排名</th>
                    <th className="py-2 px-2 font-medium">候选参数组合</th>
                    <th className="py-2 px-2 text-right font-medium whitespace-nowrap">
                      目标值 ({activeObjectiveMeta.shortLabel})
                    </th>
                    <th className="py-2 px-2 text-right font-medium whitespace-nowrap">夏普比率</th>
                    <th className="py-2 px-2 text-right font-medium whitespace-nowrap">年化 APY</th>
                    <th className="py-2 px-2 text-right font-medium whitespace-nowrap">最大回撤</th>
                    <th className="py-2 px-2 text-right font-medium whitespace-nowrap">成交笔数</th>
                    <th className="py-2 pl-2 text-right font-medium whitespace-nowrap">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.topCandidates.map((cand) => {
                    const isBest = cand.rank === 1;
                    const isApplied = appliedRank === cand.rank;
                    return (
                      <tr
                        key={`${cand.rank}-${cand.paramSummary}`}
                        className={isBest ? 'bg-teal-50/40' : 'hover:bg-slate-50/70'}
                      >
                        <td className="py-2.5 pr-2 font-mono tabular-nums whitespace-nowrap">
                          <span
                            className={
                              isBest ? 'font-bold text-teal-700' : 'font-medium text-slate-500'
                            }
                          >
                            #{cand.rank}
                          </span>
                        </td>
                        <td className="py-2.5 px-2 font-mono tabular-nums text-slate-900 font-medium">
                          {cand.paramSummary}
                          {cand.isBaseline && (
                            <span className="ml-2 text-[11px] font-sans font-normal text-slate-500">
                              (当前配置)
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold text-teal-700 whitespace-nowrap">
                          {cand.objectiveDisplay}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800 whitespace-nowrap">
                          {cand.kpis.sharpeRatio.toFixed(2)}
                        </td>
                        <td
                          className={`py-2.5 px-2 text-right font-mono tabular-nums font-medium whitespace-nowrap ${
                            cand.kpis.annualizedApy >= 0 ? 'text-teal-700' : 'text-red-600'
                          }`}
                        >
                          {formatSignedPct(cand.kpis.annualizedApy, 2)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-red-600 whitespace-nowrap">
                          -{cand.kpis.maxDrawdownPct.toFixed(2)}%
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                          {cand.kpis.tradeCount}
                        </td>
                        <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => handleApplyCandidate(cand)}
                            className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                              isApplied
                                ? 'bg-teal-600 text-white'
                                : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                            }`}
                          >
                            {isApplied ? '已应用' : '采用'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
