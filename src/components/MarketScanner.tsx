import { Suspense, lazy, useEffect, useMemo, useState } from 'react';
import { ArrowRight, Microscope, Search, X } from 'lucide-react';
import type {
  AssetHistoryResponse,
  HyperliquidNetwork,
  OverviewResponse,
} from '../quant/types';
import { formatCompactUsd, formatPrice, formatSignedPct, formatTimeShort } from './format';
import { OrderBookDepthChart } from './OrderBookDepthChart';

const ResearchFundingTrendChart = lazy(() =>
  import('./ResearchFundingTrendChart').then((m) => ({ default: m.ResearchFundingTrendChart })),
);
const BasisCorrelationMatrix = lazy(() =>
  import('./BasisCorrelationMatrix').then((m) => ({ default: m.BasisCorrelationMatrix })),
);

interface MarketScannerProps {
  network: HyperliquidNetwork;
  overview: OverviewResponse;
  selectedCoin: string;
  assetHistory: AssetHistoryResponse | null;
  isLoadingAsset: boolean;
  onSelectCoin: (coin: string) => void;
  onLaunchBacktest: (coin: string, preferredStrategy?: 'funding_arb' | 'market_making') => void;
  onDeepEvaluate?: (coin: string) => void;
}

type ScannerMode = 'perp_funding' | 'spot_carry' | 'cycle_basis';
type SortField = 'apr_pos' | 'apr_abs' | 'volume' | 'oi' | 'basis';

export function MarketScanner({
  network,
  overview,
  selectedCoin,
  assetHistory,
  isLoadingAsset,
  onSelectCoin,
  onLaunchBacktest,
  onDeepEvaluate,
}: MarketScannerProps) {
  const [mode, setMode] = useState<ScannerMode>('perp_funding');
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortField>('apr_pos');
  const [minVolUsd, setMinVolUsd] = useState<number>(() => (network === 'testnet' ? 0 : 1_000_000));

  useEffect(() => {
    setMinVolUsd(network === 'testnet' ? 0 : 1_000_000);
  }, [network]);

  const [showAllPerps, setShowAllPerps] = useState(false);

  const total24hVolume = useMemo(
    () => overview.perpMarkets.reduce((acc, m) => acc + m.dayNtlVlm, 0),
    [overview.perpMarkets],
  );
  const totalOpenInterest = useMemo(
    () => overview.perpMarkets.reduce((acc, m) => acc + m.openInterestUsd, 0),
    [overview.perpMarkets],
  );
  const topCarry = useMemo(
    () => [...overview.spotCarryPairs].sort((a, b) => b.netApr30d - a.netApr30d)[0] ?? null,
    [overview.spotCarryPairs],
  );

  const filteredPerps = useMemo(() => {
    const q = query.trim().toUpperCase();
    const list = overview.perpMarkets.filter(
      (m) => m.dayNtlVlm >= minVolUsd && (!q || m.coin.includes(q)),
    );
    return [...list].sort((a, b) => {
      if (sortBy === 'apr_pos') return b.fundingApr - a.fundingApr || b.dayNtlVlm - a.dayNtlVlm;
      if (sortBy === 'apr_abs') return Math.abs(b.fundingApr) - Math.abs(a.fundingApr);
      if (sortBy === 'volume') return b.dayNtlVlm - a.dayNtlVlm;
      if (sortBy === 'oi') return b.openInterestUsd - a.openInterestUsd;
      return Math.abs(b.basisBps) - Math.abs(a.basisBps);
    });
  }, [overview.perpMarkets, query, sortBy, minVolUsd]);

  const filteredCarry = useMemo(() => {
    const q = query.trim().toUpperCase();
    const list = overview.spotCarryPairs.filter(
      (p) =>
        p.spotDayNtlVlm >= minVolUsd &&
        (!q || p.perpCoin.includes(q) || p.spotPairName.includes(q)),
    );
    return [...list].sort((a, b) => {
      if (sortBy === 'apr_pos') return b.netApr30d - a.netApr30d;
      if (sortBy === 'apr_abs') return Math.abs(b.netApr30d) - Math.abs(a.netApr30d);
      if (sortBy === 'volume') return b.spotDayNtlVlm - a.spotDayNtlVlm;
      if (sortBy === 'oi') return b.perpOpenInterestUsd - a.perpOpenInterestUsd;
      return b.basisBps - a.basisBps;
    });
  }, [overview.spotCarryPairs, query, sortBy, minVolUsd]);

  const activePerp = useMemo(
    () => overview.perpMarkets.find((m) => m.coin === selectedCoin) ?? overview.perpMarkets[0],
    [overview.perpMarkets, selectedCoin],
  );

  const fundingBarMetrics = useMemo(() => {
    const series = assetHistory?.fundingHistory ?? [];
    if (series.length === 0) return null;
    const tail = series.slice(-72); // last 72h for clean readable bar density
    const rates = tail.map((f) => f.fundingRate * 24 * 365 * 100);
    const maxAbs = Math.max(10, ...rates.map((r) => Math.abs(r)));
    const avgApr = rates.reduce((a, b) => a + b, 0) / rates.length;
    const positiveShare = (rates.filter((r) => r > 0).length / rates.length) * 100;
    return { tail, rates, maxAbs, avgApr, positiveShare };
  }, [assetHistory]);

  return (
    <div className="space-y-5">
      {/* Compact Live Market Tape KPI Strip */}
      <section
        aria-label="全站实时市场概览"
        className="bg-white border border-slate-200 rounded-xl px-5 py-4 grid grid-cols-2 lg:grid-cols-4 gap-4"
      >
        <div>
          <p className="text-[11px] text-slate-500">全站永续 24h 成交额</p>
          <p className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-slate-900">
            {formatCompactUsd(total24hVolume)}
          </p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums whitespace-nowrap">
            {overview.perpMarkets.length} 个 ·{' '}
            {overview.source === 'hyperliquid_mainnet'
              ? 'Mainnet 实时'
              : overview.source === 'hyperliquid_testnet'
                ? 'Testnet 实时'
                : '离线快照'}
          </p>
        </div>

        <div>
          <p className="text-[11px] text-slate-500">全站未平仓合约 (OI)</p>
          <p className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-slate-900">
            {formatCompactUsd(totalOpenInterest)}
          </p>
          <p className="text-[11px] text-slate-500">L1 CLOB 零撤单 Gas · 1h 结算</p>
        </div>

        <div>
          <p className="text-[11px] text-slate-500">当前最佳期现净年化 (30D)</p>
          <p className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-teal-700">
            {topCarry ? formatSignedPct(topCarry.netApr30d, 2) : '—'}
          </p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
            {topCarry
              ? `${topCarry.spotPairName} · 回本 ${topCarry.breakevenDays ?? '—'} 天`
              : '暂无可用 Spot-Perp 对'}
          </p>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-[11px] text-slate-500">HLP 官方金库年化基准</p>
            <p className="mt-0.5 text-lg font-semibold font-mono tabular-nums text-slate-900">
              {overview.hlpVault.apr.toFixed(2)}%
            </p>
            <p className="text-[11px] text-slate-500 font-mono tabular-nums">
              {overview.hlpVault.isFallback
                ? '离线参考值'
                : `TVL ${formatCompactUsd(overview.hlpVault.tvlUsd)}`}
            </p>
          </div>
          {onDeepEvaluate && topCarry && (
            <button
              type="button"
              onClick={() => onDeepEvaluate(topCarry.perpCoin)}
              className="hidden sm:inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg whitespace-nowrap cursor-pointer shrink-0"
            >
              <Microscope className="w-3.5 h-3.5" />
              <span>评测 {topCarry.perpCoin}</span>
            </button>
          )}
        </div>
      </section>

      {/* Toolbar */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg" role="tablist" aria-label="扫描模式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'perp_funding'}
              onClick={() => setMode('perp_funding')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'perp_funding' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              永续费率排行
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'spot_carry'}
              onClick={() => setMode('spot_carry')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'spot_carry' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              期现套利对
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'cycle_basis'}
              onClick={() => setMode('cycle_basis')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mode === 'cycle_basis' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              周期与基差相关性
            </button>
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              aria-label="搜索合约币种"
              placeholder="筛选币种 (HYPE/BTC)"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-8 pr-7 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-teal-600 w-48 sm:w-52"
            />
            {query && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <label htmlFor="scanner-min-vol" className="text-xs text-slate-500 whitespace-nowrap">
              24h 成交量过滤
            </label>
            <select
              id="scanner-min-vol"
              value={minVolUsd}
              onChange={(e) => setMinVolUsd(Number(e.target.value))}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-teal-600"
            >
              <option value={0}>全部标的</option>
              <option value={1_000_000}>≥ $1M</option>
              <option value={10_000_000}>≥ $10M</option>
              <option value={50_000_000}>≥ $50M</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="scanner-sort" className="text-xs text-slate-500 whitespace-nowrap">
              排序依据
            </label>
            <select
              id="scanner-sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortField)}
              className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-teal-600"
            >
              <option value="apr_pos">正向年化最高</option>
              <option value="apr_abs">年化绝对值最高</option>
              <option value="volume">24h 成交额</option>
              <option value="oi">未平仓合约 (OI)</option>
              <option value="basis">期现基差 (bps)</option>
            </select>
          </div>
        </div>
      </section>

      {/* Main Body: Cycle & Basis Matrix OR 2-Column Scanner + Inspector */}
      {mode === 'cycle_basis' ? (
        <Suspense
          fallback={
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
              正在加载周期与相关性分析模块...
            </div>
          }
        >
          {assetHistory ? (
            <div className="space-y-6">
              <ResearchFundingTrendChart
                selectedCoin={selectedCoin}
                perpMarkets={overview.perpMarkets}
                assetHistory={assetHistory}
                isLoadingAsset={isLoadingAsset}
                onSelectCoin={onSelectCoin}
                onLaunchBacktest={(coin) => onLaunchBacktest(coin, 'funding_arb')}
              />
              <BasisCorrelationMatrix
                network={network}
                overview={overview}
                selectedCoin={selectedCoin}
                assetHistory={assetHistory}
                onSelectCoin={onSelectCoin}
                onLaunchBacktest={(coin) => onLaunchBacktest(coin, 'funding_arb')}
              />
            </div>
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-xs text-slate-500">
              正在同步标的周期数据...
            </div>
          )}
        </Suspense>
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_390px] gap-6 items-start">
        {/* Left: High-Density Market Table */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between gap-4">
            <h2 className="text-sm font-semibold text-slate-900">
              {mode === 'perp_funding'
                ? showAllPerps || filteredPerps.length <= 40
                  ? `永续合约实时资金费率 (${filteredPerps.length})`
                  : `永续合约实时资金费率 (前 40 / 共 ${filteredPerps.length})`
                : `现货-永续同平台对冲套利机会 (${filteredCarry.length})`}
            </h2>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {overview.source === 'hyperliquid_mainnet'
                ? 'Mainnet 实时'
                : overview.source === 'hyperliquid_testnet'
                  ? 'Testnet 实时'
                  : '基准快照'}{' '}
              · {formatTimeShort(overview.fetchedAt)}
            </span>
          </div>

          {mode === 'perp_funding' ? (
            filteredPerps.length === 0 ? (
              <div className="p-10 text-center space-y-2">
                <p className="text-sm font-medium text-slate-700">未找到匹配的永续合约</p>
                <p className="text-xs text-slate-500">请尝试清空搜索关键词或降低 24h 成交量过滤门槛。</p>
                <button
                  type="button"
                  onClick={() => {
                    setQuery('');
                    setMinVolUsd(0);
                  }}
                  className="mt-2 px-3 py-1.5 text-xs font-medium text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-lg cursor-pointer"
                >
                  重置筛选条件
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[620px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2.5 pl-5 pr-2 font-medium">合约</th>
                      <th className="py-2.5 px-2 text-right font-medium">标记价</th>
                      <th className="py-2.5 px-2 text-right font-medium">24h 涨跌</th>
                      <th className="py-2.5 px-2 text-right font-medium">1h 费率</th>
                      <th className="py-2.5 px-2 text-right font-medium">年化费率</th>
                      <th className="py-2.5 px-2 text-right font-medium">24h 成交额</th>
                      <th className="py-2.5 pl-2 pr-5 text-right font-medium">未平仓 (OI)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(showAllPerps ? filteredPerps : filteredPerps.slice(0, 40)).map((m) => {
                      const isSelected = m.coin === selectedCoin;
                      return (
                        <tr
                          key={m.coin}
                          onClick={() => onSelectCoin(m.coin)}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-2.5 pl-5 pr-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectCoin(m.coin);
                              }}
                              className="text-left font-semibold text-slate-900 hover:text-teal-700 cursor-pointer"
                            >
                              {m.coin}
                            </button>
                            <span className="ml-1.5 text-[11px] text-slate-400 font-mono">{m.maxLeverage}x</span>
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-800">
                            ${formatPrice(m.markPx)}
                          </td>
                          <td
                            className={`py-2.5 px-2 text-right font-mono tabular-nums ${
                              m.change24hPct >= 0 ? 'text-teal-700' : 'text-red-600'
                            }`}
                          >
                            {formatSignedPct(m.change24hPct, 2)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                            {(m.funding1h * 100).toFixed(4)}%
                          </td>
                          <td
                            className={`py-2.5 px-2 text-right font-mono tabular-nums font-semibold ${
                              m.fundingApr >= 10
                                ? 'text-teal-700'
                                : m.fundingApr < 0
                                  ? 'text-red-600'
                                  : 'text-slate-700'
                            }`}
                          >
                            {formatSignedPct(m.fundingApr, 2)}
                          </td>
                          <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                            {formatCompactUsd(m.dayNtlVlm)}
                          </td>
                          <td className="py-2.5 pl-2 pr-5 text-right font-mono tabular-nums text-slate-600">
                            {formatCompactUsd(m.openInterestUsd)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                {filteredPerps.length > 40 && (
                  <div className="px-5 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-500">
                    <span>
                      当前展示 {showAllPerps ? filteredPerps.length : 40} / {filteredPerps.length} 个符合成交量门槛的合约
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAllPerps((v) => !v)}
                      className="font-medium text-teal-700 hover:text-teal-800 cursor-pointer"
                    >
                      {showAllPerps ? '收起至前 40' : `展开全部 ${filteredPerps.length} 个合约`}
                    </button>
                  </div>
                )}
              </div>
            )
          ) : filteredCarry.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-700">暂无匹配的现货-永续联动套利对</p>
              <p className="text-xs text-slate-500">请清空搜索条件或降低 24h 成交量过滤门槛以查看全部可用 Spot-Perp 标的。</p>
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setMinVolUsd(0);
                }}
                className="mt-2 px-3 py-1.5 text-xs font-medium text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-lg cursor-pointer"
              >
                重置筛选条件
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto max-h-[620px]">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2.5 pl-5 pr-2 font-medium">套利组合 (Spot/Perp)</th>
                    <th className="py-2.5 px-2 text-right font-medium">现货价 / 永续价</th>
                    <th className="py-2.5 px-2 text-right font-medium">期现基差</th>
                    <th className="py-2.5 px-2 text-right font-medium">费率年化</th>
                    <th className="py-2.5 px-2 text-right font-medium">双边回本天数</th>
                    <th className="py-2.5 pl-2 pr-5 text-right font-medium">30日扣费净年化</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredCarry.map((p) => {
                    const isSelected = p.perpCoin === selectedCoin;
                    return (
                      <tr
                        key={p.spotPairName}
                        onClick={() => onSelectCoin(p.perpCoin)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-teal-50/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="py-2.5 pl-5 pr-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectCoin(p.perpCoin);
                            }}
                            className="font-semibold text-slate-900 hover:text-teal-700 cursor-pointer"
                          >
                            {p.spotPairName}
                          </button>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {p.funding1h >= 0
                              ? `做多现货 + 做空 ${p.perpCoin}-PERP`
                              : `负费率（正向期现暂不可套利）`}
                          </div>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                          <div>${formatPrice(p.spotPx)}</div>
                          <div className="text-[11px] text-slate-400">${formatPrice(p.perpPx)}</div>
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                          {p.basisBps >= 0 ? '+' : ''}{p.basisBps.toFixed(1)} bps
                        </td>
                        <td
                          className={`py-2.5 px-2 text-right font-mono tabular-nums ${
                            p.grossFundingApr >= 0 ? 'text-teal-700' : 'text-red-600'
                          }`}
                        >
                          {formatSignedPct(p.grossFundingApr, 2)}
                        </td>
                        <td className="py-2.5 px-2 text-right font-mono tabular-nums text-slate-700">
                          {p.breakevenDays !== null ? `${p.breakevenDays.toFixed(1)} 天` : '不可回本'}
                        </td>
                        <td
                          className={`py-2.5 pl-2 pr-5 text-right font-mono tabular-nums font-semibold ${
                            p.netApr30d >= 8 ? 'text-teal-700' : p.netApr30d < 0 ? 'text-red-600' : 'text-slate-700'
                          }`}
                        >
                          {formatSignedPct(p.netApr30d, 2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Right: Selected Coin L2 Book & 72h Funding History Inspector */}
        <aside className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
          <div className="space-y-3 pb-4 border-b border-slate-200">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-xs text-slate-500">当前检视标的</p>
                <h3 className="text-xl font-semibold text-slate-900">
                  {activePerp?.coin ?? selectedCoin}-USD
                </h3>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
                {onDeepEvaluate && (
                  <button
                    type="button"
                    data-testid="scanner-deep-eval-btn"
                    onClick={() => onDeepEvaluate(activePerp?.coin ?? selectedCoin)}
                    className="inline-flex items-center gap-1 px-2.5 py-2 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Microscope className="w-3.5 h-3.5" />
                    <span>深度评测</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    onLaunchBacktest(
                      activePerp?.coin ?? selectedCoin,
                      mode === 'spot_carry' ? 'funding_arb' : 'market_making',
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-teal-600 hover:bg-teal-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <span>带入回测</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
            {activePerp && (
              <p className="text-xs text-slate-500 font-mono tabular-nums">
                Mark ${formatPrice(activePerp.markPx)} · 基差 {activePerp.basisBps.toFixed(1)} bps
              </p>
            )}
          </div>

          {isLoadingAsset || !assetHistory || assetHistory.coin !== (activePerp?.coin ?? selectedCoin) ? (
            <div className="space-y-3 animate-pulse" aria-label="加载盘口和历史费率中">
              <div className="h-24 bg-slate-100 rounded-lg" />
              <div className="h-36 bg-slate-100 rounded-lg" />
            </div>
          ) : (
            <>
              {/* L2 Orderbook Spread & Depth */}
              <div>
                <div className="flex items-center justify-between gap-2 text-xs mb-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="font-medium text-slate-700 whitespace-nowrap">L2 盘口深度 (前5档)</span>
                    {assetHistory.source === 'snapshot_fallback' && (
                      <span
                        data-testid="orderbook-fallback-badge"
                        className="px-1.5 py-0.5 text-[10px] font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded whitespace-nowrap"
                      >
                        离线参考盘口
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      document
                        .getElementById('orderbook-depth-section')
                        ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                    }}
                    className="text-[11px] font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap cursor-pointer"
                  >
                    深度分布与滑点 ↓
                  </button>
                </div>
                <div className="mb-2 text-[11px] font-mono tabular-nums text-slate-500">
                  点差 {assetHistory.orderBook.spreadBps.toFixed(2)} bps · 失衡{' '}
                  {assetHistory.orderBook.imbalance >= 0 ? '+' : ''}
                  {(assetHistory.orderBook.imbalance * 100).toFixed(0)}%
                </div>

                <div className="grid grid-cols-2 gap-3 text-[11px] font-mono tabular-nums">
                  <div className="space-y-1">
                    <div className="flex justify-between text-slate-400">
                      <span>买盘 (Bid)</span>
                      <span>金额</span>
                    </div>
                    {assetHistory.orderBook.bids.slice(0, 5).map((lvl, idx) => {
                      const maxNtl = Math.max(
                        ...assetHistory.orderBook.bids.slice(0, 5).map((l) => l.ntl),
                        1,
                      );
                      const widthPct = Math.min(100, (lvl.ntl / maxNtl) * 100);
                      return (
                        <div key={idx} className="relative flex justify-between px-1.5 py-1 rounded overflow-hidden">
                          <div
                            className="absolute inset-y-0 right-0 bg-teal-50"
                            style={{ width: `${widthPct}%` }}
                          />
                          <span className="relative text-teal-800">${formatPrice(lvl.px)}</span>
                          <span className="relative text-slate-600">{formatCompactUsd(lvl.ntl)}</span>
                        </div>
                      );
                    })}
                  </div>

                  <div className="space-y-1">
                    <div className="flex justify-between text-slate-400">
                      <span>卖盘 (Ask)</span>
                      <span>金额</span>
                    </div>
                    {assetHistory.orderBook.asks.slice(0, 5).map((lvl, idx) => {
                      const maxNtl = Math.max(
                        ...assetHistory.orderBook.asks.slice(0, 5).map((l) => l.ntl),
                        1,
                      );
                      const widthPct = Math.min(100, (lvl.ntl / maxNtl) * 100);
                      return (
                        <div key={idx} className="relative flex justify-between px-1.5 py-1 rounded overflow-hidden">
                          <div
                            className="absolute inset-y-0 left-0 bg-red-50"
                            style={{ width: `${widthPct}%` }}
                          />
                          <span className="relative text-red-700">${formatPrice(lvl.px)}</span>
                          <span className="relative text-slate-600">{formatCompactUsd(lvl.ntl)}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* 72h Hourly Funding Rate Stability Chart */}
              {fundingBarMetrics && (
                <div className="pt-4 border-t border-slate-200">
                  <div className="flex items-center justify-between text-xs mb-2">
                    <span className="font-medium text-slate-700">近 72 小时资金费率走势 (年化)</span>
                    <span className="font-mono tabular-nums text-slate-500">
                      均值 {formatSignedPct(fundingBarMetrics.avgApr, 1)}
                    </span>
                  </div>

                  <svg
                    viewBox="0 0 340 110"
                    className="w-full h-28"
                    role="img"
                    aria-label={`${selectedCoin} 72小时年化资金费率柱状图`}
                  >
                    <line x1="0" y1="55" x2="340" y2="55" stroke="#CBD5E1" strokeWidth="1" />
                    {fundingBarMetrics.rates.map((apr, idx) => {
                      const barW = 340 / fundingBarMetrics.rates.length;
                      const h = Math.max(2, (Math.abs(apr) / fundingBarMetrics.maxAbs) * 48);
                      const y = apr >= 0 ? 55 - h : 55;
                      return (
                        <rect
                          key={idx}
                          x={idx * barW + 0.5}
                          y={y}
                          width={Math.max(1.5, barW - 1)}
                          height={h}
                          fill={apr >= 0 ? '#0D9488' : '#DC2626'}
                          opacity="0.85"
                        />
                      );
                    })}
                  </svg>

                  <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                    <span>正费率占比: {fundingBarMetrics.positiveShare.toFixed(0)}%</span>
                    <span>
                      盘口点差: {assetHistory.orderBook.spreadBps.toFixed(2)} bps ·{' '}
                      {assetHistory.orderBook.spreadBps >= 1.5 ? '偏宽（做市有利）' : '偏窄（套利成本低）'}
                    </span>
                  </div>
                </div>
              )}
            </>
          )}
        </aside>
      </div>

          {/* Selected Coin Order Book Depth Distribution & Volume-Tiered Slippage Fluctuation Range */}
          <OrderBookDepthChart
            coin={activePerp?.coin ?? selectedCoin}
            assetHistory={assetHistory}
            isLoadingAsset={isLoadingAsset}
            dayNtlVlm={activePerp?.dayNtlVlm}
            onLaunchBacktest={(coin) =>
              onLaunchBacktest(coin, mode === 'spot_carry' ? 'funding_arb' : 'market_making')
            }
          />
        </>
      )}
    </div>
  );
}
