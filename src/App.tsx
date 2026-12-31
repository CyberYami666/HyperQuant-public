import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MarketScanner } from './components/MarketScanner';
import { TopBar, type ActiveView } from './components/TopBar';

const StrategyLab = lazy(() =>
  import('./components/StrategyLab').then((m) => ({ default: m.StrategyLab })),
);
const TestnetTradingConsole = lazy(() =>
  import('./components/TestnetTradingConsole').then((m) => ({
    default: m.TestnetTradingConsole,
  })),
);

import { buildDeterministicAssetHistory, FALLBACK_OVERVIEW } from './quant/fallbackData';
import type {
  AssetHistoryResponse,
  BacktestParams,
  HyperliquidNetwork,
  OverviewResponse,
} from './quant/types';

const DEFAULT_PARAMS: BacktestParams = {
  strategy: 'funding_arb',
  coin: 'HYPE',
  capitalUsd: 25000,
  feeTier: 'tier0',
  leverage: 2,
  usePostOnly: true,
  slippageBps: 2,
  enableDepthImpactModel: false,
  depthImpactRefVolumeUsd: 50000,
  depthImpactSpreadExpansionBps: 12,
  depthImpactExponent: 1.0,
  enableExtremeStressTest: false,
  extremeStressPreset: 'combined_black_swan',
  minFundingAprThreshold: 8,
  exitFundingAprThreshold: -2,
  hedgeRatio: 1.0,
  quoteSpreadBps: 4.5,
  inventorySkewGamma: 0.8,
  maxInventoryPct: 35,
  gridRangePct: 8,
  gridCount: 16,
};

function assetCacheKey(network: HyperliquidNetwork, coin: string): string {
  return `${network}:${coin}`;
}

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('scanner');
  const [network, setNetwork] = useState<HyperliquidNetwork>('testnet');
  const [overviewByNetwork, setOverviewByNetwork] = useState<
    Partial<Record<HyperliquidNetwork, OverviewResponse>>
  >({});
  const [isRefreshing, setIsRefreshing] = useState(false);

  const [selectedCoin, setSelectedCoin] = useState<string>('HYPE');
  const [assetCache, setAssetCache] = useState<Record<string, AssetHistoryResponse>>(() => ({
    [assetCacheKey('testnet', 'HYPE')]: buildDeterministicAssetHistory('HYPE'),
  }));
  const assetCacheRef = useRef(assetCache);
  assetCacheRef.current = assetCache;
  const [loadingAssetKey, setLoadingAssetKey] = useState<string | null>(null);

  const [backtestParams, setBacktestParams] = useState<BacktestParams>(DEFAULT_PARAMS);

  // Kept strictly in React memory across tab switches (never localStorage or sessionStorage).
  const [tradingToken, setTradingToken] = useState<string>('');
  const [pendingDeepEval, setPendingDeepEval] = useState<{
    coin: string;
    capitalUsd?: number;
    leverage?: number;
  } | null>(null);
  const overviewReqIdRef = useRef(0);
  const overviewNetSeqRef = useRef<Record<HyperliquidNetwork, number>>({ testnet: 0, mainnet: 0 });

  const fetchOverview = useCallback(
    async (targetNetwork: HyperliquidNetwork, force = false): Promise<OverviewResponse | null> => {
      const reqId = ++overviewReqIdRef.current;
      const netSeq = ++overviewNetSeqRef.current[targetNetwork];
      setIsRefreshing(true);
      try {
        const res = await fetch(
          `/api/hyperliquid/overview?network=${targetNetwork}${force ? '&refresh=1' : ''}`,
        );
        if (!res.ok) throw new Error('Overview request failed');
        const data = (await res.json()) as OverviewResponse;
        if (overviewNetSeqRef.current[targetNetwork] !== netSeq) {
          return null;
        }
        if (data && Array.isArray(data.perpMarkets) && data.perpMarkets.length > 0) {
          setOverviewByNetwork((prev) => ({ ...prev, [targetNetwork]: data }));
          return data;
        }
        return null;
      } catch {
        return null;
      } finally {
        if (overviewReqIdRef.current === reqId) {
          setIsRefreshing(false);
        }
      }
    },
    [],
  );

  const fetchAssetHistory = useCallback(
    async (targetNetwork: HyperliquidNetwork, coin: string, force = false) => {
      if (!coin) return;
      const key = assetCacheKey(targetNetwork, coin);
      setLoadingAssetKey(key);
      try {
        const res = await fetch(
          `/api/hyperliquid/asset/${encodeURIComponent(coin)}?network=${targetNetwork}${force ? '&refresh=1' : ''}`,
        );
        if (!res.ok) throw new Error('Asset request failed');
        const data = (await res.json()) as AssetHistoryResponse;
        if (data && Array.isArray(data.candles) && data.candles.length > 0) {
          setAssetCache((prev) => ({ ...prev, [key]: data }));
        }
      } catch {
        setAssetCache((prev) =>
          prev[key] ? prev : { ...prev, [key]: buildDeterministicAssetHistory(coin) },
        );
      } finally {
        setLoadingAssetKey((curr) => (curr === key ? null : curr));
      }
    },
    [],
  );

  // Split overview vs asset effects so clicking a coin never triggers an unnecessary /overview fetch.
  useEffect(() => {
    void fetchOverview(network, false);
  }, [network, fetchOverview]);

  const activeCoinForView = activeView === 'backtest' ? backtestParams.coin : selectedCoin;

  // Read assetCacheRef (NOT assetCache state) so fallback/error responses never trigger an infinite fetch loop.
  useEffect(() => {
    const key = assetCacheKey(network, activeCoinForView);
    const cached = assetCacheRef.current[key];
    if (!cached || cached.source === 'snapshot_fallback') {
      void fetchAssetHistory(network, activeCoinForView, false);
    }
  }, [network, activeCoinForView, fetchAssetHistory]);

  const handleSelectCoin = useCallback((coin: string) => {
    setSelectedCoin(coin);
  }, []);

  const handleLaunchBacktest = useCallback(
    (coin: string, preferredStrategy?: 'funding_arb' | 'market_making') => {
      setSelectedCoin(coin);
      setBacktestParams((prev) => ({
        ...prev,
        coin,
        strategy: preferredStrategy ?? prev.strategy,
      }));
      setActiveView('backtest');
    },
    [],
  );

  const handleDeepEvaluate = useCallback(
    (coin: string, opts?: { capitalUsd?: number; leverage?: number }) => {
      setSelectedCoin(coin);
      setPendingDeepEval({ coin, capitalUsd: opts?.capitalUsd, leverage: opts?.leverage });
      setActiveView('trading');
    },
    [],
  );

  const handleAdoptBacktestParams = useCallback((nextParams: BacktestParams) => {
    setSelectedCoin(nextParams.coin);
    setBacktestParams(nextParams);
    setActiveView('backtest');
  }, []);

  const handleClearPendingDeepEval = useCallback(() => {
    setPendingDeepEval(null);
  }, []);

  const handleRefreshAll = useCallback(() => {
    void fetchOverview(network, true);
    void fetchAssetHistory(network, activeCoinForView, true);
  }, [fetchOverview, fetchAssetHistory, network, activeCoinForView]);

  const overview = overviewByNetwork[network] ?? FALLBACK_OVERVIEW;
  const scannerAssetKey = assetCacheKey(network, selectedCoin);
  const backtestAssetKey = assetCacheKey(network, backtestParams.coin);
  const scannerFallback = useMemo(() => buildDeterministicAssetHistory(selectedCoin), [selectedCoin]);
  const backtestFallback = useMemo(
    () => buildDeterministicAssetHistory(backtestParams.coin),
    [backtestParams.coin],
  );
  const scannerAssetHistory = assetCache[scannerAssetKey] ?? scannerFallback;
  const backtestAssetHistory = assetCache[backtestAssetKey] ?? backtestFallback;
  const isLoadingScannerAsset = loadingAssetKey === scannerAssetKey;
  const isLoadingBacktestAsset = loadingAssetKey === backtestAssetKey;

  return (
    <div id="top" className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <TopBar
        activeView={activeView}
        network={network}
        onChangeNetwork={setNetwork}
        onNavigate={setActiveView}
        onRefreshData={handleRefreshAll}
        isRefreshing={isRefreshing}
      />

      {network === 'mainnet' && (
        <div
          role="status"
          data-testid="mainnet-global-banner"
          className="bg-amber-50 border-b border-amber-200 text-amber-950 text-xs"
        >
          <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2">
            <span>
              当前网络：<strong>Hyperliquid Mainnet（主网）</strong> · 行情、回测与持仓均直连主网，实盘下单需服务端开启{' '}
              <code className="font-mono text-[11px] bg-amber-100 px-1 py-0.5 rounded">ALLOW_MAINNET_TRADING=true</code>
            </span>
            <button
              type="button"
              onClick={() => setNetwork('testnet')}
              className="text-amber-900 underline hover:text-amber-700 font-medium cursor-pointer whitespace-nowrap"
            >
              切回 Testnet
            </button>
          </div>
        </div>
      )}

      <main className="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 pt-5 pb-6 sm:pb-8">
        <Suspense
          fallback={
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
              正在加载模块...
            </div>
          }
        >
          {activeView === 'scanner' && (
            <MarketScanner
              network={network}
              overview={overview}
              selectedCoin={selectedCoin}
              assetHistory={scannerAssetHistory}
              isLoadingAsset={isLoadingScannerAsset}
              onSelectCoin={handleSelectCoin}
              onLaunchBacktest={handleLaunchBacktest}
              onDeepEvaluate={handleDeepEvaluate}
            />
          )}

          {activeView === 'backtest' && (
            <StrategyLab
              network={network}
              params={backtestParams}
              perpMarkets={overview.perpMarkets}
              assetHistory={backtestAssetHistory}
              isLoadingAsset={isLoadingBacktestAsset}
              onChangeParams={setBacktestParams}
              onSelectCoin={handleSelectCoin}
              onGoToTrading={() => setActiveView('trading')}
              onDeepEvaluate={handleDeepEvaluate}
            />
          )}

          {activeView === 'trading' && (
            <TestnetTradingConsole
              network={network}
              onChangeNetwork={setNetwork}
              tradingToken={tradingToken}
              onChangeTradingToken={setTradingToken}
              initialEvalRequest={pendingDeepEval}
              onClearInitialEvalRequest={handleClearPendingDeepEval}
              onAdoptBacktestParams={handleAdoptBacktestParams}
            />
          )}
        </Suspense>
      </main>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-[1400px] mx-auto px-4 sm:px-6 py-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            HyperQuant Lab · Hyperliquid {network === 'mainnet' ? 'Mainnet' : 'Testnet'} 量化研究与交易工作台
          </span>
          <span>回测与模拟结果仅供参考，不构成投资建议</span>
        </div>
      </footer>
    </div>
  );
}
