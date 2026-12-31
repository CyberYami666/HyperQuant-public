import { useMemo, useState } from 'react';
import { ArrowRight, TrendingUp } from 'lucide-react';
import { analyzeFundingPeriodicity } from '../quant/fundingPeriodicity';
import type { AssetHistoryResponse, PerpMarket } from '../quant/types';
import { formatSignedPct, formatTimeShort } from './format';

interface ResearchFundingTrendChartProps {
  selectedCoin: string;
  perpMarkets: PerpMarket[];
  assetHistory: AssetHistoryResponse;
  isLoadingAsset?: boolean;
  onSelectCoin: (coin: string) => void;
  onLaunchBacktest: (coin: string) => void;
}

export function ResearchFundingTrendChart({
  selectedCoin,
  perpMarkets,
  assetHistory,
  isLoadingAsset = false,
  onSelectCoin,
  onLaunchBacktest,
}: ResearchFundingTrendChartProps) {
  const [unitMode, setUnitMode] = useState<'apr' | 'bps'>('apr');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const report = useMemo(
    () => analyzeFundingPeriodicity(assetHistory.fundingHistory),
    [assetHistory.fundingHistory],
  );

  const coinOptions = useMemo(() => {
    const names = perpMarkets.slice(0, 30).map((m) => m.coin);
    if (!names.includes(selectedCoin)) names.unshift(selectedCoin);
    return names;
  }, [perpMarkets, selectedCoin]);

  const chart = useMemo(() => {
    const pts = report.points;
    if (pts.length < 2) return null;

    const w = 780;
    const h = 220;
    const padL = 56;
    const padR = 16;
    const padT = 18;
    const padB = 22;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const getVal = (p: (typeof pts)[number]) => (unitMode === 'apr' ? p.aprPct : p.rateBpsPerHour);
    const getMa = (p: (typeof pts)[number]) =>
      unitMode === 'apr' ? p.ma12AprPct : (p.ma12AprPct / 100 / 8760) * 10_000;

    const rawVals = pts.map(getVal);
    const maVals = pts.map(getMa);
    const minRaw = Math.min(...rawVals, ...maVals, 0);
    const maxRaw = Math.max(...rawVals, ...maVals, 0);
    const spanRaw = Math.max(maxRaw - minRaw, unitMode === 'apr' ? 5 : 0.1);
    const yMin = minRaw - spanRaw * 0.1;
    const yMax = maxRaw + spanRaw * 0.12;
    const span = Math.max(yMax - yMin, 1e-4);

    const toX = (i: number) => padL + (i / (pts.length - 1)) * plotW;
    const toY = (v: number) => padT + (1 - (v - yMin) / span) * plotH;
    const zeroY = toY(0);

    const barWidth = Math.max(2, plotW / pts.length - 1.2);
    const coords = pts.map((p, i) => {
      const val = getVal(p);
      const maVal = getMa(p);
      return {
        i,
        p,
        val,
        maVal,
        x: toX(i),
        y: toY(val),
        maY: toY(maVal),
      };
    });

    const maLinePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.maY.toFixed(1)}`)
      .join(' ');

    const ticks = [0, 0.33, 0.67, 1].map((frac) => {
      const val = yMin + (1 - frac) * span;
      return { val, y: padT + frac * plotH };
    });

    return {
      w,
      h,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      zeroY,
      barWidth,
      coords,
      maLinePath,
      ticks,
    };
  }, [report.points, unitMode]);

  const activeHover =
    hoverIdx !== null && chart
      ? chart.coords[hoverIdx]
      : chart?.coords[chart.coords.length - 1] ?? null;

  const maxBucketAbs = useMemo(() => {
    const absVals = report.buckets.map((b) => Math.abs(b.avgAprPct));
    return Math.max(...absVals, 5);
  }, [report.buckets]);

  return (
    <section
      aria-label="选中币种资金费率趋势与周期规律"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-5"
    >
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4 pb-4 border-b border-slate-200">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <TrendingUp className="w-4 h-4 text-teal-600 shrink-0" />
            <h2 className="text-lg font-semibold text-slate-900">
              {selectedCoin}-USD 资金费率历史趋势与套利周期规律
            </h2>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              近 {report.points.length} 小时 ·{' '}
              {assetHistory.source === 'hyperliquid_mainnet'
                ? 'Mainnet 实时历史'
                : assetHistory.source === 'hyperliquid_testnet'
                  ? 'Testnet 实时历史'
                  : '离线基准样本'}
            </span>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">{report.cycleInsight}</p>
        </div>

        {/* Interactive Controls */}
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="flex items-center gap-1.5">
            <label
              htmlFor="research-funding-coin"
              className="text-xs font-medium text-slate-600 whitespace-nowrap"
            >
              观察币种
            </label>
            <select
              id="research-funding-coin"
              aria-label="选择观察币种"
              value={selectedCoin}
              onChange={(e) => {
                setHoverIdx(null);
                onSelectCoin(e.target.value);
              }}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-medium focus:outline-none focus:border-teal-600 cursor-pointer"
            >
              {coinOptions.map((c) => (
                <option key={c} value={c}>
                  {c}-USD
                </option>
              ))}
            </select>
          </div>

          <div
            role="group"
            aria-label="资金费率显示单位"
            className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg text-[11px]"
          >
            <button
              type="button"
              onClick={() => setUnitMode('apr')}
              aria-pressed={unitMode === 'apr'}
              className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                unitMode === 'apr'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              年化 APR (%)
            </button>
            <button
              type="button"
              onClick={() => setUnitMode('bps')}
              aria-pressed={unitMode === 'bps'}
              className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                unitMode === 'bps'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              小时费率 (bps/h)
            </button>
          </div>

          <button
            type="button"
            onClick={() => onLaunchBacktest(selectedCoin)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>回测 {selectedCoin} 套利</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 4-Column Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 px-4 py-3 bg-slate-50/80 border border-slate-200/80 rounded-lg text-xs">
        <div>
          <div className="text-[11px] text-slate-500">周期均值年化 (7D Avg)</div>
          <div
            className={`mt-0.5 text-sm font-semibold font-mono tabular-nums ${
              report.avgAprPct >= 0 ? 'text-teal-700' : 'text-red-600'
            }`}
          >
            {formatSignedPct(report.avgAprPct, 2)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500">
            最新 {formatSignedPct(report.latestAprPct, 2)}
          </div>
        </div>

        <div>
          <div className="text-[11px] text-slate-500">正费率覆盖与持续性</div>
          <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
            {report.positiveSharePct.toFixed(1)}%
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500">
            最长连续正费率 {report.longestPositiveStreakHours}h
          </div>
        </div>

        <div>
          <div className="text-[11px] text-slate-500">历史极值波幅</div>
          <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
            {formatSignedPct(report.troughAprPct, 1)} ~ {formatSignedPct(report.peakAprPct, 1)}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500">
            日内时段极差 {report.cycleAmplitudeAprPct.toFixed(1)}% APR
          </div>
        </div>

        <div>
          <div className="text-[11px] text-slate-500">最强套利时段 (UTC)</div>
          <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-teal-700">
            {report.peakBucket && report.peakBucket.avgAprPct > 0 ? report.peakBucket.label : '—'}
          </div>
          <div className="text-[11px] font-mono tabular-nums text-slate-500">
            {!report.peakBucket
              ? '暂无样本'
              : report.peakBucket.avgAprPct > 0
                ? `均值 ${formatSignedPct(report.peakBucket.avgAprPct, 1)} · 正率 ${report.peakBucket.positiveSharePct.toFixed(0)}%`
                : '当前窗口所有时段均为负费率，无可收息时段'}
          </div>
        </div>
      </div>

      {/* Main Content Grid: Left 8 cols Time-Series Trend Chart | Right 4 cols 24h Intraday Cycle Profile */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 space-y-2">
          {activeHover && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono tabular-nums text-slate-600">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{formatTimeShort(activeHover.p.timestamp)}</span>
                <span
                  className={`font-semibold ${
                    activeHover.p.aprPct >= 0 ? 'text-teal-700' : 'text-red-600'
                  }`}
                >
                  年化 {formatSignedPct(activeHover.p.aprPct, 2)}
                </span>
                <span className="text-slate-500">
                  小时 {activeHover.p.rateBpsPerHour >= 0 ? '+' : ''}
                  {activeHover.p.rateBpsPerHour.toFixed(3)} bps/h
                </span>
              </div>
              <span className="text-slate-900 font-medium">
                12h 均线 {formatSignedPct(activeHover.p.ma12AprPct, 2)}
              </span>
            </div>
          )}

          {isLoadingAsset && !chart ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-500">
              正在加载 {selectedCoin} 历史资金费率序列...
            </div>
          ) : !chart ? (
            <div className="h-52 flex items-center justify-center text-xs text-slate-500">
              样本不足：{selectedCoin} 当前可用的历史资金费率点少于 2 个，无法绘制趋势。
            </div>
          ) : (
            chart && (
              <>
                <svg
                  viewBox={`0 0 ${chart.w} ${chart.h}`}
                  className="w-full h-auto overflow-visible"
                  role="img"
                  aria-label={`${selectedCoin} 历史资金费率时间趋势与 12 小时移动均线图`}
                  onMouseLeave={() => setHoverIdx(null)}
                >
                  {/* Horizontal Grid & Left Y-Axis */}
                  {chart.ticks.map((tick, idx) => (
                    <g key={`ft-tick-${idx}`}>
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
                        fill="#64748B"
                        fontSize="10"
                        className="font-mono tabular-nums"
                      >
                        {unitMode === 'apr'
                          ? `${tick.val >= 0 ? '+' : ''}${tick.val.toFixed(0)}%`
                          : `${tick.val.toFixed(2)}`}
                      </text>
                    </g>
                  ))}

                  {/* Zero Baseline */}
                  <line
                    x1={chart.padL}
                    y1={chart.zeroY}
                    x2={chart.w - chart.padR}
                    y2={chart.zeroY}
                    stroke="#94A3B8"
                    strokeDasharray="4 4"
                    strokeWidth="1.2"
                  />

                  {/* Hourly Funding Rate Bars (Teal positive / Crimson negative) */}
                  {chart.coords.map((c) => {
                    const barTop = Math.min(c.y, chart.zeroY);
                    const barH = Math.max(1.2, Math.abs(c.y - chart.zeroY));
                    const fill = c.val >= 0 ? '#0D9488' : '#DC2626';
                    return (
                      <rect
                        key={`ft-bar-${c.i}`}
                        x={c.x - chart.barWidth / 2}
                        y={barTop}
                        width={chart.barWidth}
                        height={barH}
                        fill={fill}
                        fillOpacity={hoverIdx === c.i ? 0.95 : 0.42}
                      />
                    );
                  })}

                  {/* 12h Moving Average Trend Line */}
                  <path d={chart.maLinePath} fill="none" stroke="#0F172A" strokeWidth="2" />

                  {/* Hover Crosshair Columns */}
                  {chart.coords.map((c, idx) => (
                    <g key={`ft-hover-${c.i}`}>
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
                            cy={c.maY}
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

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                  <span>{formatTimeShort(report.points[0].timestamp)}</span>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block w-2.5 h-2.5 bg-teal-600/60 rounded-xs" />
                      正费率（做空永续收息）
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block w-2.5 h-2.5 bg-red-600/60 rounded-xs" />
                      负费率（转冷窗口）
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="inline-block w-3 h-0.5 bg-slate-900" />
                      12h 移动趋势线
                    </span>
                  </div>
                  <span>{formatTimeShort(report.points[report.points.length - 1].timestamp)}</span>
                </div>
              </>
            )
          )}
        </div>

        {/* Right 4 cols: 24h Intraday Cyclical Pattern Breakdown */}
        <div className="lg:col-span-4 lg:pl-5 lg:border-l lg:border-slate-200 space-y-3">
          <div>
            <h3 className="text-xs font-semibold text-slate-900">24 小时周期时段分布 (UTC)</h3>
            <p className="mt-0.5 text-[11px] text-slate-500">
              按 4 小时窗口统计历史均值，识别每日费率溢价高峰时段
            </p>
          </div>

          <div className="space-y-2.5">
            {report.buckets.map((bucket) => {
              const widthPct = Math.max(6, (Math.abs(bucket.avgAprPct) / maxBucketAbs) * 100);
              const isPos = bucket.avgAprPct >= 0;
              return (
                <div key={bucket.id} className="space-y-1">
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <span
                      className={`font-mono tabular-nums ${
                        bucket.isPeakWindow
                          ? 'font-semibold text-teal-800'
                          : 'font-medium text-slate-700'
                      }`}
                    >
                      {bucket.label}
                      {bucket.isPeakWindow ? ' · 峰值窗口' : ''}
                    </span>
                    <span
                      className={`font-mono tabular-nums font-semibold ${
                        isPos ? 'text-teal-700' : 'text-red-600'
                      }`}
                    >
                      {formatSignedPct(bucket.avgAprPct, 1)}
                    </span>
                  </div>
                  <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${Math.min(100, widthPct)}%`,
                        backgroundColor: !isPos
                          ? '#DC2626'
                          : bucket.isPeakWindow
                            ? '#0D9488'
                            : '#5EEAD4',
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
