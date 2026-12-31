import { useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Check, ShieldCheck } from 'lucide-react';
import {
  calculateLiquidationProfile,
  type LiquidationMarginMode,
  type LiquidationRiskLevel,
} from '../quant/liquidationPrice';
import {
  evaluateStrategyRobustness,
  type RiskScoreRecommendation,
  type RobustnessTone,
} from '../quant/riskScore';
import type { BacktestKpis, BacktestParams, HourlyCandle } from '../quant/types';
import { formatPrice, formatTimeShort, formatUsd } from './format';

interface StrategyRiskScorePanelProps {
  params: BacktestParams;
  candles: HourlyCandle[];
  kpis: BacktestKpis;
  onApplyParams: (next: BacktestParams) => void;
}

function toneTextClass(tone: RobustnessTone): string {
  switch (tone) {
    case 'excellent':
      return 'text-teal-700';
    case 'good':
      return 'text-emerald-700';
    case 'warning':
      return 'text-amber-700';
    case 'danger':
      return 'text-red-600';
  }
}

function windowDaysLabel(candles: Array<{ timestamp: number }>): string {
  if (candles.length < 2) return '区间';
  const days = Math.round((candles[candles.length - 1].timestamp - candles[0].timestamp) / 86_400_000);
  return `${Math.max(1, days)}D`;
}

function toneBarColor(tone: RobustnessTone): string {
  switch (tone) {    case 'excellent':
      return '#0D9488';
    case 'good':
      return '#059669';
    case 'warning':
      return '#D97706';
    case 'danger':
      return '#DC2626';
  }
}

function liqRiskColor(level: LiquidationRiskLevel): {
  hex: string;
  textClass: string;
} {
  switch (level) {
    case 'danger':
      return { hex: '#DC2626', textClass: 'text-red-600' };
    case 'warning':
      return { hex: '#D97706', textClass: 'text-amber-700' };
    case 'safe':
      return { hex: '#0D9488', textClass: 'text-teal-700' };
  }
}

export function StrategyRiskScorePanel({
  params,
  candles,
  kpis,
  onApplyParams,
}: StrategyRiskScorePanelProps) {
  const report = useMemo(
    () => evaluateStrategyRobustness(params, candles, kpis),
    [params, candles, kpis],
  );
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const [marginMode, setMarginMode] = useState<LiquidationMarginMode>('cross');
  const [liqHoverIdx, setLiqHoverIdx] = useState<number | null>(null);

  const liqProfile = useMemo(
    () => calculateLiquidationProfile(params, candles, { marginMode }),
    [params, candles, marginMode],
  );

  const liqChart = useMemo(() => {
    if (candles.length < 2) return null;
    const w = 780;
    const h = 224;
    const padL = 64;
    const padR = 16;
    const padT = 22;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    let minPx = Math.min(...candles.map((c) => c.low));
    let maxPx = Math.max(...candles.map((c) => c.high));

    // Include liquidation prices in linear scale unless ultra-far (> 2.2x current mark price)
    const shortClamped =
      liqProfile.showShortLine && liqProfile.shortLiquidationPx > liqProfile.currentMarkPx * 2.2;
    if (liqProfile.showShortLine && !shortClamped) {
      maxPx = Math.max(maxPx, liqProfile.shortLiquidationPx);
    }
    if (liqProfile.showLongLine && liqProfile.longLiquidationPx !== null) {
      minPx = Math.min(minPx, liqProfile.longLiquidationPx);
    }

    const rawSpan = Math.max(maxPx - minPx, liqProfile.currentMarkPx * 0.04, 1e-6);
    const yMin = Math.max(0, minPx - rawSpan * 0.1);
    const yMax = maxPx + rawSpan * 0.12;
    const span = Math.max(yMax - yMin, 1e-6);

    const toX = (i: number) => padL + (i / (candles.length - 1)) * plotW;
    const toY = (px: number) => padT + (1 - (px - yMin) / span) * plotH;

    const coords = candles.map((c, i) => ({
      i,
      c,
      x: toX(i),
      closeY: toY(c.close),
      highY: toY(c.high),
      lowY: toY(c.low),
    }));

    const closePath = coords
      .map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.closeY.toFixed(1)}`)
      .join(' ');

    // High-low price band polygon
    const highEdge = coords.map((pt) => `${pt.x.toFixed(1)} ${pt.highY.toFixed(1)}`).join(' L ');
    const lowEdge = [...coords]
      .reverse()
      .map((pt) => `${pt.x.toFixed(1)} ${pt.lowY.toFixed(1)}`)
      .join(' L ');
    const envelopePath = `M ${highEdge} L ${lowEdge} Z`;

    const currentMarkY = toY(liqProfile.currentMarkPx);
    const shortLiqY = liqProfile.showShortLine
      ? shortClamped
        ? padT + 4
        : toY(liqProfile.shortLiquidationPx)
      : null;
    const longLiqY =
      liqProfile.showLongLine && liqProfile.longLiquidationPx !== null
        ? toY(liqProfile.longLiquidationPx)
        : null;

    const ticks = [0, 0.33, 0.67, 1].map((frac) => {
      const val = yMin + (1 - frac) * span;
      return { val, y: padT + frac * plotH };
    });

    const breachDots = liqProfile.breachPoints.map((bp) => ({
      ...bp,
      x: toX(bp.index),
      y: toY(bp.price),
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
      closePath,
      envelopePath,
      currentMarkY,
      shortLiqY,
      shortClamped,
      longLiqY,
      ticks,
      breachDots,
      yMin,
      yMax,
    };
  }, [candles, liqProfile]);

  const activeLiqHover =
    liqHoverIdx !== null && liqChart
      ? liqChart.coords[liqHoverIdx]
      : liqChart?.coords[liqChart.coords.length - 1] ?? null;

  const handleApply = (rec: RiskScoreRecommendation) => {
    onApplyParams({ ...params, ...rec.patch });
    setAppliedId(rec.id);
    window.setTimeout(() => {
      setAppliedId((curr) => (curr === rec.id ? null : curr));
    }, 1500);
  };

  // Radial gauge SVG geometry
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - report.robustnessScore / 100);
  const gaugeColor = toneBarColor(report.gradeTone);
  const liqTheme = liqRiskColor(liqProfile.riskLevel);

  return (
    <section
      aria-label="策略风险综合评分"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 pb-3.5 border-b border-slate-200">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-teal-600 shrink-0" />
            <h3 className="text-sm font-semibold text-slate-900">策略风险综合评分</h3>
            <span className={`text-xs font-semibold ${toneTextClass(report.gradeTone)}`}>
              {report.gradeLabel}
            </span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500">{report.summary}</p>
        </div>

        <div className="text-xs font-mono tabular-nums text-slate-500 whitespace-nowrap">
          杠杆 {params.leverage}x · 库存上限 {params.maxInventoryPct}% · 历史年化波动率{' '}
          {report.volatility.annualizedVolPct.toFixed(1)}%
        </div>
      </div>

      {/* 3-Zone Main Content: Radial Score | 3-Pillar Breakdown | Actionable Score-Lift Suggestions */}
      <div className="grid grid-cols-1 lg:grid-cols-[170px_minmax(0,1fr)_minmax(0,1.1fr)] gap-6 items-center">
        {/* Left: 0-100 Robustness Radial Gauge */}
        <div className="flex flex-row lg:flex-col items-center justify-start lg:justify-center gap-4 lg:gap-2">
          <div className="relative w-28 h-28 shrink-0">
            <svg
              viewBox="0 0 108 108"
              className="w-full h-full -rotate-90"
              role="img"
              aria-label={`策略鲁棒性得分 ${report.robustnessScore} 分（满分 100）`}
            >
              <circle
                cx="54"
                cy="54"
                r={radius}
                fill="none"
                stroke="#E2E8F0"
                strokeWidth="9"
              />
              <circle
                cx="54"
                cy="54"
                r={radius}
                fill="none"
                stroke={gaugeColor}
                strokeWidth="9"
                strokeLinecap="round"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                className="transition-all duration-300"
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-2xl font-bold font-mono tabular-nums text-slate-900 leading-none">
                {report.robustnessScore}
              </span>
              <span className="mt-1 text-[11px] text-slate-500">鲁棒性得分</span>
            </div>
          </div>

          <div className="text-left lg:text-center space-y-0.5 text-[11px] font-mono tabular-nums text-slate-500">
            <div>杠杆缓冲上限 {report.liquidationBufferPct}%</div>
            <div>等效净暴露 {report.effectiveExposurePct}%</div>
          </div>
        </div>

        {/* Middle: 3 Factor Score Bars */}
        <div className="space-y-3.5">
          {report.factors.map((f) => (
            <div key={f.key} className="space-y-1">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="font-medium text-slate-800">{f.label}</span>
                  <span className="text-[11px] text-slate-400 font-mono tabular-nums">
                    ({f.weightPct}%)
                  </span>
                </div>
                <div className="flex items-baseline gap-2 shrink-0 font-mono tabular-nums">
                  <span className="text-[11px] text-slate-500">{f.inputDisplay}</span>
                  <span className={`font-semibold ${toneTextClass(f.tone)}`}>{f.score}</span>
                </div>
              </div>
              <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${Math.max(4, f.score)}%`,
                    backgroundColor: toneBarColor(f.tone),
                  }}
                />
              </div>
              <div className="text-[11px] text-slate-500 font-mono tabular-nums">{f.detail}</div>
            </div>
          ))}
        </div>

        {/* Right: Key Parameter Recommendations to Improve Robustness Score */}
        <div className="space-y-2.5 lg:pl-5 lg:border-l lg:border-slate-200">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-semibold text-slate-900">关键参数提分建议</h4>
            <span className="text-[11px] text-slate-400">按预估提分幅度排序</span>
          </div>

          {report.recommendations.length === 0 ? (
            <div className="p-3.5 bg-slate-50 border border-slate-200/80 rounded-lg text-xs text-slate-600 leading-relaxed">
              当前杠杆 ({params.leverage}x)、库存上限 ({params.maxInventoryPct}%) 与纯挂单配置已接近该波动率下的最高鲁棒性上限，暂无必需降险调整项。
            </div>
          ) : (
            <div className="space-y-2">
              {report.recommendations.map((rec) => {
                const isApplied = appliedId === rec.id;
                return (
                  <div
                    key={rec.id}
                    className="p-3 bg-slate-50/80 border border-slate-200/80 rounded-lg space-y-1.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-slate-900 leading-snug">
                          {rec.title}
                        </div>
                        <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                          {rec.currentDisplay} →{' '}
                          <span className="text-slate-900 font-medium">{rec.suggestedDisplay}</span>
                          {' · '}
                          <span className="text-teal-700 font-semibold">
                            预计 +{rec.scoreGain} 分 ({rec.projectedScore}/100)
                          </span>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleApply(rec)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                          isApplied
                            ? 'bg-teal-600 text-white'
                            : 'bg-slate-900 text-white hover:bg-slate-800'
                        }`}
                      >
                        {isApplied ? (
                          <>
                            <Check className="w-3 h-3" />
                            <span>已应用</span>
                          </>
                        ) : (
                          <>
                            <span>应用提分</span>
                            <ArrowRight className="w-3 h-3" />
                          </>
                        )}
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-600 leading-relaxed">{rec.rationale}</p>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Liquidation Mark Price Visualization on Historical Asset Price Chart */}
      {liqChart && (
        <div
          aria-label="强制平仓点可视化"
          className="pt-5 border-t border-slate-200 space-y-3.5"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <AlertTriangle
                  className="w-4 h-4 shrink-0"
                  style={{ color: liqTheme.hex }}
                />
                <h4 className="text-sm font-semibold text-slate-900">
                  强制平仓点可视化 · {params.coin}-USD 历史标记价格
                </h4>
                <span className={`text-xs font-semibold ${liqTheme.textClass}`}>
                  {liqProfile.riskLabel}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">{liqProfile.riskSummary}</p>
            </div>

            <div
              role="group"
              aria-label="强平保证金模式"
              className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-lg text-[11px] shrink-0"
            >
              <button
                type="button"
                onClick={() => setMarginMode('cross')}
                aria-pressed={marginMode === 'cross'}
                className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  marginMode === 'cross'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                全仓 Cross
              </button>
              <button
                type="button"
                onClick={() => setMarginMode('isolated')}
                aria-pressed={marginMode === 'isolated'}
                className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  marginMode === 'isolated'
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                逐仓 Isolated
              </button>
            </div>
          </div>

          {/* Key Liquidation Metrics Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 px-4 py-3 bg-slate-50/80 border border-slate-200/80 rounded-lg text-xs">
            <div>
              <div className="text-[11px] text-slate-500">当前标记价格 (Mark)</div>
              <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
                ${formatPrice(liqProfile.currentMarkPx)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                {windowDaysLabel(candles)} 区间 ${formatPrice(liqProfile.historicalLowPx)} – ${formatPrice(liqProfile.historicalHighPx)}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500">保证金耗尽强平价 (Mark)</div>
              <div
                className={`mt-0.5 text-sm font-semibold font-mono tabular-nums ${liqTheme.textClass}`}
              >
                空头 ${formatPrice(liqProfile.shortLiquidationPx)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                {liqProfile.showLongLine && liqProfile.longLiquidationPx !== null
                  ? `多头强平 $${formatPrice(liqProfile.longLiquidationPx)}`
                  : params.strategy === 'funding_arb'
                    ? '现货多头无强平 · 仅空头永续受限'
                    : '多头满仓保证金全额覆盖'}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500">距强平缓冲 / 有效杠杆</div>
              <div
                className={`mt-0.5 text-sm font-semibold font-mono tabular-nums ${liqTheme.textClass}`}
              >
                {liqProfile.nearestSide === 'short' ? '+' : '-'}
                {liqProfile.nearestDistancePct.toFixed(1)}%
                {liqProfile.breachPoints.length > 0 && (
                  <span className="ml-1.5 text-[11px] font-medium">
                    (历史触及 {liqProfile.breachPoints.length} 次)
                  </span>
                )}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                有效杠杆 {liqProfile.effectiveLeverage.toFixed(2)}x · MMR{' '}
                {(liqProfile.maintenanceMarginRate * 100).toFixed(1)}%
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500">仓位名义价值 / 保证金余额</div>
              <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
                {formatUsd(liqProfile.positionNotionalUsd)} / {formatUsd(liqProfile.marginBalanceUsd)}
              </div>
              <div className="text-[11px] text-slate-500 leading-snug">
                {liqProfile.positionBasisLabel}
              </div>
            </div>
          </div>

          {/* Interactive Hover Readout */}
          {activeLiqHover && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-600">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{formatTimeShort(activeLiqHover.c.timestamp)}</span>
                <span className="font-semibold text-slate-900">
                  Mark ${formatPrice(activeLiqHover.c.close)}
                </span>
                <span className="text-slate-500">
                  H/L ${formatPrice(activeLiqHover.c.high)} / ${formatPrice(activeLiqHover.c.low)}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className={`font-semibold ${liqTheme.textClass}`}>
                  距空头强平{' '}
                  {(
                    ((liqProfile.shortLiquidationPx - activeLiqHover.c.close) /
                      Math.max(activeLiqHover.c.close, 1e-6)) *
                    100
                  ).toFixed(1)}
                  %
                </span>
                {liqProfile.showLongLine && liqProfile.longLiquidationPx !== null && (
                  <span className={`font-semibold ${liqTheme.textClass}`}>
                    距多头强平{' '}
                    {(
                      ((activeLiqHover.c.close - liqProfile.longLiquidationPx) /
                        Math.max(activeLiqHover.c.close, 1e-6)) *
                      100
                    ).toFixed(1)}
                    %
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Asset Historical Price Chart with Dynamic Warning-Colored Liquidation Boundaries */}
          <svg
            viewBox={`0 0 ${liqChart.w} ${liqChart.h}`}
            className="w-full h-auto overflow-visible"
            role="img"
            aria-label={`${params.coin} 历史价格与强制平仓标记价格点位图`}
            onMouseLeave={() => setLiqHoverIdx(null)}
          >
            {/* Horizontal grid lines + Y-axis labels */}
            {liqChart.ticks.map((tick, idx) => (
              <g key={`liq-tick-${idx}`}>
                <line
                  x1={liqChart.padL}
                  y1={tick.y}
                  x2={liqChart.w - liqChart.padR}
                  y2={tick.y}
                  stroke="#E2E8F0"
                  strokeWidth="1"
                />
                <text
                  x={liqChart.padL - 8}
                  y={tick.y + 3.5}
                  textAnchor="end"
                  fill="#64748B"
                  fontSize="10"
                  className="font-mono tabular-nums"
                >
                  ${formatPrice(tick.val)}
                </text>
              </g>
            ))}

            {/* Shaded Danger Zone above Short Liquidation Mark Price */}
            {liqChart.shortLiqY !== null && !liqChart.shortClamped && (
              <rect
                x={liqChart.padL}
                y={liqChart.padT}
                width={liqChart.plotW}
                height={Math.max(0, liqChart.shortLiqY - liqChart.padT)}
                fill={liqTheme.hex}
                fillOpacity="0.11"
              />
            )}

            {/* Shaded Danger Zone below Long Liquidation Mark Price */}
            {liqChart.longLiqY !== null && (
              <rect
                x={liqChart.padL}
                y={liqChart.longLiqY}
                width={liqChart.plotW}
                height={Math.max(0, liqChart.h - liqChart.padB - liqChart.longLiqY)}
                fill={liqTheme.hex}
                fillOpacity="0.11"
              />
            )}

            {/* 168h Historical High-Low Price Envelope */}
            <path d={liqChart.envelopePath} fill="#94A3B8" fillOpacity="0.18" />

            {/* Current Mark Price reference dashed line */}
            <line
              x1={liqChart.padL}
              y1={liqChart.currentMarkY}
              x2={liqChart.w - liqChart.padR}
              y2={liqChart.currentMarkY}
              stroke="#94A3B8"
              strokeWidth="1"
              strokeDasharray="3 3"
            />

            {/* Historical Close Price Line */}
            <path d={liqChart.closePath} fill="none" stroke="#0F172A" strokeWidth="1.9" />

            {/* Short Liquidation Mark Price Line + Halo Label */}
            {liqChart.shortLiqY !== null && (
              <g>
                <line
                  x1={liqChart.padL}
                  y1={liqChart.shortLiqY}
                  x2={liqChart.w - liqChart.padR}
                  y2={liqChart.shortLiqY}
                  stroke={liqTheme.hex}
                  strokeWidth="2"
                  strokeDasharray="6 3"
                />
                <text
                  x={liqChart.w - liqChart.padR - 4}
                  y={Math.max(liqChart.padT + 11, liqChart.shortLiqY - 5)}
                  textAnchor="end"
                  fill={liqTheme.hex}
                  fontSize="10.5"
                  fontWeight="600"
                  paintOrder="stroke"
                  stroke="#FFFFFF"
                  strokeWidth="3.5"
                  className="font-mono tabular-nums"
                >
                  {liqChart.shortClamped ? '↑ ' : ''}
                  空头强平 Mark ${formatPrice(liqProfile.shortLiquidationPx)} (+
                  {liqProfile.shortDistancePct.toFixed(1)}%)
                </text>
              </g>
            )}

            {/* Long Liquidation Mark Price Line + Halo Label */}
            {liqChart.longLiqY !== null &&
              liqProfile.longLiquidationPx !== null &&
              liqProfile.longDistancePct !== null && (
                <g>
                  <line
                    x1={liqChart.padL}
                    y1={liqChart.longLiqY}
                    x2={liqChart.w - liqChart.padR}
                    y2={liqChart.longLiqY}
                    stroke={liqTheme.hex}
                    strokeWidth="2"
                    strokeDasharray="6 3"
                  />
                  <text
                    x={liqChart.w - liqChart.padR - 4}
                    y={Math.min(liqChart.h - liqChart.padB - 4, liqChart.longLiqY + 13)}
                    textAnchor="end"
                    fill={liqTheme.hex}
                    fontSize="10.5"
                    fontWeight="600"
                    paintOrder="stroke"
                    stroke="#FFFFFF"
                    strokeWidth="3.5"
                    className="font-mono tabular-nums"
                  >
                    多头强平 Mark ${formatPrice(liqProfile.longLiquidationPx)} (-
                    {liqProfile.longDistancePct.toFixed(1)}%)
                  </text>
                </g>
              )}

            {/* Historical Breach Dots (candles that touched/crossed liquidation Mark Price) */}
            {liqChart.breachDots.slice(0, 24).map((bd, idx) => (
              <circle
                key={`breach-${bd.index}-${idx}`}
                cx={bd.x}
                cy={bd.y}
                r="3.5"
                fill="#DC2626"
                stroke="#FFFFFF"
                strokeWidth="1.4"
              />
            ))}

            {/* Latest Current Mark Price dot */}
            {liqChart.coords.length > 0 && (
              <circle
                cx={liqChart.coords[liqChart.coords.length - 1].x}
                cy={liqChart.currentMarkY}
                r="3.8"
                fill="#0F172A"
                stroke="#FFFFFF"
                strokeWidth="1.6"
              />
            )}

            {/* Interactive Hover Overlay */}
            {liqChart.coords.map((pt, idx) => (
              <g key={`liq-hover-${pt.c.timestamp}`}>
                <rect
                  x={pt.x - 3}
                  y={liqChart.padT}
                  width={6}
                  height={liqChart.plotH}
                  fill="transparent"
                  onMouseEnter={() => setLiqHoverIdx(idx)}
                />
                {liqHoverIdx === idx && (
                  <>
                    <line
                      x1={pt.x}
                      y1={liqChart.padT}
                      x2={pt.x}
                      y2={liqChart.h - liqChart.padB}
                      stroke="#94A3B8"
                      strokeWidth="1"
                    />
                    <circle
                      cx={pt.x}
                      cy={pt.closeY}
                      r="4"
                      fill="#0F172A"
                      stroke="#FFFFFF"
                      strokeWidth="1.8"
                    />
                  </>
                )}
              </g>
            ))}
          </svg>

          {/* Compact Bottom Legend */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
            <span>{formatTimeShort(candles[0].timestamp)}</span>
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block w-3 h-0.5 bg-slate-900" />
                历史标记价格
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block w-3 h-0.5 border-t-2 border-dashed"
                  style={{ borderColor: liqTheme.hex }}
                />
                强制平仓点位 ({liqProfile.riskLabel})
              </span>
              {liqProfile.breachPoints.length > 0 && (
                <span className="inline-flex items-center gap-1 text-red-600 font-medium">
                  <span className="inline-block w-2 h-2 rounded-full bg-red-600" />
                  历史穿仓触及点 ({liqProfile.breachPoints.length})
                </span>
              )}
            </div>
            <span>{formatTimeShort(candles[candles.length - 1].timestamp)}</span>
          </div>
        </div>
      )}
    </section>
  );
}
