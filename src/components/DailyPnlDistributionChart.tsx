import { useMemo, useState } from 'react';
import { BarChart3 } from 'lucide-react';
import {
  analyzeDailyPnlDistribution,
  type DailyDistributionBin,
  type DailySampleMode,
} from '../quant/dailyPnlDistribution';
import type { BacktestPoint } from '../quant/types';
import { formatSignedPct, formatUsd } from './format';

interface DailyPnlDistributionChartProps {
  coin: string;
  points: BacktestPoint[];
  initialCapitalUsd: number;
}

export function DailyPnlDistributionChart({
  coin,
  points,
  initialCapitalUsd,
}: DailyPnlDistributionChartProps) {
  const [sampleMode, setSampleMode] = useState<DailySampleMode>('rolling_24h');
  const [hoverBinId, setHoverBinId] = useState<string | null>(null);

  const analysis = useMemo(
    () => analyzeDailyPnlDistribution(points, initialCapitalUsd, sampleMode),
    [points, initialCapitalUsd, sampleMode],
  );

  const svgLayout = useMemo(() => {
    if (analysis.bins.length === 0) return null;

    const w = 720;
    const h = 216;
    const padLeft = 44;
    const padRight = 16;
    const padTop = 24;
    const padBottom = 34;
    const plotW = w - padLeft - padRight;
    const plotH = h - padTop - padBottom;

    const domainMin = analysis.bins[0].minPct;
    const domainMax = analysis.bins[analysis.bins.length - 1].maxPct;
    const domainSpan = Math.max(0.05, domainMax - domainMin);

    const maxEmpirical = Math.max(...analysis.bins.map((b) => b.empiricalPct), 0);
    const maxNormal = Math.max(
      ...analysis.bins.map((b) => b.normalExpectedPct),
      ...analysis.normalCurvePoints.map((p) => p.expectedPct),
      0,
    );
    const yMax = Math.max(12, Math.ceil(Math.max(maxEmpirical, maxNormal) * 1.18));

    const toX = (pct: number) =>
      padLeft + ((pct - domainMin) / domainSpan) * plotW;
    const toY = (densityPct: number) =>
      padTop + (1 - densityPct / yMax) * plotH;

    const baseY = padTop + plotH;

    const bars = analysis.bins.map((bin) => {
      const x1 = toX(bin.minPct);
      const x2 = toX(bin.maxPct);
      const gap = Math.min(5, Math.max(2, (x2 - x1) * 0.14));
      const x = x1 + gap / 2;
      const barW = Math.max(6, x2 - x1 - gap);
      const y = toY(bin.empiricalPct);
      const barH = Math.max(bin.count > 0 ? 3 : 0, baseY - y);
      const normalY = toY(bin.normalExpectedPct);
      return {
        bin,
        cx: (x1 + x2) / 2,
        x,
        barW,
        y,
        barH,
        normalY,
      };
    });

    const normalPath = analysis.normalCurvePoints
      .map(
        (pt, idx) =>
          `${idx === 0 ? 'M' : 'L'} ${toX(pt.xPct).toFixed(1)} ${toY(pt.expectedPct).toFixed(1)}`,
      )
      .join(' ');

    const zeroX = domainMin <= 0 && domainMax >= 0 ? toX(0) : null;
    const minus2SigmaPct = analysis.meanPct - 2 * analysis.stdDevPct;
    const plus2SigmaPct = analysis.meanPct + 2 * analysis.stdDevPct;
    const minus2SigmaX =
      analysis.stdDevPct > 1e-6 && minus2SigmaPct >= domainMin && minus2SigmaPct <= domainMax
        ? toX(minus2SigmaPct)
        : null;
    const plus2SigmaX =
      analysis.stdDevPct > 1e-6 && plus2SigmaPct >= domainMin && plus2SigmaPct <= domainMax
        ? toX(plus2SigmaPct)
        : null;

    const yTicks = [0, Math.round(yMax / 2), yMax].map((v) => ({
      value: v,
      y: toY(v),
      label: `${v}%`,
    }));

    return {
      w,
      h,
      padLeft,
      padRight,
      padTop,
      padBottom,
      plotW,
      plotH,
      baseY,
      bars,
      normalPath,
      zeroX,
      minus2SigmaX,
      plus2SigmaX,
      yTicks,
    };
  }, [analysis]);

  const hoveredBin: DailyDistributionBin | null =
    hoverBinId !== null
      ? analysis.bins.find((b) => b.id === hoverBinId) ?? null
      : null;

  const riskToneClass =
    analysis.fatTailLevel === 'elevated'
      ? 'text-red-600'
      : analysis.fatTailLevel === 'moderate'
        ? 'text-amber-700'
        : 'text-teal-700';

  return (
    <section
      aria-label="每日盈亏收益分布直方图"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
    >
      {/* Header & Sample Granularity Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-teal-600 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900">
              每日盈亏收益分布直方图与正态偏差诊断
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
            {coin}-USD · {analysis.sampleCount}{' '}
            {analysis.mode === 'rolling_24h' ? '个滚动 24h 窗口' : '组日收益样本'} ·{' '}
            <span className={`font-semibold ${riskToneClass}`}>{analysis.fatTailLabel}</span>
          </p>
        </div>

        <div
          role="group"
          aria-label="日收益样本切分方式"
          className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg shrink-0"
        >
          <button
            type="button"
            aria-pressed={sampleMode === 'rolling_24h'}
            onClick={() => {
              setSampleMode('rolling_24h');
              setHoverBinId(null);
            }}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              sampleMode === 'rolling_24h'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            滚动 24h 窗口
          </button>
          <button
            type="button"
            aria-pressed={sampleMode === 'calendar_day'}
            onClick={() => {
              setSampleMode('calendar_day');
              setHoverBinId(null);
            }}
            className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
              sampleMode === 'calendar_day'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            自然日切分
          </button>
        </div>
      </div>

      {/* Hover Inspection / Fat-Tail Summary Line */}
      <div className="min-h-[20px] flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        {hoveredBin ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums">
            <span className="font-semibold text-slate-900">
              区间 {formatSignedPct(hoveredBin.minPct, 2)} ~ {formatSignedPct(hoveredBin.maxPct, 2)}
            </span>
            <span>样本 {hoveredBin.count} 笔</span>
            <span className="text-teal-700 font-medium">
              实际 {hoveredBin.empiricalPct.toFixed(1)}%
            </span>
            <span className="text-amber-700">
              正态预期 {hoveredBin.normalExpectedPct.toFixed(1)}%
            </span>
            <span
              className={`font-semibold ${
                hoveredBin.hasFatTailExcess
                  ? 'text-red-600'
                  : hoveredBin.deviationPct >= 0
                    ? 'text-slate-800'
                    : 'text-slate-500'
              }`}
            >
              偏差 {hoveredBin.deviationPct >= 0 ? '+' : ''}
              {hoveredBin.deviationPct.toFixed(1)}%
            </span>
            {hoveredBin.count > 0 && (
              <span className="text-slate-500">
                均盈亏 {hoveredBin.avgPnlUsd >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(hoveredBin.avgPnlUsd))}
              </span>
            )}
          </div>
        ) : (
          <p className="text-xs text-slate-600">{analysis.fatTailSummary}</p>
        )}
      </div>

      {/* Histogram + Gaussian Bell Curve SVG */}
      {svgLayout ? (
        <div>
          <svg
            viewBox={`0 0 ${svgLayout.w} ${svgLayout.h}`}
            className="w-full h-auto max-h-56 overflow-visible"
            role="img"
            aria-label={`${coin} 每日盈亏收益分布直方图与正态分布曲线`}
            onMouseLeave={() => setHoverBinId(null)}
          >
            {/* Top-right legend (strictly above plot area) */}
            <g>
              <rect x={svgLayout.w - 306} y={4} width={9} height={9} rx={2} fill="#0D9488" fillOpacity={0.82} />
              <text x={svgLayout.w - 293} y={12} className="fill-slate-500 text-[10px] font-mono">
                正收益
              </text>
              <rect x={svgLayout.w - 246} y={4} width={9} height={9} rx={2} fill="#DC2626" fillOpacity={0.85} />
              <text x={svgLayout.w - 233} y={12} className="fill-slate-500 text-[10px] font-mono">
                负收益 / 左尾超额
              </text>
              <line
                x1={svgLayout.w - 122}
                y1={8.5}
                x2={svgLayout.w - 104}
                y2={8.5}
                stroke="#D97706"
                strokeWidth={2}
                strokeDasharray="4 2"
              />
              <text x={svgLayout.w - 100} y={12} className="fill-amber-700 text-[10px] font-mono font-medium">
                正态分布理论曲线
              </text>
            </g>

            {/* Horizontal Y-axis grid */}
            {svgLayout.yTicks.map((t) => (
              <g key={`pnl-ytick-${t.value}`}>
                <line
                  x1={svgLayout.padLeft}
                  y1={t.y}
                  x2={svgLayout.w - svgLayout.padRight}
                  y2={t.y}
                  stroke={t.value === 0 ? '#CBD5E1' : '#F1F5F9'}
                  strokeWidth={1}
                />
                <text
                  x={svgLayout.padLeft - 6}
                  y={t.y + 3.5}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {t.label}
                </text>
              </g>
            ))}

            {/* -2σ and +2σ vertical tail markers */}
            {svgLayout.minus2SigmaX !== null && (
              <g>
                <line
                  x1={svgLayout.minus2SigmaX}
                  y1={svgLayout.padTop}
                  x2={svgLayout.minus2SigmaX}
                  y2={svgLayout.baseY}
                  stroke="#DC2626"
                  strokeOpacity={0.45}
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <text
                  x={svgLayout.minus2SigmaX + 3}
                  y={svgLayout.padTop + 10}
                  className="fill-red-600 text-[9px] font-mono"
                >
                  -2σ
                </text>
              </g>
            )}
            {svgLayout.plus2SigmaX !== null && (
              <g>
                <line
                  x1={svgLayout.plus2SigmaX}
                  y1={svgLayout.padTop}
                  x2={svgLayout.plus2SigmaX}
                  y2={svgLayout.baseY}
                  stroke="#0F766E"
                  strokeOpacity={0.35}
                  strokeDasharray="3 3"
                  strokeWidth={1}
                />
                <text
                  x={svgLayout.plus2SigmaX - 3}
                  y={svgLayout.padTop + 10}
                  textAnchor="end"
                  className="fill-teal-700 text-[9px] font-mono"
                >
                  +2σ
                </text>
              </g>
            )}

            {/* Zero return vertical reference */}
            {svgLayout.zeroX !== null && (
              <line
                x1={svgLayout.zeroX}
                y1={svgLayout.padTop}
                x2={svgLayout.zeroX}
                y2={svgLayout.baseY}
                stroke="#64748B"
                strokeOpacity={0.5}
                strokeWidth={1}
              />
            )}

            {/* Empirical histogram bars */}
            {svgLayout.bars.map(({ bin, cx, x, barW, y, barH, normalY }, idx) => {
              const isHovered = hoverBinId === bin.id;
              const isNegative = bin.midPct < 0;
              const fill = bin.hasFatTailExcess
                ? '#B91C1C'
                : isNegative
                  ? '#EF4444'
                  : '#0D9488';

              const showXLabel =
                analysis.bins.length <= 7 ||
                idx === 0 ||
                idx === analysis.bins.length - 1 ||
                idx % 2 === 0;

              return (
                <g
                  key={bin.id}
                  onMouseEnter={() => setHoverBinId(bin.id)}
                  className="cursor-pointer"
                >
                  {/* Full-column hover hit zone */}
                  <rect
                    x={x - 1}
                    y={svgLayout.padTop}
                    width={barW + 2}
                    height={svgLayout.plotH}
                    fill={isHovered ? '#F8FAFC' : 'transparent'}
                  />

                  {/* Actual histogram bar */}
                  {bin.count > 0 && (
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={barH}
                      rx={3}
                      fill={fill}
                      fillOpacity={isHovered ? 0.96 : bin.hasFatTailExcess ? 0.9 : 0.78}
                    />
                  )}

                  {/* Fat-tail excess highlight cap above normal curve */}
                  {bin.hasFatTailExcess && y < normalY && (
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={Math.max(3, normalY - y)}
                      rx={2}
                      fill="#991B1B"
                      fillOpacity={0.35}
                      stroke="#991B1B"
                      strokeWidth={1}
                    />
                  )}

                  {/* Bin empirical count above active/non-zero bars */}
                  {bin.count > 0 && (
                    <text
                      x={cx}
                      y={Math.max(svgLayout.padTop + 9, y - 5)}
                      textAnchor="middle"
                      stroke="#FFFFFF"
                      strokeWidth={2.5}
                      paintOrder="stroke"
                      className={`text-[9px] font-mono ${
                        isHovered ? 'fill-slate-900 font-semibold' : 'fill-slate-600'
                      }`}
                    >
                      {bin.empiricalPct.toFixed(0)}%
                    </text>
                  )}

                  {/* X-axis tick label */}
                  {showXLabel && (
                    <text
                      x={cx}
                      y={svgLayout.baseY + 16}
                      textAnchor="middle"
                      className="fill-slate-500 text-[9px] font-mono"
                    >
                      {bin.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Gaussian Normal Distribution Curve Overlay */}
            <path
              d={svgLayout.normalPath}
              fill="none"
              stroke="#D97706"
              strokeWidth={2.2}
              strokeDasharray="5 3"
              pointerEvents="none"
            />
          </svg>
        </div>
      ) : (
        <div className="py-6 text-center text-xs text-slate-500">
          回测样本不足，无法生成每日盈亏分布直方图。
        </div>
      )}

      {/* 4-Column Fat-Tail & Normality Deviation Metrics */}
      <div className="pt-4 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
        <div>
          <span className="text-slate-500">收益偏度 (Skewness)</span>
          <div
            className={`mt-0.5 font-mono tabular-nums font-semibold ${
              analysis.skewness <= -0.5 ? 'text-red-600' : 'text-slate-900'
            }`}
          >
            {analysis.skewness >= 0 ? '+' : ''}
            {analysis.skewness.toFixed(2)}
          </div>
          <div className="text-[11px] text-slate-500">
            {analysis.skewness <= -0.4
              ? '左偏（负收益尾部更长）'
              : analysis.skewness >= 0.4
                ? '右偏（正收益弹性更强）'
                : '近似对称分布'}
          </div>
        </div>

        <div>
          <span className="text-slate-500">超额峰度 (Kurtosis)</span>
          <div
            className={`mt-0.5 font-mono tabular-nums font-semibold ${
              analysis.excessKurtosis >= 1.5
                ? 'text-red-600'
                : analysis.excessKurtosis >= 0.5
                  ? 'text-amber-700'
                  : 'text-teal-700'
            }`}
          >
            {analysis.excessKurtosis >= 0 ? '+' : ''}
            {analysis.excessKurtosis.toFixed(2)}
          </div>
          <div className="text-[11px] text-slate-500">
            {analysis.excessKurtosis >= 1.5
              ? '尖峰厚尾 (肥尾显著)'
              : analysis.excessKurtosis >= 0.5
                ? '轻度厚尾 (高于正态 0)'
                : '接近高斯峰度 (0)'}
          </div>
        </div>

        <div>
          <span className="text-slate-500">实际 vs 正态 95% 日 VaR</span>
          <div className="mt-0.5 font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
            <span
              className={
                analysis.empiricalVar95Pct < analysis.normalVar95Pct - 0.02
                  ? 'text-red-600'
                  : 'text-slate-900'
              }
            >
              {formatSignedPct(analysis.empiricalVar95Pct, 2)}
            </span>
            <span className="mx-1 text-slate-300">/</span>
            <span className="text-amber-700">{formatSignedPct(analysis.normalVar95Pct, 2)}</span>
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
            日均 {formatSignedPct(analysis.meanPct, 2)} · σ {analysis.stdDevPct.toFixed(2)}%
          </div>
        </div>

        <div>
          <span className="text-slate-500">±2σ 尾部异常样本</span>
          <div
            className={`mt-0.5 font-mono tabular-nums font-semibold ${
              analysis.leftTailOutliers > analysis.expectedTwoSigmaOutliers
                ? 'text-red-600'
                : 'text-slate-900'
            }`}
          >
            {analysis.totalTailOutliers} 组 (左尾 {analysis.leftTailOutliers})
          </div>
          <div className="text-[11px] text-slate-500 font-mono tabular-nums">
            正态理论预期约 {analysis.expectedTwoSigmaOutliers.toFixed(1)} 组
          </div>
        </div>
      </div>
    </section>
  );
}
