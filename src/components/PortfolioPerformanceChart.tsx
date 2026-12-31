import { useMemo } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type {
  AccountPortfolioScope,
  AccountPortfolioTimeframe,
  CumulativeRealizedPoint,
  PortfolioPeriodSummary,
} from '../quant/accountHistory';
import {
  buildPortfolioChartSeries,
  formatCompactUsdAxis,
  type LiveAccountSnapshotPoint,
  type PortfolioChartDatum,
  type PortfolioChartMode,
} from '../quant/portfolioChartData';
import { formatUsd } from './format';

interface PortfolioPerformanceChartProps {
  mode: PortfolioChartMode;
  onChangeMode: (mode: PortfolioChartMode) => void;
  scope: AccountPortfolioScope;
  onChangeScope: (scope: AccountPortfolioScope) => void;
  timeframe: AccountPortfolioTimeframe;
  onChangeTimeframe: (timeframe: AccountPortfolioTimeframe) => void;
  period: PortfolioPeriodSummary | null;
  realizedCurve: CumulativeRealizedPoint[];
  totalFillsCount: number;
  fundingEventsCount: number;
  liveSnapshot?: LiveAccountSnapshotPoint | null;
}

const CHART_MODES: Array<{ key: PortfolioChartMode; label: string }> = [
  { key: 'combined', label: '净值 + 盈亏 (双轴)' },
  { key: 'equity', label: '账户净值 ($)' },
  { key: 'pnl', label: '周期盈亏 (PnL)' },
  { key: 'realized', label: '成交+费率累计净利' },
];

const TIMEFRAME_OPTIONS: Array<{ key: AccountPortfolioTimeframe; label: string }> = [
  { key: 'day', label: '24H' },
  { key: 'week', label: '7D' },
  { key: 'month', label: '30D' },
  { key: 'allTime', label: '全部' },
];

function formatSignedUsd(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${formatUsd(Math.abs(value), decimals)}`;
}

interface CustomTooltipProps {
  active?: boolean;
  payload?: Array<{ payload?: PortfolioChartDatum }>;
  mode: PortfolioChartMode;
}

function PortfolioTooltipContent({ active, payload, mode }: CustomTooltipProps) {
  if (!active || !payload || payload.length === 0) return null;
  const datum = payload[0]?.payload;
  if (!datum) return null;

  return (
    <div className="bg-white/95 border border-slate-200 rounded-lg shadow-md px-3 py-2 text-xs space-y-1">
      <div className="font-mono tabular-nums text-[11px] text-slate-500">
        {datum.fullTimeLabel}
      </div>
      {datum.netValueUsd !== null && mode !== 'realized' && (
        <div className="flex items-center justify-between gap-4 font-mono tabular-nums">
          <span className="inline-flex items-center gap-1.5 text-slate-600 font-sans">
            <span className="w-2 h-2 rounded-full bg-slate-900 inline-block" />
            账户净值 (Net Value)
          </span>
          <span className="font-semibold text-slate-900">
            {formatUsd(datum.netValueUsd, 2)}
          </span>
        </div>
      )}
      {datum.pnlUsd !== null && (
        <div className="flex items-center justify-between gap-4 font-mono tabular-nums">
          <span className="inline-flex items-center gap-1.5 text-slate-600 font-sans">
            <span
              className={`w-2 h-2 rounded-full inline-block ${
                datum.pnlUsd >= 0 ? 'bg-teal-600' : 'bg-red-600'
              }`}
            />
            {mode === 'realized' ? '累计净利' : '周期盈亏 (PnL)'}
          </span>
          <span
            className={`font-semibold ${
              datum.pnlUsd > 0
                ? 'text-teal-700'
                : datum.pnlUsd < 0
                  ? 'text-red-700'
                  : 'text-slate-700'
            }`}
          >
            {formatSignedUsd(datum.pnlUsd, 4)}
          </span>
        </div>
      )}
      {mode === 'realized' && datum.eventLabel && (
        <div className="pt-1 mt-1 border-t border-slate-100 space-y-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
          <div className="font-sans text-slate-700">{datum.eventLabel}</div>
          <div>
            平仓 {formatSignedUsd(datum.cumTradePnlUsd ?? 0, 2)} · 费率{' '}
            {formatSignedUsd(datum.cumFundingUsd ?? 0, 2)} · 费用 -
            {formatUsd(datum.cumFeesUsd ?? 0, 2)}
          </div>
        </div>
      )}
    </div>
  );
}

export function PortfolioPerformanceChart({
  mode,
  onChangeMode,
  scope,
  onChangeScope,
  timeframe,
  onChangeTimeframe,
  period,
  realizedCurve,
  totalFillsCount,
  fundingEventsCount,
  liveSnapshot = null,
}: PortfolioPerformanceChartProps) {
  const series = useMemo(
    () =>
      buildPortfolioChartSeries({
        mode,
        period,
        realizedCurve,
        liveSnapshot: scope === 'total' && timeframe === 'day' ? liveSnapshot : null,
      }),
    [mode, period, realizedCurve, liveSnapshot, scope, timeframe],
  );

  const pnlStroke = series.isLatestPnlNegative ? '#DC2626' : '#0D9488';
  const equitySingleStroke = series.isNetValueDown ? '#DC2626' : '#0D9488';
  const equityCombinedStroke = '#0F172A';

  return (
    <div
      data-testid="portfolio-performance-chart"
      className="space-y-3"
    >
      {/* Title + Controls Row */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <h3 className="text-sm font-semibold text-slate-900">
            Portfolio Performance
          </h3>
          <div
            role="tablist"
            aria-label="Portfolio Performance 曲线模式切换"
            className="inline-flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-lg"
          >
            {CHART_MODES.map((m) => (
              <button
                key={m.key}
                type="button"
                role="tab"
                aria-selected={mode === m.key}
                data-testid={`chart-mode-${m.key}`}
                onClick={() => onChangeMode(m.key)}
                className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  mode === m.key
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {/* Scope + Timeframe Controls */}
        {mode !== 'realized' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
              <button
                type="button"
                data-testid="scope-total-btn"
                onClick={() => onChangeScope('total')}
                className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  scope === 'total'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                总账户
              </button>
              <button
                type="button"
                data-testid="scope-perp-btn"
                onClick={() => onChangeScope('perp')}
                className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  scope === 'perp'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                纯永续
              </button>
            </div>

            <div className="inline-flex items-center gap-1 bg-slate-100 p-1 rounded-lg">
              {TIMEFRAME_OPTIONS.map((tf) => (
                <button
                  key={tf.key}
                  type="button"
                  data-testid={`timeframe-${tf.key}-btn`}
                  onClick={() => onChangeTimeframe(tf.key)}
                  className={`px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    timeframe === tf.key
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tf.label}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Inline Legend & Description Strip */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {(mode === 'combined' || mode === 'equity') && (
            <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
              <span
                className="w-3 h-0.5 inline-block rounded-full"
                style={{
                  backgroundColor:
                    mode === 'combined' ? equityCombinedStroke : equitySingleStroke,
                }}
              />
              <span>净值 Net Value (左轴 $)</span>
            </span>
          )}
          {(mode === 'combined' || mode === 'pnl' || mode === 'realized') && (
            <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
              <span
                className="w-3 h-0.5 inline-block rounded-full"
                style={{ backgroundColor: pnlStroke }}
              />
              <span>
                {mode === 'realized'
                  ? `累计已实现净利 (${totalFillsCount} 成交 + ${fundingEventsCount} 费率)`
                  : mode === 'combined'
                    ? '盈亏 Profit/Loss (右轴 $)'
                    : '周期盈亏 Profit/Loss ($)'}
              </span>
            </span>
          )}
        </div>
        <span className="font-mono tabular-nums text-slate-400">
          {series.data.length} 个账户快照采样点
        </span>
      </div>

      {/* Recharts LineChart Surface */}
      {series.data.length >= 2 ? (
        <div
          data-testid="account-trend-chart"
          className="w-full h-[272px] min-w-0"
          role="img"
          aria-label="Portfolio Performance 账户净值与盈亏趋势折线图"
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart
              data={series.data}
              margin={{
                top: 10,
                right: mode === 'combined' ? 12 : 16,
                left: 6,
                bottom: 4,
              }}
            >
              <CartesianGrid
                stroke="#E2E8F0"
                strokeDasharray="3 3"
                vertical={false}
              />

              <XAxis
                dataKey="timeLabel"
                tick={{
                  fill: '#64748B',
                  fontSize: 11,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
                axisLine={{ stroke: '#E2E8F0' }}
                tickLine={false}
                minTickGap={36}
              />

              {(mode === 'combined' || mode === 'equity') && (
                <YAxis
                  yAxisId="equity"
                  orientation="left"
                  width={68}
                  domain={series.netValueDomain}
                  tickFormatter={(v: number) =>
                    formatCompactUsdAxis(v, {
                      signed: false,
                      domainSpan: series.netValueSpan,
                    })
                  }
                  tick={{
                    fill: '#475569',
                    fontSize: 11,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  }}
                  axisLine={false}
                  tickLine={false}
                />
              )}

              {(mode === 'combined' || mode === 'pnl' || mode === 'realized') && (
                <YAxis
                  yAxisId="pnl"
                  orientation={mode === 'combined' ? 'right' : 'left'}
                  width={68}
                  domain={series.pnlDomain}
                  tickFormatter={(v: number) =>
                    formatCompactUsdAxis(v, {
                      signed: true,
                      domainSpan: series.pnlSpan,
                    })
                  }
                  tick={{
                    fill: pnlStroke,
                    fontSize: 11,
                    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  }}
                  axisLine={false}
                  tickLine={false}
                />
              )}

              <Tooltip
                content={<PortfolioTooltipContent mode={mode} />}
                cursor={{
                  stroke: '#94A3B8',
                  strokeWidth: 1,
                  strokeDasharray: '3 3',
                }}
              />

              {(mode === 'combined' || mode === 'pnl' || mode === 'realized') &&
                series.hasZeroCrossPnl && (
                  <ReferenceLine
                    yAxisId="pnl"
                    y={0}
                    stroke="#94A3B8"
                    strokeDasharray="4 3"
                    strokeWidth={1}
                  />
                )}

              {(mode === 'combined' || mode === 'equity') && (
                <Line
                  yAxisId="equity"
                  type="monotone"
                  dataKey="netValueUsd"
                  name="Net Value"
                  stroke={
                    mode === 'combined' ? equityCombinedStroke : equitySingleStroke
                  }
                  strokeWidth={2}
                  dot={false}
                  activeDot={{
                    r: 4,
                    fill:
                      mode === 'combined'
                        ? equityCombinedStroke
                        : equitySingleStroke,
                    stroke: '#FFFFFF',
                    strokeWidth: 2,
                  }}
                  isAnimationActive={false}
                />
              )}

              {(mode === 'combined' || mode === 'pnl' || mode === 'realized') && (
                <Line
                  yAxisId="pnl"
                  type="monotone"
                  dataKey="pnlUsd"
                  name={mode === 'realized' ? 'Realized Net Profit' : 'Profit / Loss'}
                  stroke={pnlStroke}
                  strokeWidth={2}
                  strokeDasharray={mode === 'combined' ? '5 3' : undefined}
                  dot={false}
                  activeDot={{
                    r: 4,
                    fill: pnlStroke,
                    stroke: '#FFFFFF',
                    strokeWidth: 2,
                  }}
                  isAnimationActive={false}
                />
              )}
            </LineChart>
          </ResponsiveContainer>
        </div>
      ) : (
        <div
          data-testid="account-trend-empty"
          className="py-10 text-center text-xs text-slate-500 bg-slate-50/70 rounded-lg border border-dashed border-slate-200"
        >
          该维度暂无足够的链上账户快照采样点（需至少 2 个采样点以绘制 Portfolio Performance 曲线）。
        </div>
      )}
    </div>
  );
}
