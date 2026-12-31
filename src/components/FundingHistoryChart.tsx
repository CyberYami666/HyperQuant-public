import { useMemo, useState } from 'react';
import { Activity } from 'lucide-react';
import {
  analyzeFundingHistory,
  type FundingDistributionBin,
  type FundingSeriesItem,
} from '../quant/fundingDistribution';
import type { BacktestPoint } from '../quant/types';
import { formatSignedPct, formatTimeShort } from './format';

type FundingChartView = 'trend' | 'distribution';

interface FundingHistoryChartProps {
  coin: string;
  points: BacktestPoint[];
  entryThresholdApr: number;
  exitThresholdApr: number;
}

const REGIME_LABELS: Record<FundingSeriesItem['regime'], string> = {
  capture: '可捕获机会',
  positive_low: '温和正费率',
  negative: '负费率区间',
};

const REGIME_TEXT_CLASS: Record<FundingSeriesItem['regime'], string> = {
  capture: 'text-teal-700',
  positive_low: 'text-slate-600',
  negative: 'text-red-600',
};

export function FundingHistoryChart({
  coin,
  points,
  entryThresholdApr,
  exitThresholdApr,
}: FundingHistoryChartProps) {
  const [viewMode, setViewMode] = useState<FundingChartView>('trend');
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [hoverBinId, setHoverBinId] = useState<string | null>(null);

  const analysis = useMemo(
    () => analyzeFundingHistory(points, entryThresholdApr, exitThresholdApr),
    [points, entryThresholdApr, exitThresholdApr],
  );

  const trendLayout = useMemo(() => {
    const w = 680;
    const h = 158;
    const padLeft = 48;
    const padRight = 12;
    const padTop = 22;
    const padBottom = 14;
    const plotW = w - padLeft - padRight;
    const plotH = h - padTop - padBottom;

    if (analysis.series.length === 0) return null;

    const rawMin = Math.min(0, analysis.minApr);
    const rawMax = Math.max(entryThresholdApr * 1.15, analysis.maxApr, 10);
    const span = Math.max(5, rawMax - rawMin);
    const yMin = rawMin - span * 0.08;
    const yMax = rawMax + span * 0.1;
    const ySpan = yMax - yMin;

    const toY = (val: number) => padTop + (1 - (val - yMin) / ySpan) * plotH;
    const zeroY = toY(0);
    const thresholdY = toY(entryThresholdApr);

    const n = analysis.series.length;
    const slotW = plotW / Math.max(n, 1);
    const barW = Math.max(1.8, Math.min(8, slotW * 0.72));

    const bars = analysis.series.map((item, i) => {
      const cx = padLeft + (i + 0.5) * slotW;
      const valY = toY(item.fundingApr);
      const y = Math.min(valY, zeroY);
      const barH = Math.max(1.5, Math.abs(valY - zeroY));
      return {
        item,
        cx,
        x: cx - barW / 2,
        y,
        valY,
        barH,
      };
    });

    const linePath = bars
      .map((b, idx) => `${idx === 0 ? 'M' : 'L'} ${b.cx.toFixed(1)} ${b.valY.toFixed(1)}`)
      .join(' ');

    const bestBand = analysis.bestWindow
      ? {
          x: padLeft + analysis.bestWindow.startIndex * slotW,
          width: Math.max(slotW, analysis.bestWindow.hours * slotW),
        }
      : null;

    const yTicks = [
      { value: rawMax, y: toY(rawMax), label: `${rawMax >= 0 ? '+' : ''}${rawMax.toFixed(0)}%` },
      { value: 0, y: zeroY, label: '0%' },
    ];
    if (rawMin < -1) {
      yTicks.push({
        value: rawMin,
        y: toY(rawMin),
        label: `${rawMin.toFixed(0)}%`,
      });
    }

    return {
      w,
      h,
      padLeft,
      padRight,
      padTop,
      padBottom,
      plotW,
      plotH,
      zeroY,
      thresholdY,
      slotW,
      barW,
      bars,
      linePath,
      bestBand,
      yTicks,
    };
  }, [analysis, entryThresholdApr]);

  const hoveredPoint =
    hoverIndex !== null && analysis.series[hoverIndex]
      ? analysis.series[hoverIndex]
      : null;

  const hoveredBin: FundingDistributionBin | null =
    hoverBinId !== null
      ? analysis.distributionBins.find((b) => b.id === hoverBinId) ?? null
      : null;

  const maxBinShare = useMemo(
    () => Math.max(10, ...analysis.distributionBins.map((b) => b.sharePct)),
    [analysis.distributionBins],
  );

  if (analysis.totalHours === 0) {
    return (
      <div
        aria-label="资金费率历史走势"
        className="mt-5 pt-5 border-t border-slate-200 text-xs text-slate-500"
      >
        暂无当前回测周期的资金费率历史数据。
      </div>
    );
  }

  return (
    <div
      aria-label="资金费率历史走势"
      className="mt-5 pt-5 border-t border-slate-200 space-y-3"
    >
      {/* Header & View Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5">
            <Activity className="w-4 h-4 text-teal-600 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900">
              资金费率历史走势
            </h3>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
            {coin}-USD · {analysis.totalHours}h 回测周期 · 捕获阈值 ≥ {analysis.entryThresholdApr}% 年化
          </p>
        </div>

        <div
          role="group"
          aria-label="资金费率图表视图"
          className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg shrink-0"
        >
          <button
            type="button"
            aria-pressed={viewMode === 'trend'}
            onClick={() => {
              setViewMode('trend');
              setHoverBinId(null);
            }}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              viewMode === 'trend'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            历史走势
          </button>
          <button
            type="button"
            aria-pressed={viewMode === 'distribution'}
            onClick={() => {
              setViewMode('distribution');
              setHoverIndex(null);
            }}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              viewMode === 'distribution'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            波动分布
          </button>
        </div>
      </div>

      {/* Interactive Readout / Capture Opportunity Highlight Line */}
      <div className="min-h-[20px] flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
        {viewMode === 'trend' && hoveredPoint ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <span className="text-slate-500">{formatTimeShort(hoveredPoint.timestamp)}</span>
            <span className="font-semibold text-slate-900">
              年化 {formatSignedPct(hoveredPoint.fundingApr, 2)}
            </span>
            <span className="text-slate-500">
              1h {hoveredPoint.fundingBps1h >= 0 ? '+' : ''}
              {hoveredPoint.fundingBps1h.toFixed(2)} bps
            </span>
            <span className={`font-medium ${REGIME_TEXT_CLASS[hoveredPoint.regime]}`}>
              {REGIME_LABELS[hoveredPoint.regime]}
            </span>
          </div>
        ) : viewMode === 'distribution' && hoveredBin ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
            <span className="font-semibold text-slate-900">年化区间 {hoveredBin.label}</span>
            <span>{hoveredBin.count} 小时</span>
            <span>占比 {hoveredBin.sharePct.toFixed(1)}%</span>
            <span className={`font-medium ${REGIME_TEXT_CLASS[hoveredBin.tone]}`}>
              {REGIME_LABELS[hoveredBin.tone]}
            </span>
          </div>
        ) : analysis.bestWindow ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-slate-500">最强捕获窗口:</span>
            <span className="font-semibold text-teal-700">
              {formatTimeShort(analysis.bestWindow.startTimestamp)} –{' '}
              {formatTimeShort(analysis.bestWindow.endTimestamp)}
            </span>
            <span className="text-slate-500">
              ({analysis.bestWindow.hours}h · 均 {formatSignedPct(analysis.bestWindow.avgApr, 1)} · 峰值{' '}
              {formatSignedPct(analysis.bestWindow.peakApr, 1)})
            </span>
          </div>
        ) : (
          <span className="text-amber-700">
            回测期内暂无 ≥ {analysis.entryThresholdApr}% 的连续费率捕获窗口（可适当下调开仓费率阈值）
          </span>
        )}
      </div>

      {/* Main Chart Viewport */}
      {viewMode === 'trend' && trendLayout ? (
        <div>
          <svg
            viewBox={`0 0 ${trendLayout.w} ${trendLayout.h}`}
            className="w-full h-auto max-h-40 overflow-visible"
            role="img"
            aria-label={`${coin} 回测周期资金费率历史走势图`}
            onMouseLeave={() => setHoverIndex(null)}
          >
            {/* Top-right clean legend for threshold dashed line & capture band (outside bar area) */}
            <g>
              <line
                x1={trendLayout.w - 196}
                y1={8}
                x2={trendLayout.w - 180}
                y2={8}
                stroke="#0F766E"
                strokeDasharray="3 2"
                strokeWidth={1.3}
              />
              <text
                x={trendLayout.w - 176}
                y={11}
                className="fill-teal-700 text-[10px] font-mono font-medium"
              >
                捕获线 {entryThresholdApr}%
              </text>
              <rect
                x={trendLayout.w - 94}
                y={3}
                width={10}
                height={10}
                rx={2}
                fill="#0D9488"
                fillOpacity={0.18}
              />
              <text
                x={trendLayout.w - 80}
                y={11}
                className="fill-slate-500 text-[10px] font-mono"
              >
                最强捕获窗口
              </text>
            </g>

            {/* Best capture window background shading */}
            {trendLayout.bestBand && (
              <rect
                x={trendLayout.bestBand.x}
                y={trendLayout.padTop}
                width={trendLayout.bestBand.width}
                height={trendLayout.plotH}
                fill="#0D9488"
                fillOpacity={0.09}
                rx={3}
              />
            )}

            {/* Y-axis grid & tick labels */}
            {trendLayout.yTicks.map((tick) => (
              <g key={`ytick-${tick.label}`}>
                <line
                  x1={trendLayout.padLeft}
                  y1={tick.y}
                  x2={trendLayout.w - trendLayout.padRight}
                  y2={tick.y}
                  stroke={tick.value === 0 ? '#94A3B8' : '#E2E8F0'}
                  strokeDasharray={tick.value === 0 ? undefined : '3 3'}
                  strokeWidth={1}
                />
                <text
                  x={trendLayout.padLeft - 6}
                  y={tick.y + 3.5}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {tick.label}
                </text>
              </g>
            ))}

            {/* Entry capture threshold dashed line */}
            {trendLayout.thresholdY >= trendLayout.padTop &&
              trendLayout.thresholdY <= trendLayout.h - trendLayout.padBottom && (
                <line
                  x1={trendLayout.padLeft}
                  y1={trendLayout.thresholdY}
                  x2={trendLayout.w - trendLayout.padRight}
                  y2={trendLayout.thresholdY}
                  stroke="#0F766E"
                  strokeDasharray="4 3"
                  strokeWidth={1.2}
                />
              )}

            {/* Hourly funding bars */}
            {trendLayout.bars.map((b, idx) => {
              const fill =
                b.item.regime === 'capture'
                  ? '#0D9488'
                  : b.item.regime === 'negative'
                    ? '#DC2626'
                    : '#5EEAD4';
              const isHovered = hoverIndex === idx;
              return (
                <rect
                  key={`fbar-${b.item.timestamp}`}
                  x={b.x}
                  y={b.y}
                  width={trendLayout.barW}
                  height={b.barH}
                  fill={fill}
                  fillOpacity={isHovered ? 1 : b.item.regime === 'positive_low' ? 0.72 : 0.85}
                  rx={1}
                />
              );
            })}

            {/* Subtle trajectory overlay */}
            <path
              d={trendLayout.linePath}
              fill="none"
              stroke="#0F172A"
              strokeOpacity={0.35}
              strokeWidth={1.15}
            />

            {/* Hover crosshair & active point */}
            {hoverIndex !== null && trendLayout.bars[hoverIndex] && (
              <g pointerEvents="none">
                <line
                  x1={trendLayout.bars[hoverIndex].cx}
                  y1={trendLayout.padTop}
                  x2={trendLayout.bars[hoverIndex].cx}
                  y2={trendLayout.h - trendLayout.padBottom}
                  stroke="#0F172A"
                  strokeWidth={1}
                  strokeDasharray="2 2"
                />
                <circle
                  cx={trendLayout.bars[hoverIndex].cx}
                  cy={trendLayout.bars[hoverIndex].valY}
                  r={3.5}
                  fill={
                    trendLayout.bars[hoverIndex].item.regime === 'negative'
                      ? '#DC2626'
                      : '#0F766E'
                  }
                  stroke="#FFFFFF"
                  strokeWidth={1.5}
                />
              </g>
            )}

            {/* Full-height hover hit targets */}
            {trendLayout.bars.map((b, idx) => (
              <rect
                key={`fhit-${b.item.timestamp}`}
                x={b.cx - trendLayout.slotW / 2}
                y={trendLayout.padTop}
                width={Math.max(trendLayout.slotW, 3)}
                height={trendLayout.plotH}
                fill="transparent"
                onMouseEnter={() => setHoverIndex(idx)}
              />
            ))}
          </svg>

          <div className="mt-1 flex items-center justify-between text-[10px] font-mono tabular-nums text-slate-400 pl-[48px] pr-3">
            <span>{formatTimeShort(analysis.series[0].timestamp)}</span>
            <span>
              {formatTimeShort(
                analysis.series[Math.floor(analysis.series.length / 2)].timestamp,
              )}
            </span>
            <span>
              {formatTimeShort(analysis.series[analysis.series.length - 1].timestamp)}
            </span>
          </div>
        </div>
      ) : (
        /* Volatility & APR Distribution Histogram View */
        <div
          className="h-[164px] flex flex-col justify-between pt-2"
          onMouseLeave={() => setHoverBinId(null)}
        >
          <div
            role="img"
            aria-label={`${coin} 回测周期资金费率波动分布直方图`}
            className="grid gap-2 items-end h-[126px]"
            style={{
              gridTemplateColumns: `repeat(${Math.max(analysis.distributionBins.length, 1)}, minmax(0, 1fr))`,
            }}
          >
            {analysis.distributionBins.map((bin) => {
              const barPx =
                bin.count === 0
                  ? 2
                  : Math.max(8, Math.round((bin.sharePct / maxBinShare) * 98));
              const isHovered = hoverBinId === bin.id;
              const barColor =
                bin.count === 0
                  ? 'bg-slate-200'
                  : bin.tone === 'capture'
                    ? 'bg-teal-600'
                    : bin.tone === 'negative'
                      ? 'bg-red-500'
                      : 'bg-teal-300';
              return (
                <button
                  key={bin.id}
                  type="button"
                  onMouseEnter={() => setHoverBinId(bin.id)}
                  onFocus={() => setHoverBinId(bin.id)}
                  aria-label={`费率区间 ${bin.label}: ${bin.count} 小时 (${bin.sharePct.toFixed(1)}%)`}
                  className="h-full flex flex-col items-center justify-end gap-1 group focus:outline-none cursor-pointer"
                >
                  <span
                    className={`text-[10px] font-mono tabular-nums transition-colors ${
                      isHovered
                        ? 'text-slate-900 font-semibold'
                        : bin.count === 0
                          ? 'text-slate-400'
                          : 'text-slate-600'
                    }`}
                  >
                    {bin.sharePct.toFixed(0)}%
                  </span>
                  <div
                    style={{ height: `${barPx}px` }}
                    className={`w-full rounded-t-md transition-opacity ${barColor} ${
                      isHovered ? 'opacity-100 ring-2 ring-slate-900/20' : 'opacity-85'
                    }`}
                  />
                </button>
              );
            })}
          </div>

          <div
            className="grid gap-2 pt-1.5 border-t border-slate-100"
            style={{
              gridTemplateColumns: `repeat(${Math.max(analysis.distributionBins.length, 1)}, minmax(0, 1fr))`,
            }}
          >
            {analysis.distributionBins.map((bin) => (
              <div
                key={`bin-lbl-${bin.id}`}
                className="text-center text-[10px] font-mono tabular-nums text-slate-500 truncate"
                title={`${bin.label} (${bin.count}h)`}
              >
                {bin.label}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Legend & Compact 4-Metric Distribution Summary */}
      <div className="pt-2.5 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
        <div>
          <span className="text-[11px] text-slate-500">均值 / 波动率 (σ)</span>
          <div className="mt-0.5 font-mono tabular-nums font-semibold text-slate-900">
            {formatSignedPct(analysis.meanApr, 1)}
            <span className="ml-1 text-[11px] font-normal text-slate-500">
              ±{analysis.stdDevApr.toFixed(1)}%
            </span>
          </div>
        </div>

        <div>
          <span className="text-[11px] text-slate-500">区间极值 (Min / Max)</span>
          <div className="mt-0.5 font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
            <span className={analysis.minApr < 0 ? 'text-red-600' : 'text-slate-700'}>
              {formatSignedPct(analysis.minApr, 1)}
            </span>
            <span className="mx-1 text-slate-300">/</span>
            <span className="text-teal-700">{formatSignedPct(analysis.maxApr, 1)}</span>
          </div>
        </div>

        <div>
          <span className="text-[11px] text-slate-500">正费率占比</span>
          <div className="mt-0.5 font-mono tabular-nums font-semibold text-slate-900">
            {analysis.positiveSharePct.toFixed(1)}%
            <span className="ml-1 text-[11px] font-normal text-slate-500">
              ({analysis.positiveHours}h)
            </span>
          </div>
        </div>

        <div>
          <span className="text-[11px] text-slate-500">费率捕获窗口占比</span>
          <div className="mt-0.5 font-mono tabular-nums font-semibold text-teal-700">
            {analysis.captureSharePct.toFixed(1)}%
            <span className="ml-1 text-[11px] font-normal text-slate-500">
              ({analysis.captureHours}h)
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
