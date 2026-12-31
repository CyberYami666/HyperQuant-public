import { useMemo, useState } from 'react';
import { GitCompareArrows, X } from 'lucide-react';
import { computeParamDiffs, summarizeBacktestParams } from '../quant/comparison';
import { buildDualBacktestComparison } from '../quant/dualBacktestComparison';
import type { BacktestParams, BacktestResult } from '../quant/types';
import { formatSignedPct, formatTimeShort, formatUsd } from './format';

interface DualAxisBacktestChartProps {
  paramsA: BacktestParams;
  paramsB: BacktestParams;
  resultA: BacktestResult;
  resultB: BacktestResult;
  onPromoteBToA: () => void;
  onCloseCompare: () => void;
}

export function DualAxisBacktestChart({
  paramsA,
  paramsB,
  resultA,
  resultB,
  onPromoteBToA,
  onCloseCompare,
}: DualAxisBacktestChartProps) {
  const [axisScaleMode, setAxisScaleMode] = useState<'dual_equity' | 'dual_return'>('dual_equity');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const comparison = useMemo(
    () => buildDualBacktestComparison(resultA, resultB),
    [resultA, resultB],
  );
  const paramDiffs = useMemo(() => computeParamDiffs(paramsA, paramsB), [paramsA, paramsB]);

  const chart = useMemo(() => {
    const pts = comparison.points;
    if (pts.length < 2) return null;

    const w = 780;
    const h = 250;
    const padL = 70;
    const padR = 70;
    const padT = 22;
    const padB = 24;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const leftAxis =
      axisScaleMode === 'dual_equity' ? comparison.leftAxisEquity : comparison.leftAxisReturn;
    const rightAxis =
      axisScaleMode === 'dual_equity' ? comparison.rightAxisEquity : comparison.rightAxisReturn;

    const leftSpan = Math.max(leftAxis.max - leftAxis.min, 1e-4);
    const rightSpan = Math.max(rightAxis.max - rightAxis.min, 1e-4);

    const toX = (i: number) => padL + (i / (pts.length - 1)) * plotW;
    const toLeftY = (v: number) => padT + (1 - (v - leftAxis.min) / leftSpan) * plotH;
    const toRightY = (v: number) => padT + (1 - (v - rightAxis.min) / rightSpan) * plotH;

    const coords = pts.map((p, i) => {
      const valA = axisScaleMode === 'dual_equity' ? p.equityAUsd : p.returnAPct;
      const valB = axisScaleMode === 'dual_equity' ? p.equityBUsd : p.returnBPct;
      return {
        i,
        p,
        x: toX(i),
        yA: toLeftY(valA),
        yB: toRightY(valB),
      };
    });

    const pathA = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.yA.toFixed(1)}`)
      .join(' ');
    const pathB = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.yB.toFixed(1)}`)
      .join(' ');

    const leftTicks = leftAxis.ticks.map((val, idx) => ({
      val,
      y: padT + (idx / (leftAxis.ticks.length - 1)) * plotH,
    }));
    const rightTicks = rightAxis.ticks.map((val, idx) => ({
      val,
      y: padT + (idx / (rightAxis.ticks.length - 1)) * plotH,
    }));

    return {
      w,
      h,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      coords,
      pathA,
      pathB,
      leftTicks,
      rightTicks,
    };
  }, [comparison, axisScaleMode]);

  const activeHover =
    hoverIdx !== null && chart
      ? chart.coords[hoverIdx]
      : chart?.coords[chart.coords.length - 1] ?? null;

  const formatAxisTick = (val: number) => {
    if (axisScaleMode === 'dual_return') {
      return `${val >= 0 ? '+' : ''}${val.toFixed(2)}%`;
    }
    return `$${Math.round(val).toLocaleString('en-US')}`;
  };

  const kA = resultA.kpis;
  const kB = resultB.kpis;

  return (
    <section
      aria-label="双组参数回测双坐标轴对比"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3 pb-4 border-b border-slate-200">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <GitCompareArrows className="w-4 h-4 text-blue-600 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900">
              方案 A vs 方案 B 双坐标轴回测对比（{paramsA.coin}-USD 同历史周期）
            </h3>
          </div>
          <div className="flex flex-col gap-0.5 text-[11px] font-mono tabular-nums">
            <span className="text-teal-700 font-medium">
              左轴 · 方案 A: {summarizeBacktestParams(paramsA)}
            </span>
            <span className="text-blue-700 font-medium">
              右轴 · 方案 B: {summarizeBacktestParams(paramsB)}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="双坐标轴刻度模式"
            className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg text-[11px]"
          >
            <button
              type="button"
              onClick={() => setAxisScaleMode('dual_equity')}
              aria-pressed={axisScaleMode === 'dual_equity'}
              className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                axisScaleMode === 'dual_equity'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              双轴净值 ($)
            </button>
            <button
              type="button"
              onClick={() => setAxisScaleMode('dual_return')}
              aria-pressed={axisScaleMode === 'dual_return'}
              className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                axisScaleMode === 'dual_return'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              双轴收益率 (%)
            </button>
          </div>

          <button
            type="button"
            onClick={onPromoteBToA}
            className="px-2.5 py-1.5 text-[11px] font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            将方案 B 设为方案 A
          </button>

          <button
            type="button"
            onClick={onCloseCompare}
            aria-label="退出双组参数对比"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Parameter Differences Strip */}
      {paramDiffs.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3.5 py-2.5 bg-slate-50 border border-slate-200/80 rounded-lg text-xs font-mono tabular-nums">
          <span className="font-sans font-medium text-slate-700">当前核心参数差异:</span>
          {paramDiffs.slice(0, 6).map((d) => (
            <span key={d.label} className="text-slate-600">
              {d.label}: <span className="text-teal-700 font-medium">{d.baselineValue}</span> vs{' '}
              <span className="text-blue-700 font-medium">{d.currentValue}</span>
            </span>
          ))}
        </div>
      )}

      {/* Hover Readout Strip */}
      {activeHover && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="text-slate-500">{formatTimeShort(activeHover.p.timestamp)}</span>
            <span className="font-semibold text-teal-700">
              方案 A: {formatUsd(activeHover.p.equityAUsd)} (
              {formatSignedPct(activeHover.p.returnAPct, 2)})
            </span>
            <span className="font-semibold text-blue-700">
              方案 B: {formatUsd(activeHover.p.equityBUsd)} (
              {formatSignedPct(activeHover.p.returnBPct, 2)})
            </span>
          </div>
          <span
            className={`font-semibold ${
              activeHover.p.diffUsd >= 0 ? 'text-blue-700' : 'text-teal-700'
            }`}
          >
            差值 (B − A): {activeHover.p.diffUsd >= 0 ? '+' : '-'}
            {formatUsd(Math.abs(activeHover.p.diffUsd))} (
            {formatSignedPct(activeHover.p.diffReturnPct, 2)})
          </span>
        </div>
      )}

      {/* Dual Y-Axis SVG Chart */}
      {chart && (
        <>
          <svg
            viewBox={`0 0 ${chart.w} ${chart.h}`}
            className="w-full h-auto overflow-visible"
            role="img"
            aria-label="方案 A 与方案 B 双坐标轴回测净值对比图"
            onMouseLeave={() => setHoverIdx(null)}
          >
            {/* Axis Title Labels */}
            <text
              x={chart.padL}
              y={12}
              textAnchor="start"
              fill="#0D9488"
              fontSize="10"
              fontWeight="600"
            >
              左轴 · 方案 A ({axisScaleMode === 'dual_equity' ? 'USD' : '%'})
            </text>
            <text
              x={chart.w - chart.padR}
              y={12}
              textAnchor="end"
              fill="#2563EB"
              fontSize="10"
              fontWeight="600"
            >
              右轴 · 方案 B ({axisScaleMode === 'dual_equity' ? 'USD' : '%'})
            </text>

            {/* Horizontal Grid + Left Axis (Group A - Teal) + Right Axis (Group B - Blue) */}
            {chart.leftTicks.map((tick, idx) => (
              <g key={`dual-tick-${idx}`}>
                <line
                  x1={chart.padL}
                  y1={tick.y}
                  x2={chart.w - chart.padR}
                  y2={tick.y}
                  stroke="#E2E8F0"
                  strokeWidth="1"
                />
                <text
                  x={chart.padL - 8}
                  y={tick.y + 3.5}
                  textAnchor="end"
                  fill="#0D9488"
                  fontSize="10"
                  className="font-mono tabular-nums"
                >
                  {formatAxisTick(tick.val)}
                </text>
                <text
                  x={chart.w - chart.padR + 8}
                  y={chart.rightTicks[idx].y + 3.5}
                  textAnchor="start"
                  fill="#2563EB"
                  fontSize="10"
                  className="font-mono tabular-nums"
                >
                  {formatAxisTick(chart.rightTicks[idx].val)}
                </text>
              </g>
            ))}

            {/* Left & Right Vertical Axis Spines */}
            <line
              x1={chart.padL}
              y1={chart.padT}
              x2={chart.padL}
              y2={chart.h - chart.padB}
              stroke="#0D9488"
              strokeOpacity="0.4"
              strokeWidth="1.2"
            />
            <line
              x1={chart.w - chart.padR}
              y1={chart.padT}
              x2={chart.w - chart.padR}
              y2={chart.h - chart.padB}
              stroke="#2563EB"
              strokeOpacity="0.4"
              strokeWidth="1.2"
            />

            {/* Group A Curve (Left Axis - Teal Solid) */}
            <path d={chart.pathA} fill="none" stroke="#0D9488" strokeWidth="2.3" />

            {/* Group B Curve (Right Axis - Royal Blue Dashed-Solid) */}
            <path
              d={chart.pathB}
              fill="none"
              stroke="#2563EB"
              strokeWidth="2.2"
              strokeDasharray="6 3"
            />

            {/* Interactive Hover Crosshair */}
            {chart.coords.map((c, idx) => (
              <g key={`dual-h-${c.i}`}>
                <rect
                  x={c.x - 3}
                  y={chart.padT}
                  width={6}
                  height={chart.plotH}
                  fill="transparent"
                  onMouseEnter={() => setHoverIdx(idx)}
                />
                {hoverIdx === idx && (
                  <>
                    <line
                      x1={c.x}
                      y1={chart.padT}
                      x2={c.x}
                      y2={chart.h - chart.padB}
                      stroke="#94A3B8"
                      strokeWidth="1"
                    />
                    <circle
                      cx={c.x}
                      cy={c.yA}
                      r="4.2"
                      fill="#0D9488"
                      stroke="#FFFFFF"
                      strokeWidth="1.8"
                    />
                    <circle
                      cx={c.x}
                      cy={c.yB}
                      r="4.2"
                      fill="#2563EB"
                      stroke="#FFFFFF"
                      strokeWidth="1.8"
                    />
                  </>
                )}
              </g>
            ))}
          </svg>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
            <span>{formatTimeShort(comparison.points[0].timestamp)}</span>
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5 text-teal-700 font-medium">
                <span className="inline-block w-3.5 h-0.5 bg-teal-600" />
                方案 A（左坐标轴）
              </span>
              <span className="inline-flex items-center gap-1.5 text-blue-700 font-medium">
                <span className="inline-block w-3.5 h-0.5 border-t-2 border-dashed border-blue-600" />
                方案 B（右坐标轴）
              </span>
              <span>
                B 领先时长 {comparison.outperformSharePct.toFixed(1)}% (
                {comparison.hoursBOutperformsA}/{comparison.points.length}h)
              </span>
            </div>
            <span>{formatTimeShort(comparison.points[comparison.points.length - 1].timestamp)}</span>
          </div>
        </>
      )}

      {/* Side-by-Side KPI Comparison Table */}
      <div className="pt-3 border-t border-slate-200 overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs min-w-[540px]">
          <thead>
            <tr className="border-b border-slate-200 text-[11px] text-slate-500">
              <th className="py-2 pr-3 font-medium">回测核心指标</th>
              <th className="py-2 px-3 text-right font-medium text-teal-700">方案 A (左轴)</th>
              <th className="py-2 px-3 text-right font-medium text-blue-700">方案 B (右轴)</th>
              <th className="py-2 pl-3 text-right font-medium">差异 (B − A)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-700">折算年化 (APY)</td>
              <td className="py-2 px-3 text-right text-slate-900 font-medium">
                {formatSignedPct(kA.annualizedApy, 2)}
              </td>
              <td className="py-2 px-3 text-right text-slate-900 font-medium">
                {formatSignedPct(kB.annualizedApy, 2)}
              </td>
              <td
                className={`py-2 pl-3 text-right font-semibold ${
                  comparison.apyDiff > 0
                    ? 'text-teal-700'
                    : comparison.apyDiff < 0
                      ? 'text-red-600'
                      : 'text-slate-500'
                }`}
              >
                {formatSignedPct(comparison.apyDiff, 2)}
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-700">夏普比率 (Sharpe)</td>
              <td className="py-2 px-3 text-right text-slate-900">{kA.sharpeRatio.toFixed(2)}</td>
              <td className="py-2 px-3 text-right text-slate-900">{kB.sharpeRatio.toFixed(2)}</td>
              <td
                className={`py-2 pl-3 text-right font-semibold ${
                  comparison.sharpeDiff > 0
                    ? 'text-teal-700'
                    : comparison.sharpeDiff < 0
                      ? 'text-red-600'
                      : 'text-slate-500'
                }`}
              >
                {comparison.sharpeDiff >= 0 ? '+' : ''}
                {comparison.sharpeDiff.toFixed(2)}
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-700">最大回撤 (Max DD)</td>
              <td className="py-2 px-3 text-right text-red-600">
                -{kA.maxDrawdownPct.toFixed(2)}%
              </td>
              <td className="py-2 px-3 text-right text-red-600">
                -{kB.maxDrawdownPct.toFixed(2)}%
              </td>
              <td
                className={`py-2 pl-3 text-right font-semibold ${
                  comparison.maxDrawdownDiff < 0
                    ? 'text-teal-700'
                    : comparison.maxDrawdownDiff > 0
                      ? 'text-red-600'
                      : 'text-slate-500'
                }`}
              >
                {comparison.maxDrawdownDiff >= 0 ? '+' : ''}
                {comparison.maxDrawdownDiff.toFixed(2)}%
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-700">期末净值 / 净盈亏</td>
              <td className="py-2 px-3 text-right text-slate-900">
                {formatUsd(kA.finalEquityUsd)}
              </td>
              <td className="py-2 px-3 text-right text-slate-900">
                {formatUsd(kB.finalEquityUsd)}
              </td>
              <td
                className={`py-2 pl-3 text-right font-semibold ${
                  comparison.finalDiffUsd > 0
                    ? 'text-teal-700'
                    : comparison.finalDiffUsd < 0
                      ? 'text-red-600'
                      : 'text-slate-500'
                }`}
              >
                {comparison.finalDiffUsd >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(comparison.finalDiffUsd))}
              </td>
            </tr>
            <tr>
              <td className="py-2 pr-3 font-sans text-slate-700">累计滑点与深度冲击损耗</td>
              <td className="py-2 px-3 text-right text-slate-700">
                -{formatUsd(kA.totalSlippageUsd)}
              </td>
              <td className="py-2 px-3 text-right text-slate-700">
                -{formatUsd(kB.totalSlippageUsd)}
              </td>
              <td
                className={`py-2 pl-3 text-right font-semibold ${
                  comparison.slippageDiffUsd < 0
                    ? 'text-teal-700'
                    : comparison.slippageDiffUsd > 0
                      ? 'text-red-600'
                      : 'text-slate-500'
                }`}
              >
                {comparison.slippageDiffUsd >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(comparison.slippageDiffUsd))}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
