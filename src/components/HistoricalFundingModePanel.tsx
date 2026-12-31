import { useState } from 'react';
import { Calendar, RefreshCw } from 'lucide-react';
import type { TheoreticalVsHistoricalComparison } from '../quant/historicalFunding';
import type {
  DataSource,
  FundingRateMode,
  HistoricalWindowPreset,
} from '../quant/types';
import { formatSignedPct, formatTimeShort, formatUsd } from './format';

interface HistoricalFundingModePanelProps {
  coin: string;
  fundingRateMode: FundingRateMode;
  onChangeFundingRateMode: (mode: FundingRateMode) => void;
  activeWindowPreset: HistoricalWindowPreset;
  isCustomRangeActive: boolean;
  isLoadingRange: boolean;
  rangeError: string | null;
  dataSource: DataSource;
  windowStartTime: number;
  windowEndTime: number;
  hoursSimulated: number;
  matchedFundingHours: number;
  matchCoveragePct: number;
  positiveSettlements: number;
  negativeSettlements: number;
  comparison: TheoreticalVsHistoricalComparison | null;
  onLoadPresetWindow: (preset: Exclude<HistoricalWindowPreset, 'custom'>) => void;
  onLoadCustomRange: (startMs: number, endMs: number) => void;
}

function toDateInputValue(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function HistoricalFundingModePanel({
  coin,
  fundingRateMode,
  onChangeFundingRateMode,
  activeWindowPreset,
  isCustomRangeActive,
  isLoadingRange,
  rangeError,
  dataSource,
  windowStartTime,
  windowEndTime,
  hoursSimulated,
  matchedFundingHours,
  matchCoveragePct,
  positiveSettlements,
  negativeSettlements,
  comparison,
  onLoadPresetWindow,
  onLoadCustomRange,
}: HistoricalFundingModePanelProps) {
  const [showCustomDates, setShowCustomDates] = useState(false);
  const [startDateStr, setStartDateStr] = useState<string>(() =>
    toDateInputValue(Date.now() - 14 * 86_400_000),
  );
  const [endDateStr, setEndDateStr] = useState<string>(() =>
    toDateInputValue(Date.now()),
  );
  const [dateValidationError, setDateValidationError] = useState<string | null>(
    null,
  );

  const handleApplyCustomDates = () => {
    const startDayMs = Date.parse(`${startDateStr}T00:00:00Z`);
    const endDayMs = Date.parse(`${endDateStr}T00:00:00Z`);
    if (!Number.isFinite(startDayMs) || !Number.isFinite(endDayMs)) {
      setDateValidationError('请输入有效的起止日期。');
      return;
    }
    // Count inclusive calendar days so a full 31-day window is allowed;
    // the old T23:00 hard-code made exactly-31-day ranges fail by one hour.
    const inclusiveDays = Math.round((endDayMs - startDayMs) / 86_400_000) + 1;
    if (inclusiveDays < 2) {
      setDateValidationError('结束日期需至少晚于开始日期 1 天。');
      return;
    }
    if (inclusiveDays > 31) {
      setDateValidationError('单次回测窗口最多支持 31 天逐小时费率。');
      return;
    }
    setDateValidationError(null);
    onLoadCustomRange(startDayMs, Math.min(endDayMs + 23 * 3_600_000, Date.now()));
  };

  return (
    <section
      aria-label="历史资金费率回测模式"
      data-testid="historical-funding-mode-panel"
      className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
    >
      {/* Top Row: Title + Settlement Mode Switch */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>历史资金费率回测引擎</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono tabular-nums text-slate-700">
              {coin}-USD
            </span>
            <span aria-hidden="true">·</span>
            <span>
              {dataSource === 'hyperliquid_mainnet'
                ? 'Hyperliquid Mainnet 真实结算流'
                : dataSource === 'hyperliquid_testnet'
                  ? 'Hyperliquid Testnet 真实结算流'
                  : '离线历史基准快照'}
            </span>
          </div>
          <h3 className="text-sm font-semibold text-slate-900">
            历史资金费率回测模式（逐小时精准匹配结算）
          </h3>
        </div>

        {/* Mode Segmented Toggle */}
        <div
          role="group"
          aria-label="资金费率计算模式"
          className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start shrink-0"
        >
          <button
            type="button"
            data-testid="funding-mode-historical"
            aria-pressed={fundingRateMode === 'historical_hourly'}
            onClick={() => onChangeFundingRateMode('historical_hourly')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              fundingRateMode === 'historical_hourly'
                ? 'bg-white text-teal-800 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            历史逐小时结算
          </button>
          <button
            type="button"
            data-testid="funding-mode-theoretical"
            aria-pressed={fundingRateMode === 'theoretical_estimate'}
            onClick={() => onChangeFundingRateMode('theoretical_estimate')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              fundingRateMode === 'theoretical_estimate'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            理论常量预估
          </button>
        </div>
      </div>

      {/* Time Window Loader Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-3 border-t border-slate-100">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-slate-500 mr-1">历史费率区间：</span>
          {(
            [
              { id: '3d', label: '近 3 天 (72h)' },
              { id: '7d', label: '近 7 天 (168h)' },
              { id: '14d', label: '近 14 天 (336h)' },
              { id: '30d', label: '近 30 天 (720h)' },
            ] as Array<{ id: Exclude<HistoricalWindowPreset, 'custom'>; label: string }>
          ).map((w) => {
            const active = activeWindowPreset === w.id && !showCustomDates;
            return (
              <button
                key={w.id}
                type="button"
                data-testid={`funding-window-${w.id}`}
                disabled={isLoadingRange}
                onClick={() => {
                  setShowCustomDates(false);
                  onLoadPresetWindow(w.id);
                }}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50 ${
                  active
                    ? 'border-teal-600 bg-teal-50 text-teal-800'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
              >
                {w.label}
              </button>
            );
          })}
          <button
            type="button"
            data-testid="funding-window-custom-toggle"
            onClick={() => setShowCustomDates((v) => !v)}
            className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              showCustomDates || activeWindowPreset === 'custom'
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            <Calendar className="w-3 h-3" />
            <span>自定义时段</span>
          </button>
        </div>

        <div className="text-[11px] font-mono tabular-nums text-slate-500 flex items-center gap-2 shrink-0">
          {isLoadingRange && (
            <RefreshCw className="w-3.5 h-3.5 text-teal-600 animate-spin" />
          )}
          <span>
            {windowStartTime > 0 && windowEndTime > 0
              ? `${formatTimeShort(windowStartTime)} ~ ${formatTimeShort(windowEndTime)}`
              : '等待区间同步'}
          </span>
          {isCustomRangeActive && (
            <span className="text-teal-700 font-medium">· 已加载专属历史时段</span>
          )}
        </div>
      </div>

      {/* Custom Date Range Picker (collapsible) */}
      {showCustomDates && (
        <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-end gap-3">
          <div>
            <label
              htmlFor="hist-funding-start"
              className="block text-[11px] font-medium text-slate-600 mb-1"
            >
              开始日期 (UTC)
            </label>
            <input
              id="hist-funding-start"
              type="date"
              value={startDateStr}
              onChange={(e) => setStartDateStr(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </div>
          <div>
            <label
              htmlFor="hist-funding-end"
              className="block text-[11px] font-medium text-slate-600 mb-1"
            >
              结束日期 (UTC)
            </label>
            <input
              id="hist-funding-end"
              type="date"
              value={endDateStr}
              onChange={(e) => setEndDateStr(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
            />
          </div>
          <button
            type="button"
            data-testid="load-custom-funding-btn"
            disabled={isLoadingRange}
            onClick={handleApplyCustomDates}
            className="px-3.5 py-1.5 text-xs font-medium text-white bg-teal-600 hover:bg-teal-700 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isLoadingRange ? '正在拉取历史费率...' : '加载该时段历史费率'}
          </button>
          {(dateValidationError || rangeError) && (
            <p role="alert" className="w-full text-xs text-red-600">
              {dateValidationError || rangeError}
            </p>
          )}
        </div>
      )}

      {/* Settlement Audit & Historical vs Theoretical Accuracy Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-3 border-t border-slate-100 text-xs">
        <div>
          <p className="text-[11px] text-slate-500">逐小时费率匹配度</p>
          <p
            data-testid="funding-match-coverage"
            className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-900"
          >
            {fundingRateMode === 'historical_hourly'
              ? `${matchedFundingHours} / ${hoursSimulated}h (${matchCoveragePct.toFixed(0)}%)`
              : `静态常量 (${hoursSimulated}h)`}
          </p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
            正收息 {positiveSettlements}h · 负支出 {negativeSettlements}h
          </p>
        </div>

        {comparison && (
          <>
            <div>
              <p className="text-[11px] text-slate-500">历史实测净盈亏</p>
              <p
                className={`mt-0.5 text-sm font-semibold font-mono tabular-nums ${
                  comparison.historicalNetPnlUsd >= 0
                    ? 'text-teal-700'
                    : 'text-red-600'
                }`}
              >
                {comparison.historicalNetPnlUsd >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(comparison.historicalNetPnlUsd))}
              </p>
              <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                费率毛收 {comparison.historicalFundingUsd >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(comparison.historicalFundingUsd))} · 均值{' '}
                {formatSignedPct(comparison.realizedMeanApr, 1)}
              </p>
            </div>

            <div>
              <p className="text-[11px] text-slate-500">静态理论净盈亏</p>
              <p className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-800">
                {comparison.theoreticalNetPnlUsd >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(comparison.theoreticalNetPnlUsd))}
              </p>
              <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                按静态 {formatSignedPct(comparison.theoreticalAnchorApr, 1)}
                {comparison.theoreticalFlatNoTrades
                  ? ' · 全程未开仓'
                  : ` · 费率 ${comparison.theoreticalFundingUsd >= 0 ? '+' : '-'}${formatUsd(Math.abs(comparison.theoreticalFundingUsd))}`}
              </p>
            </div>

            <div>
              <p className="text-[11px] text-slate-500">实测 vs 理论净偏差</p>
              <p
                data-testid="funding-accuracy-delta"
                className={`mt-0.5 text-sm font-semibold font-mono tabular-nums ${
                  comparison.pnlDiffUsd >= 0 ? 'text-teal-700' : 'text-amber-700'
                }`}
              >
                {comparison.pnlDiffUsd >= 0 ? '+' : '-'}
                {formatUsd(Math.abs(comparison.pnlDiffUsd))}
              </p>
              <p className="text-[11px] text-slate-500 font-mono tabular-nums">
                年化偏差 {formatSignedPct(comparison.apyDiffPct, 1)}
              </p>
            </div>
          </>
        )}
      </div>

      {comparison && (
        <p className="text-xs text-slate-600 leading-relaxed pt-2 border-t border-slate-100">
          {comparison.biasSummary}
        </p>
      )}
    </section>
  );
}
