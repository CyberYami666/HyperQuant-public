import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Search } from 'lucide-react';
import type {
  AccountHistoryNetwork,
  AccountHistoryResponse,
  AccountPortfolioScope,
  AccountPortfolioTimeframe,
} from '../quant/accountHistory';
import type {
  LiveAccountSnapshotPoint,
  PortfolioChartMode,
} from '../quant/portfolioChartData';
import { formatPrice, formatUsd } from './format';
import { PortfolioPerformanceChart } from './PortfolioPerformanceChart';

interface AccountPerformanceHistoryPanelProps {
  network: AccountHistoryNetwork;
  tradingToken: string;
  watchAddress?: string;
  refreshNonce?: number;
  liveSnapshot?: LiveAccountSnapshotPoint | null;
}

type HistoryTab = 'fills' | 'funding' | 'coins' | 'ledger';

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

function formatDateTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  const sec = String(d.getSeconds()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}:${sec}`;
}

function translateFillDirection(dir: string, side: 'buy' | 'sell'): string {
  const map: Record<string, string> = {
    'Open Long': '开多',
    'Close Long': '平多',
    'Open Short': '开空',
    'Close Short': '平空',
    'Long > Short': '多翻空',
    'Short > Long': '空翻多',
    Buy: '买入',
    Sell: '卖出',
  };
  return map[dir] ?? (dir || (side === 'buy' ? '买入' : '卖出'));
}

export function AccountPerformanceHistoryPanel({
  network,
  tradingToken,
  watchAddress = '',
  refreshNonce = 0,
  liveSnapshot = null,
}: AccountPerformanceHistoryPanelProps) {
  const [data, setData] = useState<AccountHistoryResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [authGuidance, setAuthGuidance] = useState<string | null>(null);

  const [chartMode, setChartMode] = useState<PortfolioChartMode>('combined');
  const [scope, setScope] = useState<AccountPortfolioScope>('total');
  const [timeframe, setTimeframe] = useState<AccountPortfolioTimeframe>('day');

  const [activeTab, setActiveTab] = useState<HistoryTab>('fills');
  const [coinFilter, setCoinFilter] = useState('');
  const [onlyClosingFills, setOnlyClosingFills] = useState(false);
  const [visibleFillsLimit, setVisibleFillsLimit] = useState(25);
  const [visibleFundingLimit, setVisibleFundingLimit] = useState(25);

  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const fetchAccountHistory = useCallback(
    async (
      targetNetwork: AccountHistoryNetwork,
      watchAddr: string,
      token: string,
      forceRefresh = false,
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const reqId = ++reqIdRef.current;

      setIsLoading(true);
      setFetchError(null);
      setAuthGuidance(null);

      try {
        const trimmedToken = token.trim();
        if (!watchAddr) {
          const healthRes = await fetch('/api/health', {
            cache: 'no-store',
            signal: controller.signal,
          }).catch(() => null);
          if (reqId !== reqIdRef.current) return;
          const health = healthRes?.ok
            ? ((await healthRes.json().catch(() => null)) as {
                tradingTokenConfigured?: boolean;
                hlMainConfigured?: boolean;
                hlMainAddressMasked?: string | null;
              } | null)
            : null;
          if (reqId !== reqIdRef.current) return;

          if (health && health.tradingTokenConfigured === false) {
            setData(null);
            setAuthGuidance(
              '服务端尚未配置 TRADING_API_TOKEN，请在环境变量中配置后解锁，或在上方「只读观察地址」输入任意 0x... 钱包地址查看净值趋势与历史记录。',
            );
            return;
          }
          if (!trimmedToken && health?.hlMainConfigured) {
            setData(null);
            const masked = health.hlMainAddressMasked ? `（${health.hlMainAddressMasked}）` : '';
            const netName = targetNetwork === 'mainnet' ? 'Mainnet' : 'Testnet';
            setAuthGuidance(
              `服务端已绑定账户${masked}。请在顶部输入 TRADING_API_TOKEN 解锁，或在上方「只读观察地址」输入 0x... 地址查看 ${netName} 净值曲线、利润趋势与完整链上历史。`,
            );
            return;
          }
        }

        const params = new URLSearchParams({ network: targetNetwork });
        if (watchAddr) params.set('address', watchAddr);
        if (forceRefresh) params.set('refresh', '1');

        const res = await fetch(`/api/hyperliquid/account-history?${params.toString()}`, {
          cache: 'no-store',
          headers: trimmedToken ? { Authorization: `Bearer ${trimmedToken}` } : undefined,
          signal: controller.signal,
        });
        if (reqId !== reqIdRef.current) return;
        const body = await res.json().catch(() => null);
        if (reqId !== reqIdRef.current) return;
        if (!res.ok) {
          throw new Error((body as { error?: string } | null)?.error || `HTTP ${res.status}`);
        }
        setData(body as AccountHistoryResponse);
      } catch (err) {
        if (reqId !== reqIdRef.current || controller.signal.aborted) return;
        setData(null);
        setFetchError(err instanceof Error ? err.message : '账户历史与净值趋势拉取失败');
      } finally {
        if (reqId === reqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    setData(null);
    setVisibleFillsLimit(25);
    setVisibleFundingLimit(25);
  }, [network, watchAddress]);

  useEffect(() => {
    void fetchAccountHistory(network, watchAddress, tradingToken, refreshNonce > 0);
    return () => {
      abortRef.current?.abort();
    };
  }, [network, watchAddress, tradingToken, refreshNonce, fetchAccountHistory]);

  const activePeriod = useMemo(() => {
    if (!data) return null;
    return data.portfolio[scope][timeframe];
  }, [data, scope, timeframe]);

  const perpAllTime = data?.portfolio.perp.allTime ?? null;

  const coinQuery = coinFilter.trim().toUpperCase();

  const filteredFills = useMemo(() => {
    if (!data) return [];
    return data.fills.filter((f) => {
      if (onlyClosingFills && !f.isClosing) return false;
      if (coinQuery && !f.coin.toUpperCase().includes(coinQuery)) return false;
      return true;
    });
  }, [data, onlyClosingFills, coinQuery]);

  const filteredFunding = useMemo(() => {
    if (!data) return [];
    return data.funding.filter((fn) => {
      if (coinQuery && !fn.coin.toUpperCase().includes(coinQuery)) return false;
      return true;
    });
  }, [data, coinQuery]);

  const filteredCoins = useMemo(() => {
    if (!data) return [];
    if (!coinQuery) return data.coinBreakdown;
    return data.coinBreakdown.filter((row) => row.coin.toUpperCase().includes(coinQuery));
  }, [data, coinQuery]);

  const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';

  return (
    <section
      id="account-history-section"
      aria-label="账户净值利润趋势与链上历史流水"
      data-testid="account-performance-history-panel"
      className="scroll-mt-20 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5"
    >
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
            <h2 className="text-base font-semibold text-slate-900">
              利润趋势、净值曲线与链上历史流水
            </h2>
            {data?.configured && (
              <span className="font-mono tabular-nums text-slate-500">
                · {data.addressMasked} · {netLabel} ({data.latencyMs}ms)
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            直连 Hyperliquid 链上 portfolio / userFills / userFunding / ledger 真实记录，支持总账户与纯永续视角切换
          </p>
        </div>

        <button
          type="button"
          data-testid="refresh-account-history-btn"
          disabled={isLoading}
          onClick={() => void fetchAccountHistory(network, watchAddress, tradingToken, true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          <span>刷新趋势与历史</span>
        </button>
      </div>

      {/* Auth Guidance / Error / Loading Skeleton */}
      {authGuidance && (
        <div
          data-testid="account-history-auth-guidance"
          className="px-3.5 py-2.5 rounded-lg border border-teal-200/80 bg-teal-50/45 text-xs text-slate-700"
        >
          {authGuidance}
        </div>
      )}

      {fetchError && (
        <div
          role="alert"
          data-testid="account-history-error"
          className="px-3.5 py-2.5 rounded-lg border border-red-200 bg-red-50/70 text-xs text-red-800"
        >
          {fetchError}
        </div>
      )}

      {data && !data.configured && data.error && (
        <div className="px-3.5 py-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs text-slate-600">
          {data.error}
        </div>
      )}

      {isLoading && !data && !authGuidance && (
        <div className="space-y-4 animate-pulse" data-testid="account-history-loading">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="h-16 bg-slate-100 rounded-lg" />
            ))}
          </div>
          <div className="h-56 bg-slate-100 rounded-lg" />
        </div>
      )}

      {data && data.configured && (
        <>
          {data.error && (
            <div className="px-3.5 py-2 rounded-lg border border-amber-200 bg-amber-50/70 text-xs text-amber-900">
              {data.error}
            </div>
          )}

          {/* 4-Column Flat KPI Summary Strip */}
          <div
            data-testid="account-history-kpi-strip"
            className="grid grid-cols-2 lg:grid-cols-4 gap-4 pb-4 border-b border-slate-100"
          >
            <div className="space-y-1 min-w-0">
              <div className="text-[11px] font-medium text-slate-500">
                {scope === 'total' ? '账户总净值 (Perp+Spot)' : '永续账户净值 (Perp)'}
              </div>
              <div
                data-testid="kpi-account-equity"
                className="text-lg font-semibold font-mono tabular-nums text-slate-900"
              >
                {activePeriod ? formatUsd(activePeriod.endAccountValueUsd, 2) : '—'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 truncate">
                {activePeriod ? (
                  <>
                    <span
                      className={
                        activePeriod.accountChangeUsd > 0
                          ? 'text-teal-700 font-medium'
                          : activePeriod.accountChangeUsd < 0
                            ? 'text-red-700 font-medium'
                            : 'text-slate-600'
                      }
                    >
                      {formatSignedUsd(activePeriod.accountChangeUsd, 2)}
                    </span>
                    <span>
                      {' '}
                      · 区间 {formatUsd(activePeriod.minAccountValueUsd, 0)}–
                      {formatUsd(activePeriod.maxAccountValueUsd, 0)}
                    </span>
                  </>
                ) : (
                  '暂无净值快照'
                )}
              </div>
            </div>

            <div className="space-y-1 min-w-0">
              <div className="text-[11px] font-medium text-slate-500">
                {TIMEFRAME_OPTIONS.find((t) => t.key === timeframe)?.label} 盈亏 ({scope === 'total' ? '总账户' : '纯永续'})
              </div>
              <div
                data-testid="kpi-period-pnl"
                className={`text-lg font-semibold font-mono tabular-nums ${
                  (activePeriod?.latestPnlUsd ?? 0) > 0
                    ? 'text-teal-700'
                    : (activePeriod?.latestPnlUsd ?? 0) < 0
                      ? 'text-red-700'
                      : 'text-slate-900'
                }`}
              >
                {activePeriod ? formatSignedUsd(activePeriod.latestPnlUsd, 4) : '—'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 truncate">
                永续累计{' '}
                <span
                  className={
                    (perpAllTime?.latestPnlUsd ?? 0) >= 0 ? 'text-teal-700' : 'text-red-700'
                  }
                >
                  {perpAllTime ? formatSignedUsd(perpAllTime.latestPnlUsd, 2) : '—'}
                </span>
                {activePeriod && activePeriod.maxDrawdownUsd > 0
                  ? ` · 回撤 -${formatUsd(activePeriod.maxDrawdownUsd, 2)}`
                  : ''}
              </div>
            </div>

            <div className="space-y-1 min-w-0">
              <div className="text-[11px] font-medium text-slate-500">
                链上已实现净利 (成交+费率−费用)
              </div>
              <div
                data-testid="kpi-realized-net-profit"
                className={`text-lg font-semibold font-mono tabular-nums ${
                  data.stats.totalNetRealizedUsd > 0
                    ? 'text-teal-700'
                    : data.stats.totalNetRealizedUsd < 0
                      ? 'text-red-700'
                      : 'text-slate-900'
                }`}
              >
                {formatSignedUsd(data.stats.totalNetRealizedUsd, 4)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 truncate">
                平仓 {formatSignedUsd(data.stats.totalClosedPnlUsd, 2)} · 费率{' '}
                {formatSignedUsd(data.stats.totalFundingUsd, 2)} · 费用 -
                {formatUsd(data.stats.totalFeesUsd, 2)}
              </div>
            </div>

            <div className="space-y-1 min-w-0">
              <div className="text-[11px] font-medium text-slate-500">
                永续成交笔数 / 平仓胜率
              </div>
              <div
                data-testid="kpi-fills-winrate"
                className="text-lg font-semibold font-mono tabular-nums text-slate-900"
              >
                {data.stats.totalFillsCount} 笔{' '}
                <span className="text-sm font-medium text-slate-500">
                  / {data.stats.closingFillsCount > 0 ? `${data.stats.winRatePct.toFixed(1)}%` : '—'}
                </span>
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500 truncate">
                Maker {data.stats.makerSharePct.toFixed(0)}% · 周期量{' '}
                {formatUsd(activePeriod?.volumeUsd ?? data.stats.totalVolumeUsd, 0)}
              </div>
            </div>
          </div>

          {/* Recharts Portfolio Performance Line Chart */}
          <PortfolioPerformanceChart
            mode={chartMode}
            onChangeMode={setChartMode}
            scope={scope}
            onChangeScope={setScope}
            timeframe={timeframe}
            onChangeTimeframe={setTimeframe}
            period={activePeriod}
            realizedCurve={data.realizedCurve}
            totalFillsCount={data.stats.totalFillsCount}
            fundingEventsCount={data.stats.fundingEventsCount}
            liveSnapshot={watchAddress ? null : liveSnapshot}
          />

          {/* On-Chain History Tabs & Filter Bar */}
          <div className="pt-4 border-t border-slate-100 space-y-3">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
              <div
                role="tablist"
                aria-label="链上历史明细切换"
                className="inline-flex flex-wrap items-center gap-1 bg-slate-100 p-1 rounded-lg"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'fills'}
                  data-testid="history-tab-fills"
                  onClick={() => setActiveTab('fills')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'fills'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  成交历史 ({data.fills.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'funding'}
                  data-testid="history-tab-funding"
                  onClick={() => setActiveTab('funding')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'funding'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  资金费率流水 ({data.funding.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'coins'}
                  data-testid="history-tab-coins"
                  onClick={() => setActiveTab('coins')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'coins'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  分币种盈亏 ({data.coinBreakdown.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === 'ledger'}
                  data-testid="history-tab-ledger"
                  onClick={() => setActiveTab('ledger')}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    activeTab === 'ledger'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  充提与划转 ({data.ledger.length})
                </button>
              </div>

              {activeTab !== 'ledger' && (
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      aria-label="按币种筛选历史记录"
                      data-testid="history-coin-filter-input"
                      value={coinFilter}
                      onChange={(e) => setCoinFilter(e.target.value)}
                      placeholder="筛选币种（AVAX / ETH）"
                      className="pl-8 pr-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-800 w-48 focus:bg-white focus:outline-none focus:border-teal-600"
                    />
                  </div>

                  {activeTab === 'fills' && (
                    <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none whitespace-nowrap">
                      <input
                        type="checkbox"
                        data-testid="history-only-closing-checkbox"
                        checked={onlyClosingFills}
                        onChange={(e) => setOnlyClosingFills(e.target.checked)}
                        className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                      />
                      <span>只看平仓盈亏</span>
                    </label>
                  )}
                </div>
              )}
            </div>

            {/* Tab 1: Trade Fills History */}
            {activeTab === 'fills' && (
              <div className="space-y-2.5">
                {filteredFills.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    暂无符合条件的链上成交记录。
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table
                        data-testid="account-fills-table"
                        className="w-full text-xs text-left border-collapse"
                      >
                        <thead>
                          <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                            <th className="py-2 pr-3 font-medium whitespace-nowrap">时间</th>
                            <th className="py-2 pr-3 font-medium whitespace-nowrap">标的</th>
                            <th className="py-2 pr-3 font-medium whitespace-nowrap">方向</th>
                            <th className="py-2 pr-3 font-medium whitespace-nowrap">角色</th>
                            <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">成交价</th>
                            <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">数量</th>
                            <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">名义额</th>
                            <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">平仓盈亏</th>
                            <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">手续费</th>
                            <th className="py-2 font-medium text-right whitespace-nowrap">净盈亏</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                          {filteredFills.slice(0, visibleFillsLimit).map((f) => (
                            <tr key={f.id} className="hover:bg-slate-50/70">
                              <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">
                                {formatDateTime(f.time)}
                              </td>
                              <td className="py-2 pr-3 font-semibold text-slate-900 whitespace-nowrap">
                                {f.coin}
                              </td>
                              <td
                                className={`py-2 pr-3 font-sans font-medium whitespace-nowrap ${
                                  f.side === 'buy' ? 'text-teal-700' : 'text-red-700'
                                }`}
                              >
                                {translateFillDirection(f.dir, f.side)}
                              </td>
                              <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">
                                {f.isMaker ? 'Maker' : 'Taker'}
                              </td>
                              <td className="py-2 pr-3 text-right text-slate-800 whitespace-nowrap">
                                {formatPrice(f.px)}
                              </td>
                              <td className="py-2 pr-3 text-right text-slate-700 whitespace-nowrap">
                                {f.sz}
                              </td>
                              <td className="py-2 pr-3 text-right text-slate-700 whitespace-nowrap">
                                {formatUsd(f.notionalUsd, 2)}
                              </td>
                              <td
                                className={`py-2 pr-3 text-right whitespace-nowrap ${
                                  f.closedPnlUsd > 0
                                    ? 'text-teal-700'
                                    : f.closedPnlUsd < 0
                                      ? 'text-red-700'
                                      : 'text-slate-400'
                                }`}
                              >
                                {Math.abs(f.closedPnlUsd) > 1e-6
                                  ? formatSignedUsd(f.closedPnlUsd, 4)
                                  : '—'}
                              </td>
                              <td className="py-2 pr-3 text-right text-slate-500 whitespace-nowrap">
                                {f.feeUsd > 0 ? `-${formatUsd(f.feeUsd, 4)}` : '$0.00'}
                              </td>
                              <td
                                className={`py-2 text-right font-medium whitespace-nowrap ${
                                  f.netPnlUsd > 0
                                    ? 'text-teal-700'
                                    : f.netPnlUsd < 0
                                      ? 'text-red-700'
                                      : 'text-slate-500'
                                }`}
                              >
                                {formatSignedUsd(f.netPnlUsd, 4)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {filteredFills.length > visibleFillsLimit && (
                      <div className="flex items-center justify-between pt-1 text-xs text-slate-500">
                        <span className="font-mono tabular-nums">
                          已显示 {visibleFillsLimit} / {filteredFills.length} 笔成交
                        </span>
                        <button
                          type="button"
                          onClick={() => setVisibleFillsLimit((n) => n + 50)}
                          className="px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                        >
                          加载更多 50 笔
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Tab 2: Funding Settlement Ledger */}
            {activeTab === 'funding' && (
              <div className="space-y-2.5">
                {filteredFunding.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    近 30 天暂无资金费率结算记录。
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table
                        data-testid="account-funding-table"
                        className="w-full text-xs text-left border-collapse"
                      >
                        <thead>
                          <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                            <th className="py-2 pr-3 font-medium whitespace-nowrap">结算时间</th>
                            <th className="py-2 pr-3 font-medium whitespace-nowrap">标的</th>
                            <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">持仓数量</th>
                            <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">1h 费率</th>
                            <th className="py-2 font-medium text-right whitespace-nowrap">结算 USDC</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                          {filteredFunding.slice(0, visibleFundingLimit).map((fn) => (
                            <tr key={fn.id} className="hover:bg-slate-50/70">
                              <td className="py-2 pr-3 text-slate-500 whitespace-nowrap">
                                {formatDateTime(fn.time)}
                              </td>
                              <td className="py-2 pr-3 font-semibold text-slate-900 whitespace-nowrap">
                                {fn.coin}
                              </td>
                              <td
                                className={`py-2 pr-3 text-right whitespace-nowrap ${
                                  fn.szi > 0 ? 'text-teal-700' : 'text-red-700'
                                }`}
                              >
                                {fn.szi > 0 ? `+${fn.szi}` : fn.szi}
                              </td>
                              <td className="py-2 pr-3 text-right text-slate-600 whitespace-nowrap">
                                {(fn.fundingRate * 100).toFixed(4)}%
                              </td>
                              <td
                                className={`py-2 text-right font-medium whitespace-nowrap ${
                                  fn.usdc > 0
                                    ? 'text-teal-700'
                                    : fn.usdc < 0
                                      ? 'text-red-700'
                                      : 'text-slate-500'
                                }`}
                              >
                                {formatSignedUsd(fn.usdc, 5)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {filteredFunding.length > visibleFundingLimit && (
                      <div className="flex items-center justify-between pt-1 text-xs text-slate-500">
                        <span className="font-mono tabular-nums">
                          已显示 {visibleFundingLimit} / {filteredFunding.length} 笔结算
                        </span>
                        <button
                          type="button"
                          onClick={() => setVisibleFundingLimit((n) => n + 50)}
                          className="px-3 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
                        >
                          加载更多 50 笔
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}

            {/* Tab 3: Per-Coin Profit Breakdown */}
            {activeTab === 'coins' && (
              <div>
                {filteredCoins.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    暂无分币种盈亏统计。
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table
                      data-testid="account-coins-table"
                      className="w-full text-xs text-left border-collapse"
                    >
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                          <th className="py-2 pr-3 font-medium whitespace-nowrap">标的</th>
                          <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">成交笔数</th>
                          <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">平仓胜率</th>
                          <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">累计成交额</th>
                          <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">平仓毛利</th>
                          <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">资金费净额</th>
                          <th className="py-2 pr-3 font-medium text-right whitespace-nowrap">手续费</th>
                          <th className="py-2 font-medium text-right whitespace-nowrap">净盈亏</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {filteredCoins.map((row) => (
                          <tr key={row.coin} className="hover:bg-slate-50/70">
                            <td className="py-2 pr-3 font-semibold text-slate-900 whitespace-nowrap">
                              {row.coin}
                            </td>
                            <td className="py-2 pr-3 text-right text-slate-700 whitespace-nowrap">
                              {row.fillsCount}
                            </td>
                            <td className="py-2 pr-3 text-right text-slate-700 whitespace-nowrap">
                              {row.closingFillsCount > 0
                                ? `${row.winRatePct.toFixed(1)}% (${row.winningClosesCount}/${row.closingFillsCount})`
                                : '—'}
                            </td>
                            <td className="py-2 pr-3 text-right text-slate-700 whitespace-nowrap">
                              {formatUsd(row.volumeUsd, 2)}
                            </td>
                            <td
                              className={`py-2 pr-3 text-right whitespace-nowrap ${
                                row.closedPnlUsd > 0
                                  ? 'text-teal-700'
                                  : row.closedPnlUsd < 0
                                    ? 'text-red-700'
                                    : 'text-slate-500'
                              }`}
                            >
                              {formatSignedUsd(row.closedPnlUsd, 4)}
                            </td>
                            <td
                              className={`py-2 pr-3 text-right whitespace-nowrap ${
                                row.fundingUsd > 0
                                  ? 'text-teal-700'
                                  : row.fundingUsd < 0
                                    ? 'text-red-700'
                                    : 'text-slate-500'
                              }`}
                            >
                              {formatSignedUsd(row.fundingUsd, 4)}
                            </td>
                            <td className="py-2 pr-3 text-right text-slate-500 whitespace-nowrap">
                              -{formatUsd(row.feesUsd, 4)}
                            </td>
                            <td
                              className={`py-2 text-right font-semibold whitespace-nowrap ${
                                row.netProfitUsd > 0
                                  ? 'text-teal-700'
                                  : row.netProfitUsd < 0
                                    ? 'text-red-700'
                                    : 'text-slate-600'
                              }`}
                            >
                              {formatSignedUsd(row.netProfitUsd, 4)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* Tab 4: Deposits, Withdrawals & Internal Transfers */}
            {activeTab === 'ledger' && (
              <div>
                {data.ledger.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-500">
                    近 90 天暂无充提或账户划转记录。
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table
                      data-testid="account-ledger-table"
                      className="w-full text-xs text-left border-collapse"
                    >
                      <thead>
                        <tr className="border-b border-slate-200 text-[11px] font-medium text-slate-500">
                          <th className="py-2 pr-3 font-medium whitespace-nowrap">时间</th>
                          <th className="py-2 pr-3 font-medium whitespace-nowrap">类型</th>
                          <th className="py-2 pr-3 font-medium">资金明细</th>
                          <th className="py-2 font-medium text-right whitespace-nowrap">费用</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.ledger.map((ev) => (
                          <tr key={ev.id} className="hover:bg-slate-50/70">
                            <td className="py-2 pr-3 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                              {formatDateTime(ev.time)}
                            </td>
                            <td className="py-2 pr-3 font-medium text-slate-800 whitespace-nowrap">
                              {ev.typeLabel}
                            </td>
                            <td className="py-2 pr-3 font-mono tabular-nums text-slate-700">
                              {ev.summary}
                            </td>
                            <td className="py-2 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                              {ev.feeUsd > 0 ? formatUsd(ev.feeUsd, 4) : '$0.00'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
