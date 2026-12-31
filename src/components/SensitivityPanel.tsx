import { useEffect, useMemo, useState } from 'react';
import { SlidersHorizontal, Sparkles } from 'lucide-react';
import {
  applySensitivityParamValue,
  getSensitivityParamOptions,
  resolveDefaultSensitivityParam,
  runSensitivityAnalysis,
  type SensitivityParamKey,
} from '../quant/sensitivity';
import type { BacktestParams, HourlyCandle, HourlyFundingPoint } from '../quant/types';
import { formatSignedPct, formatUsd } from './format';

function windowDaysLabel(candles: HourlyCandle[]): string {
  if (candles.length < 2) return '区间';
  const days = Math.round((candles[candles.length - 1].timestamp - candles[0].timestamp) / 86_400_000);
  return `${Math.max(1, days)}D`;
}

interface SensitivityPanelProps {
  params: BacktestParams;
  candles: HourlyCandle[];
  fundingHistory: HourlyFundingPoint[];
  onApplyParams: (next: BacktestParams) => void;
}

export function SensitivityPanel({
  params,
  candles,
  fundingHistory,
  onApplyParams,
}: SensitivityPanelProps) {
  const paramOptions = useMemo(
    () => getSensitivityParamOptions(params.strategy),
    [params.strategy],
  );

  const [selectedKey, setSelectedKey] = useState<SensitivityParamKey>(() =>
    resolveDefaultSensitivityParam(params),
  );
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  // Auto-switch parameter when strategy or execution model changes if current key is no longer applicable
  useEffect(() => {
    if (!paramOptions.some((opt) => opt.key === selectedKey)) {
      setSelectedKey(paramOptions[0].key);
      setHoverIdx(null);
    }
  }, [paramOptions, selectedKey]);

  const analysis = useMemo(() => {
    const activeKey = paramOptions.some((opt) => opt.key === selectedKey)
      ? selectedKey
      : paramOptions[0].key;
    return runSensitivityAnalysis(params, activeKey, candles, fundingHistory);
  }, [params, paramOptions, selectedKey, candles, fundingHistory]);

  const chart = useMemo(() => {
    const pts = analysis.points;
    const w = 760;
    const h = 210;
    const padLeft = 44;
    const padRight = 18;
    const padTop = 20;
    const padBottom = 28;

    const sharpes = pts.map((p) => p.sharpeRatio);
    const rawMin = Math.min(0, ...sharpes);
    const rawMax = Math.max(0.5, ...sharpes);
    const padding = Math.max(0.4, (rawMax - rawMin) * 0.14);
    const minY = rawMin - padding * 0.4;
    const maxY = rawMax + padding;
    const spanY = Math.max(maxY - minY, 0.5);

    const coords = pts.map((pt, i) => {
      const x =
        pts.length === 1
          ? (padLeft + w - padRight) / 2
          : padLeft + (i / (pts.length - 1)) * (w - padLeft - padRight);
      const y = padTop + (1 - (pt.sharpeRatio - minY) / spanY) * (h - padTop - padBottom);
      return { x, y, pt, idx: i };
    });

    const linePath = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(' ');
    const zeroY = padTop + (1 - (0 - minY) / spanY) * (h - padTop - padBottom);

    // Optimal band highlight around peak Sharpe (>= 85% of peak Sharpe and viable)
    let bandStartIdx = -1;
    let bandEndIdx = -1;
    if (analysis.bestPoint.sharpeRatio > 0 && analysis.bestPoint.viabilityStatus === 'viable') {
      const bestIdx = pts.indexOf(analysis.bestPoint);
      const threshold = analysis.bestPoint.sharpeRatio * 0.85;
      bandStartIdx = bestIdx;
      bandEndIdx = bestIdx;
      while (
        bandStartIdx > 0 &&
        pts[bandStartIdx - 1].sharpeRatio >= threshold &&
        pts[bandStartIdx - 1].viabilityStatus === 'viable'
      ) {
        bandStartIdx -= 1;
      }
      while (
        bandEndIdx < pts.length - 1 &&
        pts[bandEndIdx + 1].sharpeRatio >= threshold &&
        pts[bandEndIdx + 1].viabilityStatus === 'viable'
      ) {
        bandEndIdx += 1;
      }
    }

    const bandRect =
      bandStartIdx >= 0 && bandEndIdx >= bandStartIdx
        ? {
            x: Math.max(padLeft, coords[bandStartIdx].x - 14),
            width: Math.max(28, coords[bandEndIdx].x - coords[bandStartIdx].x + 28),
          }
        : null;

    return { w, h, padLeft, padRight, padTop, padBottom, minY, maxY, zeroY, coords, linePath, bandRect };
  }, [analysis]);

  const currentIdx = Math.max(
    0,
    analysis.points.findIndex((p) => p.isCurrent),
  );
  const inspected =
    hoverIdx !== null && chart.coords[hoverIdx]
      ? chart.coords[hoverIdx].pt
      : chart.coords[currentIdx]?.pt ?? analysis.bestPoint;

  const isAlreadyAtBest = Math.abs(analysis.currentValue - analysis.bestPoint.value) < 1e-6;

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-teal-600 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900">
              参数灵敏度分析与夏普比率优化曲线
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            扫描 {analysis.points.length} 组参数，识别最优夏普区间并标出扣费亏损区
          </p>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 shrink-0">
          <label htmlFor="sensitivity-param-select" className="text-xs font-medium text-slate-600 whitespace-nowrap">
            扫描参数
          </label>
          <select
            id="sensitivity-param-select"
            value={analysis.spec.key}
            onChange={(e) => {
              setSelectedKey(e.target.value as SensitivityParamKey);
              setHoverIdx(null);
            }}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-medium focus:outline-none focus:border-teal-600"
          >
            {paramOptions.map((opt) => (
              <option key={opt.key} value={opt.key}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            type="button"
            disabled={isAlreadyAtBest || analysis.bestPoint.viabilityStatus !== 'viable'}
            onClick={() =>
              onApplyParams(applySensitivityParamValue(params, analysis.spec.key, analysis.bestPoint.value))
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-teal-600 hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-500 rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>应用最优值 ({analysis.bestPoint.valueLabel})</span>
          </button>
        </div>
      </div>

      {/* Inspected Point Readout & Legend */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-slate-700">
          <span className="font-semibold text-slate-900">
            {analysis.spec.shortLabel} = {inspected.valueLabel}
            {inspected.isCurrent ? ' (当前)' : ''}
          </span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span className={inspected.sharpeRatio > 0 ? 'text-teal-700 font-semibold' : 'text-red-600 font-semibold'}>
            夏普 {inspected.sharpeRatio.toFixed(2)}
          </span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span>{windowDaysLabel(candles)} 净收益 {formatSignedPct(inspected.netReturnPct, 2)}</span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span className="text-slate-500">
            总摩擦 {inspected.frictionUsd <= 0 ? `+${formatUsd(Math.abs(inspected.frictionUsd))}` : `-${formatUsd(inspected.frictionUsd)}`}
          </span>
          <span aria-hidden="true" className="text-slate-300">
            ·
          </span>
          <span
            className={
              inspected.viabilityStatus === 'viable'
                ? 'text-teal-700 font-medium'
                : inspected.viabilityStatus === 'eliminated_by_friction'
                  ? 'text-red-600 font-medium'
                  : 'text-amber-700 font-medium'
            }
          >
            {inspected.viabilityStatus === 'viable'
              ? '通过扣费检验'
              : inspected.viabilityStatus === 'eliminated_by_friction'
                ? '理论盈利→扣费剔除'
                : '原始信号亏损'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-teal-600 inline-block" />
            盈利保留
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-red-600 inline-block" />
            扣费后剔除
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full border-2 border-amber-500 bg-white inline-block" />
            当前参数
          </span>
        </div>
      </div>

      {/* SVG Sharpe Ratio Curve */}
      <div className="pt-1">
        <svg
          viewBox={`0 0 ${chart.w} ${chart.h}`}
          className="w-full h-52 overflow-visible"
          role="img"
          aria-label={`${analysis.spec.shortLabel}对夏普比率灵敏度曲线`}
          onMouseLeave={() => setHoverIdx(null)}
        >
          {/* Optimal band shading */}
          {chart.bandRect && (
            <rect
              x={chart.bandRect.x}
              y={chart.padTop}
              width={chart.bandRect.width}
              height={chart.h - chart.padTop - chart.padBottom}
              fill="#0D9488"
              fillOpacity="0.08"
              rx="4"
            />
          )}

          {/* Y axis labels */}
          <text x={chart.padLeft - 8} y={chart.padTop + 4} textAnchor="end" className="fill-slate-400 text-[10px] font-mono">
            {chart.maxY.toFixed(1)}
          </text>
          {Math.abs(chart.zeroY - (chart.h - chart.padBottom)) > 14 && (
            <text
              x={chart.padLeft - 8}
              y={chart.h - chart.padBottom}
              textAnchor="end"
              className="fill-slate-400 text-[10px] font-mono"
            >
              {chart.minY.toFixed(1)}
            </text>
          )}

          {/* Zero Sharpe Reference Line */}
          {chart.zeroY >= chart.padTop && chart.zeroY <= chart.h - chart.padBottom && (
            <>
              <line
                x1={chart.padLeft}
                y1={chart.zeroY}
                x2={chart.w - chart.padRight}
                y2={chart.zeroY}
                stroke="#94A3B8"
                strokeDasharray="4 4"
                strokeWidth="1"
              />
              <text
                x={chart.padLeft - 8}
                y={chart.zeroY + 3}
                textAnchor="end"
                className="fill-slate-600 text-[10px] font-mono font-medium"
              >
                0.0
              </text>
            </>
          )}

          {/* Main Sharpe Curve */}
          <path d={chart.linePath} fill="none" stroke="#0D9488" strokeWidth="2.2" />

          {/* Swept Parameter Points */}
          {chart.coords.map((c) => {
            const isHovered = hoverIdx === c.idx;
            const isBest = Math.abs(c.pt.value - analysis.bestPoint.value) < 1e-6;
            const fill =
              c.pt.viabilityStatus === 'viable'
                ? '#0D9488'
                : c.pt.viabilityStatus === 'eliminated_by_friction'
                  ? '#DC2626'
                  : '#D97706';

            return (
              <g key={c.pt.value}>
                {/* Hover crosshair */}
                {isHovered && (
                  <line
                    x1={c.x}
                    y1={chart.padTop}
                    x2={c.x}
                    y2={chart.h - chart.padBottom}
                    stroke="#CBD5E1"
                    strokeWidth="1"
                  />
                )}

                {/* Current setting amber outer ring */}
                {c.pt.isCurrent && (
                  <circle cx={c.x} cy={c.y} r="7.5" fill="none" stroke="#F59E0B" strokeWidth="2" />
                )}

                {/* Peak Sharpe halo */}
                {isBest && c.pt.viabilityStatus === 'viable' && (
                  <circle cx={c.x} cy={c.y} r="9" fill="none" stroke="#0D9488" strokeOpacity="0.35" strokeWidth="2" />
                )}

                <circle
                  cx={c.x}
                  cy={c.y}
                  r={isHovered ? 5.5 : 4}
                  fill={fill}
                  stroke="#FFFFFF"
                  strokeWidth="1.5"
                />

                {/* X-axis tick label */}
                <text
                  x={c.x}
                  y={chart.h - 6}
                  textAnchor="middle"
                  className={`text-[10px] font-mono ${
                    c.pt.isCurrent ? 'fill-slate-900 font-semibold' : 'fill-slate-400'
                  }`}
                >
                  {c.pt.valueLabel}
                </text>

                {/* Invisible generous hit area for hover & click-to-apply */}
                <circle
                  cx={c.x}
                  cy={c.y}
                  r="14"
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setHoverIdx(c.idx)}
                  onClick={() =>
                    onApplyParams(applySensitivityParamValue(params, analysis.spec.key, c.pt.value))
                  }
                />
              </g>
            );
          })}
        </svg>

        {/* Accessible Clickable Parameter Point Buttons */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-slate-500 mr-1">点击切换测试值:</span>
          {analysis.points.map((pt, idx) => (
            <button
              key={pt.value}
              type="button"
              onMouseEnter={() => setHoverIdx(idx)}
              onMouseLeave={() => setHoverIdx(null)}
              onClick={() =>
                onApplyParams(applySensitivityParamValue(params, analysis.spec.key, pt.value))
              }
              className={`px-2 py-1 text-[11px] font-mono tabular-nums rounded border transition-colors cursor-pointer ${
                pt.isCurrent
                  ? pt.viabilityStatus === 'viable'
                    ? 'border-teal-600 bg-teal-50 text-teal-800 font-semibold'
                    : 'border-amber-500 bg-amber-50 text-amber-900 font-semibold'
                  : pt.viabilityStatus === 'eliminated_by_friction'
                    ? 'border-red-200 bg-red-50/60 text-red-700 hover:bg-red-100/70'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {pt.valueLabel}
            </button>
          ))}
        </div>
      </div>

      {/* 3-Column Sensitivity Summary */}
      <div className="pt-4 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
        <div>
          <span className="text-slate-500">峰值夏普与最优参数</span>
          <div className="mt-0.5 font-mono tabular-nums font-semibold text-slate-900">
            {analysis.bestPoint.sharpeRatio.toFixed(2)} @ {analysis.bestPoint.valueLabel}
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
            折算 APY {formatSignedPct(analysis.bestPoint.annualizedApy, 2)} · 回撤 -{analysis.bestPoint.maxDrawdownPct.toFixed(2)}%
          </div>
        </div>

        <div>
          <span className="text-slate-500">建议优化参数区间</span>
          <div className="mt-0.5 font-mono tabular-nums font-semibold text-teal-700">
            {analysis.optimalRangeLabel ?? '无正夏普安全区间'}
          </div>
          <div className="text-[11px] text-slate-500">
            {analysis.optimalRangeLabel
              ? '维持峰值夏普 ≥85% 的连续盈利区间'
              : '当前撮合摩擦过高，建议换用低换手策略'}
          </div>
        </div>

        <div>
          <span className="text-slate-500">扣费后存活率检验</span>
          <div className="mt-0.5 font-mono tabular-nums font-semibold text-slate-900">
            {analysis.viableCount} / {analysis.points.length} 组通过检验
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
            {analysis.eliminatedByFrictionCount > 0
              ? `${analysis.eliminatedByFrictionCount} 组因真实滑点与手续费被剔除`
              : '未出现理论盈利却扣费倒挂的参数点'}
          </div>
        </div>
      </div>
    </section>
  );
}
