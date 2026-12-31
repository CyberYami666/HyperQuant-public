import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  GitCompareArrows,
  Microscope,
  Upload,
  X,
} from 'lucide-react';
import {
  alignBenchmarkToStrategy,
  BENCHMARK_PRESET_OPTIONS,
  candlesToBenchmarkPoints,
  parseUploadedBenchmarkSeries,
  type BenchmarkPresetId,
  type CustomBenchmarkSeries,
} from '../quant/benchmark';
import {
  DEFAULT_DEPTH_IMPACT,
  DEPTH_IMPACT_CURVE_PRESETS,
  previewDepthImpactCurve,
  resolveDepthImpactConfig,
} from '../quant/depthImpact';
import { createDefaultComparisonParamsB } from '../quant/dualBacktestComparison';
import {
  calcAvellanedaStoikovQuotes,
  calcFundingArbCapitalProfile,
  evaluateAllStrategiesViability,
  FEE_TIERS,
  resolveHedgeRatio,
  runStrategyBacktest,
} from '../quant/engine';
import { buildDeterministicAssetHistory } from '../quant/fallbackData';
import {
  buildTheoreticalConstantFunding,
  matchHourlyFundingToCandles,
  resolveFundingRateMode,
  summarizeTheoreticalVsHistorical,
} from '../quant/historicalFunding';
import { applyExtremeMarketStress, EXTREME_STRESS_PRESETS } from '../quant/stressInjection';
import type {
  AssetHistoryResponse,
  BacktestParams,
  ExtremeStressPreset,
  FeeTierId,
  FundingRateMode,
  HistoricalFundingRangeResponse,
  HistoricalWindowPreset,
  HourlyCandle,
  HyperliquidNetwork,
  PerpMarket,
  StrategyType,
} from '../quant/types';
import { AutoOptimizerPanel } from './AutoOptimizerPanel';
import { DailyPnlDistributionChart } from './DailyPnlDistributionChart';
import { DualAxisBacktestChart } from './DualAxisBacktestChart';
import { FundingHistoryChart } from './FundingHistoryChart';
import { HistoricalFundingModePanel } from './HistoricalFundingModePanel';
import { SensitivityPanel } from './SensitivityPanel';
import { StrategyAiAdvisor } from './StrategyAiAdvisor';
import { StrategyPresetMenu } from './StrategyPresetMenu';
import { StrategyRiskScorePanel } from './StrategyRiskScorePanel';
import { formatPrice, formatSignedPct, formatTimeShort, formatUsd } from './format';

interface StrategyLabProps {
  network: HyperliquidNetwork;
  params: BacktestParams;
  perpMarkets: PerpMarket[];
  assetHistory: AssetHistoryResponse | null;
  isLoadingAsset: boolean;
  onChangeParams: (next: BacktestParams) => void;
  onSelectCoin: (coin: string) => void;
  onGoToTrading: () => void;
  onDeepEvaluate?: (coin: string, opts?: { capitalUsd?: number; leverage?: number }) => void;
}

const STRATEGY_LABELS: Record<StrategyType, string> = {
  funding_arb: '费率期现套利',
  market_making: '做市商返佣',
  neutral_grid: '中性区间网格',
};

type LabResultTab = 'overview' | 'risk' | 'optimize';

export function StrategyLab({
  network,
  params,
  perpMarkets,
  assetHistory,
  isLoadingAsset,
  onChangeParams,
  onSelectCoin,
  onGoToTrading,
  onDeepEvaluate,
}: StrategyLabProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [labTab, setLabTab] = useState<LabResultTab>('overview');
  const [showAdvancedFriction, setShowAdvancedFriction] = useState(false);

  // Benchmark selector & Alpha excess return comparison state
  const [benchmarkId, setBenchmarkId] = useState<BenchmarkPresetId>('BTC');
  const [chartDisplayMode, setChartDisplayMode] = useState<'equity' | 'alpha'>('equity');
  const [benchmarkCandlesCache, setBenchmarkCandlesCache] = useState<
    Record<string, HourlyCandle[]>
  >({});
  const [customBenchmark, setCustomBenchmark] = useState<CustomBenchmarkSeries | null>(null);
  const [benchmarkUploadError, setBenchmarkUploadError] = useState<string | null>(null);
  const benchmarkFileInputRef = useRef<HTMLInputElement | null>(null);

  const handleBenchmarkFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseUploadedBenchmarkSeries(text, file.name);
      setCustomBenchmark(parsed);
      setBenchmarkId('CUSTOM_UPLOAD');
      setBenchmarkUploadError(null);
    } catch (err) {
      setBenchmarkUploadError(err instanceof Error ? err.message : '无法解析上传的基准文件');
    }
  };

  // Dual-group A/B sidebar comparison state (same historical market data)
  const [isDualCompareMode, setIsDualCompareMode] = useState(false);
  const [activeEditGroup, setActiveEditGroup] = useState<'A' | 'B'>('A');
  const [paramsB, setParamsB] = useState<BacktestParams>(() => createDefaultComparisonParamsB(params));

  useEffect(() => {
    setParamsB((prev) => (prev.coin === params.coin ? prev : { ...prev, coin: params.coin }));
  }, [params.coin]);

  // Historical Funding Rate Backtest Mode state (load custom time windows)
  const [activeWindowPreset, setActiveWindowPreset] = useState<HistoricalWindowPreset>('7d');
  const [historicalRangeData, setHistoricalRangeData] = useState<
    (HistoricalFundingRangeResponse & { network: HyperliquidNetwork }) | null
  >(null);
  const [isLoadingHistoricalRange, setIsLoadingHistoricalRange] = useState(false);
  const [historicalRangeError, setHistoricalRangeError] = useState<string | null>(null);
  const rangeReqIdRef = useRef(0);
  const rangeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    rangeAbortRef.current?.abort();
    rangeReqIdRef.current += 1;
    setIsLoadingHistoricalRange(false);
    setHistoricalRangeData(null);
    setActiveWindowPreset('7d');
    setHistoricalRangeError(null);
  }, [params.coin, network]);

  const fetchHistoricalRange = async (
    startMs: number,
    endMs: number,
    preset: HistoricalWindowPreset,
  ) => {
    rangeAbortRef.current?.abort();
    const controller = new AbortController();
    rangeAbortRef.current = controller;
    const reqId = ++rangeReqIdRef.current;
    const reqNetwork = network;
    setIsLoadingHistoricalRange(true);
    setHistoricalRangeError(null);
    setActiveWindowPreset(preset);
    try {
      const url = `/api/hyperliquid/historical-funding/${encodeURIComponent(params.coin)}?network=${reqNetwork}&startTime=${Math.floor(startMs)}&endTime=${Math.floor(endMs)}`;
      const res = await fetch(url, { signal: controller.signal });
      if (reqId !== rangeReqIdRef.current) return;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as HistoricalFundingRangeResponse;
      if (reqId !== rangeReqIdRef.current) return;
      if (!data.candles?.length || !data.fundingHistory?.length) {
        throw new Error('返回的历史费率样本不足');
      }
      setHistoricalRangeData({ ...data, network: reqNetwork });
    } catch (err) {
      if (reqId !== rangeReqIdRef.current || controller.signal.aborted) return;
      setHistoricalRangeError(
        err instanceof Error ? `拉取历史费率失败：${err.message}` : '拉取历史费率失败，请稍后重试',
      );
    } finally {
      if (reqId === rangeReqIdRef.current) {
        setIsLoadingHistoricalRange(false);
      }
    }
  };

  const handleLoadPresetWindow = (preset: Exclude<HistoricalWindowPreset, 'custom'>) => {
    if (preset === '7d') {
      rangeAbortRef.current?.abort();
      rangeReqIdRef.current += 1;
      setIsLoadingHistoricalRange(false);
      setHistoricalRangeData(null);
      setActiveWindowPreset('7d');
      setHistoricalRangeError(null);
      return;
    }
    const days = preset === '3d' ? 3 : preset === '14d' ? 14 : 30;
    const endMs = Date.now();
    const startMs = endMs - days * 86_400_000;
    void fetchHistoricalRange(startMs, endMs, preset);
  };

  const handleLoadCustomRange = (startMs: number, endMs: number) => {
    void fetchHistoricalRange(startMs, endMs, 'custom');
  };

  const activeRangeMatch =
    historicalRangeData &&
    historicalRangeData.coin === params.coin &&
    historicalRangeData.network === network
      ? historicalRangeData
      : null;

  const coinAssetMatch =
    assetHistory && assetHistory.coin === params.coin ? assetHistory : null;

  const effectiveCandles = useMemo(() => {
    if (activeRangeMatch) return activeRangeMatch.candles;
    return coinAssetMatch?.candles ?? [];
  }, [activeRangeMatch, coinAssetMatch]);

  const effectiveFundingHistory = useMemo(() => {
    if (activeRangeMatch) return activeRangeMatch.fundingHistory;
    return coinAssetMatch?.fundingHistory ?? [];
  }, [activeRangeMatch, coinAssetMatch]);

  const effectiveDataSource = activeRangeMatch
    ? activeRangeMatch.source
    : (coinAssetMatch?.source ?? 'snapshot_fallback');

  const benchmarkWindowStart = effectiveCandles[0]?.timestamp ?? 0;
  const benchmarkWindowEnd = effectiveCandles[effectiveCandles.length - 1]?.timestamp ?? 0;
  const benchmarkCacheKey = `${network}:${benchmarkId}:${activeRangeMatch ? `${benchmarkWindowStart}:${benchmarkWindowEnd}` : '7d'}`;

  useEffect(() => {
    if (benchmarkId !== 'BTC' && benchmarkId !== 'ETH' && benchmarkId !== 'SOL') return;
    if (benchmarkId === params.coin && effectiveCandles.length) return;
    if (benchmarkCandlesCache[benchmarkCacheKey]?.length) return;
    let cancelled = false;
    const url =
      activeRangeMatch && benchmarkWindowStart > 0 && benchmarkWindowEnd > benchmarkWindowStart
        ? `/api/hyperliquid/historical-funding/${encodeURIComponent(benchmarkId)}?network=${network}&startTime=${benchmarkWindowStart}&endTime=${benchmarkWindowEnd}`
        : `/api/hyperliquid/asset/${encodeURIComponent(benchmarkId)}?network=${network}`;
    fetch(url)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { candles?: HourlyCandle[] } | null) => {
        if (!cancelled && data && Array.isArray(data.candles) && data.candles.length >= 12) {
          setBenchmarkCandlesCache((prev) => ({ ...prev, [benchmarkCacheKey]: data.candles! }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [
    benchmarkId,
    params.coin,
    effectiveCandles.length,
    network,
    activeRangeMatch,
    benchmarkWindowStart,
    benchmarkWindowEnd,
    benchmarkCacheKey,
    benchmarkCandlesCache,
  ]);

  const editingParams = isDualCompareMode && activeEditGroup === 'B' ? paramsB : params;

  const result = useMemo(() => {
    if (effectiveCandles.length < 4 || effectiveFundingHistory.length < 4) return null;
    return runStrategyBacktest(params, effectiveCandles, effectiveFundingHistory);
  }, [params, effectiveCandles, effectiveFundingHistory]);

  const resultB = useMemo(() => {
    if (!isDualCompareMode || effectiveCandles.length < 4 || effectiveFundingHistory.length < 4) {
      return null;
    }
    return runStrategyBacktest(paramsB, effectiveCandles, effectiveFundingHistory);
  }, [isDualCompareMode, paramsB, effectiveCandles, effectiveFundingHistory]);

  const historicalFundingComparison = useMemo(() => {
    if (effectiveCandles.length < 4 || effectiveFundingHistory.length < 4) return null;
    const aligned = matchHourlyFundingToCandles(effectiveCandles, effectiveFundingHistory);
    const histRes = runStrategyBacktest(
      { ...params, fundingRateMode: 'historical_hourly' },
      effectiveCandles,
      effectiveFundingHistory,
    );
    const theoRes = runStrategyBacktest(
      { ...params, fundingRateMode: 'theoretical_estimate' },
      effectiveCandles,
      effectiveFundingHistory,
    );
    const theoAnchor = buildTheoreticalConstantFunding(
      aligned.fundingPoints,
      params.theoreticalFundingAprOverride,
    ).anchorAprPct;
    return summarizeTheoreticalVsHistorical(
      histRes,
      theoRes,
      theoAnchor,
      aligned.annualizedMeanFundingApr,
    );
  }, [params, effectiveCandles, effectiveFundingHistory]);

  const handleApplyPreset = (presetParams: BacktestParams) => {
    if (isDualCompareMode && activeEditGroup === 'B') {
      setParamsB({ ...presetParams, coin: params.coin });
      return;
    }
    onChangeParams({ ...presetParams });
    if (presetParams.coin !== params.coin) {
      onSelectCoin(presetParams.coin);
    }
  };

  const screeningRows = useMemo(() => {
    if (effectiveCandles.length < 4 || effectiveFundingHistory.length < 4) return [];
    return evaluateAllStrategiesViability(params, effectiveCandles, effectiveFundingHistory);
  }, [params, effectiveCandles, effectiveFundingHistory]);

  const editingDepthImpact = useMemo(
    () => resolveDepthImpactConfig(editingParams),
    [editingParams],
  );
  const depthImpactPreview = useMemo(
    () => previewDepthImpactCurve(editingParams),
    [editingParams],
  );
  const stressSummary = useMemo(() => {
    if (!editingParams.enableExtremeStressTest || effectiveCandles.length < 4 || effectiveFundingHistory.length < 4) return null;
    return applyExtremeMarketStress(
      effectiveCandles,
      effectiveFundingHistory,
      editingParams.extremeStressPreset ?? 'combined_black_swan',
    ).summary;
  }, [
    editingParams.enableExtremeStressTest,
    editingParams.extremeStressPreset,
    effectiveCandles,
    effectiveFundingHistory,
  ]);

  const coinOptions = useMemo(() => {
    const names = perpMarkets.slice(0, 40).map((m) => m.coin);
    if (!names.includes(params.coin)) names.unshift(params.coin);
    return names;
  }, [perpMarkets, params.coin]);

  const hedgeRatio = resolveHedgeRatio(editingParams);
  const fundingCapitalProfile = useMemo(
    () => calcFundingArbCapitalProfile(editingParams.capitalUsd, editingParams.leverage, hedgeRatio),
    [editingParams.capitalUsd, editingParams.leverage, hedgeRatio],
  );

  const quotePreview = useMemo(() => {
    const mid = assetHistory?.orderBook.midPx ?? 21.46;
    return {
      neutral: calcAvellanedaStoikovQuotes({
        midPx: mid,
        inventoryRatio: 0,
        volatility1h: 0.008,
        gamma: editingParams.inventorySkewGamma,
        baseSpreadBps: editingParams.quoteSpreadBps,
      }),
      longSkew: calcAvellanedaStoikovQuotes({
        midPx: mid,
        inventoryRatio: 0.6,
        volatility1h: 0.008,
        gamma: editingParams.inventorySkewGamma,
        baseSpreadBps: editingParams.quoteSpreadBps,
      }),
    };
  }, [assetHistory?.orderBook.midPx, editingParams.inventorySkewGamma, editingParams.quoteSpreadBps]);

  const benchmarkComparison = useMemo(() => {
    if (!result || result.points.length < 2 || benchmarkId === 'NONE') return null;
    if (benchmarkId === 'CUSTOM_UPLOAD') {
      if (!customBenchmark) return null;
      return alignBenchmarkToStrategy(
        result.points,
        params.capitalUsd,
        customBenchmark.points,
        customBenchmark.label,
      );
    }
    if (benchmarkId === 'CURRENT_SPOT') {
      if (!effectiveCandles.length) return null;
      return alignBenchmarkToStrategy(
        result.points,
        params.capitalUsd,
        candlesToBenchmarkPoints(effectiveCandles),
        `${params.coin} 现货持有 (HODL)`,
      );
    }
    const candles =
      benchmarkId === params.coin && effectiveCandles.length
        ? effectiveCandles
        : benchmarkCandlesCache[benchmarkCacheKey] ?? buildDeterministicAssetHistory(benchmarkId).candles;
    return alignBenchmarkToStrategy(
      result.points,
      params.capitalUsd,
      candlesToBenchmarkPoints(candles),
      `${benchmarkId} 现货持有 (HODL)`,
    );
  }, [
    result,
    benchmarkId,
    customBenchmark,
    effectiveCandles,
    params.coin,
    params.capitalUsd,
    benchmarkCandlesCache,
    benchmarkCacheKey,
  ]);

  const effectiveChartMode = benchmarkComparison ? chartDisplayMode : 'equity';

  const chartSvg = useMemo(() => {
    if (!result || result.points.length < 2) return null;
    const pts = result.points;
    const w = 780;
    const h = 240;
    const padX = 14;
    const padY = 18;

    const benchPts = benchmarkComparison?.points ?? null;

    if (effectiveChartMode === 'alpha' && benchPts && benchPts.length === pts.length) {
      const alphaVals = benchPts.map((b) => b.alphaExcessReturnPct);
      const minVal = Math.min(...alphaVals, -0.25);
      const maxVal = Math.max(...alphaVals, 0.25);
      const span = Math.max(maxVal - minVal, 0.1);
      const baselineY = padY + (1 - (0 - minVal) / span) * (h - padY * 2);

      const coords = pts.map((p, i) => {
        const b = benchPts[i];
        const x = padX + (i / (pts.length - 1)) * (w - padX * 2);
        const y = padY + (1 - (b.alphaExcessReturnPct - minVal) / span) * (h - padY * 2);
        return {
          x,
          y,
          p,
          benchY: null as number | null,
          benchPoint: b,
        };
      });

      const linePath = coords
        .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
        .join(' ');
      const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${baselineY.toFixed(1)} L ${coords[0].x.toFixed(1)} ${baselineY.toFixed(1)} Z`;

      return {
        mode: 'alpha' as const,
        w,
        h,
        coords,
        linePath,
        areaPath,
        benchmarkLinePath: null as string | null,
        baselineY,
        minVal,
        maxVal,
      };
    }

    const eqVals = pts.map((p) => p.equityUsd);
    const allVals = [...eqVals];
    if (benchPts && benchPts.length === pts.length) {
      allVals.push(...benchPts.map((b) => b.benchmarkEquityUsd));
    }

    const minVal = Math.min(...allVals, params.capitalUsd * 0.995);
    const maxVal = Math.max(...allVals, params.capitalUsd * 1.005);
    const span = Math.max(maxVal - minVal, 1);

    const coords = pts.map((p, i) => {
      const x = padX + (i / (pts.length - 1)) * (w - padX * 2);
      const y = padY + (1 - (p.equityUsd - minVal) / span) * (h - padY * 2);
      const benchPoint = benchPts && benchPts.length === pts.length ? benchPts[i] : null;
      const benchY = benchPoint
        ? padY + (1 - (benchPoint.benchmarkEquityUsd - minVal) / span) * (h - padY * 2)
        : null;
      return { x, y, p, benchY, benchPoint };
    });

    const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
    const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${h - padY} L ${coords[0].x.toFixed(1)} ${h - padY} Z`;
    const benchmarkLinePath =
      benchPts && benchPts.length === pts.length
        ? coords
            .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${(c.benchY ?? c.y).toFixed(1)}`)
            .join(' ')
        : null;
    const baselineY = padY + (1 - (params.capitalUsd - minVal) / span) * (h - padY * 2);

    return {
      mode: 'equity' as const,
      w,
      h,
      coords,
      linePath,
      areaPath,
      benchmarkLinePath,
      baselineY,
      minVal,
      maxVal,
    };
  }, [result, params.capitalUsd, benchmarkComparison, effectiveChartMode]);

  const activeHoverPoint =
    hoverIdx !== null && chartSvg ? chartSvg.coords[hoverIdx] : chartSvg?.coords[chartSvg.coords.length - 1];

  const updateParamA = <K extends keyof BacktestParams>(key: K, value: BacktestParams[K]) => {
    onChangeParams({ ...params, [key]: value });
  };

  const updateParamB = <K extends keyof BacktestParams>(key: K, value: BacktestParams[K]) => {
    setParamsB((prev) => ({ ...prev, [key]: value }));
  };

  const updateEditingParam = <K extends keyof BacktestParams>(key: K, value: BacktestParams[K]) => {
    if (key === 'coin') {
      onChangeParams({ ...params, coin: value as string });
      setParamsB((prev) => ({ ...prev, coin: value as string }));
      return;
    }
    if (isDualCompareMode && activeEditGroup === 'B') {
      updateParamB(key, value);
    } else {
      updateParamA(key, value);
    }
  };

  const handleToggleDualCompareMode = (nextEnabled: boolean) => {
    if (nextEnabled && !isDualCompareMode) {
      setParamsB((prev) =>
        prev.coin === params.coin ? prev : createDefaultComparisonParamsB(params),
      );
    }
    setIsDualCompareMode(nextEnabled);
    if (!nextEnabled) {
      setActiveEditGroup('A');
    }
  };

  const handleCopyAToB = () => {
    setParamsB({ ...params });
  };

  const handlePromoteBToA = () => {
    onChangeParams({ ...paramsB });
  };

  return (
    <div className="grid grid-cols-1 gap-6 items-start lg:grid-cols-[320px_1fr]">
      {/* Left Parameter Sidebar */}
      <aside className="bg-white border border-slate-200 rounded-xl p-5 space-y-5 min-w-0">
        <div className="space-y-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">策略参数配置</h2>
            <p className="mt-0.5 text-xs text-slate-500">
              基于 {effectiveCandles.length || 168}h K 线与逐小时费率回测
            </p>
          </div>

          <StrategyPresetMenu
            currentParams={editingParams}
            onApplyPreset={handleApplyPreset}
          />

          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => handleToggleDualCompareMode(false)}
              className={`py-1.5 px-2 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                !isDualCompareMode
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              单组参数配置
            </button>
            <button
              type="button"
              onClick={() => handleToggleDualCompareMode(true)}
              className={`py-1.5 px-2 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                isDualCompareMode
                  ? 'bg-white text-blue-700 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              A/B 双组对比
            </button>
          </div>

          {isDualCompareMode && (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-slate-900">
                  方案 A / B 同步速调
                </span>
                <button
                  type="button"
                  onClick={handleCopyAToB}
                  className="text-[11px] font-medium text-teal-700 hover:text-teal-800 whitespace-nowrap cursor-pointer"
                >
                  复制 A → B
                </button>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-2 pr-2 border-r border-slate-200">
                  <div className="text-[11px] font-semibold text-teal-700">方案 A (左轴)</div>
                  <div>
                    <div className="flex justify-between text-[11px] text-slate-600">
                      <label htmlFor="dual-a-lev">杠杆</label>
                      <span className="font-mono tabular-nums font-medium text-slate-900">
                        {params.leverage}x
                      </span>
                    </div>
                    <input
                      id="dual-a-lev"
                      type="range"
                      min={1}
                      max={5}
                      step={1}
                      value={params.leverage}
                      onChange={(e) => updateParamA('leverage', Number(e.target.value))}
                      className="mt-1 w-full accent-teal-600 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-slate-600">
                      <label htmlFor="dual-a-slip">滑点</label>
                      <span className="font-mono tabular-nums font-medium text-slate-900">
                        {params.slippageBps} bps
                      </span>
                    </div>
                    <input
                      id="dual-a-slip"
                      type="range"
                      min={0}
                      max={20}
                      step={0.5}
                      value={params.slippageBps}
                      onChange={(e) => updateParamA('slippageBps', Number(e.target.value))}
                      className="mt-1 w-full accent-teal-600 cursor-pointer"
                    />
                  </div>
                  <label className="flex items-center justify-between gap-1 text-[11px] text-slate-600 cursor-pointer">
                    <span>深度冲击</span>
                    <input
                      type="checkbox"
                      aria-label="方案 A 开启深度冲击"
                      checked={Boolean(params.enableDepthImpactModel)}
                      onChange={(e) => updateParamA('enableDepthImpactModel', e.target.checked)}
                      className="w-3.5 h-3.5 accent-teal-600 cursor-pointer"
                    />
                  </label>
                </div>

                <div className="space-y-2">
                  <div className="text-[11px] font-semibold text-blue-700">方案 B (右轴)</div>
                  <div>
                    <div className="flex justify-between text-[11px] text-slate-600">
                      <label htmlFor="dual-b-lev">杠杆</label>
                      <span className="font-mono tabular-nums font-medium text-slate-900">
                        {paramsB.leverage}x
                      </span>
                    </div>
                    <input
                      id="dual-b-lev"
                      type="range"
                      min={1}
                      max={5}
                      step={1}
                      value={paramsB.leverage}
                      onChange={(e) => updateParamB('leverage', Number(e.target.value))}
                      className="mt-1 w-full accent-blue-600 cursor-pointer"
                    />
                  </div>
                  <div>
                    <div className="flex justify-between text-[11px] text-slate-600">
                      <label htmlFor="dual-b-slip">滑点</label>
                      <span className="font-mono tabular-nums font-medium text-slate-900">
                        {paramsB.slippageBps} bps
                      </span>
                    </div>
                    <input
                      id="dual-b-slip"
                      type="range"
                      min={0}
                      max={20}
                      step={0.5}
                      value={paramsB.slippageBps}
                      onChange={(e) => updateParamB('slippageBps', Number(e.target.value))}
                      className="mt-1 w-full accent-blue-600 cursor-pointer"
                    />
                  </div>
                  <label className="flex items-center justify-between gap-1 text-[11px] text-slate-600 cursor-pointer">
                    <span>深度冲击</span>
                    <input
                      type="checkbox"
                      aria-label="方案 B 开启深度冲击"
                      checked={Boolean(paramsB.enableDepthImpactModel)}
                      onChange={(e) => updateParamB('enableDepthImpactModel', e.target.checked)}
                      className="w-3.5 h-3.5 accent-blue-600 cursor-pointer"
                    />
                  </label>
                </div>
              </div>

              <div className="pt-2 border-t border-slate-200">
                <div className="text-[11px] text-slate-500 mb-1.5">下方精细参数正在编辑：</div>
                <div className="grid grid-cols-2 gap-1 p-0.5 bg-slate-200/70 rounded-md">
                  <button
                    type="button"
                    onClick={() => setActiveEditGroup('A')}
                    className={`py-1 px-2 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      activeEditGroup === 'A'
                        ? 'bg-white text-teal-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    精细编辑 方案 A
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveEditGroup('B')}
                    className={`py-1 px-2 text-[11px] font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                      activeEditGroup === 'B'
                        ? 'bg-white text-blue-700 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    精细编辑 方案 B
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Strategy Tabs */}
        <div>
          <span className="block text-xs font-medium text-slate-700 mb-1.5">
            收益策略模型{isDualCompareMode ? ` (${activeEditGroup === 'B' ? '方案 B' : '方案 A'})` : ''}
          </span>
          <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
            {(['funding_arb', 'market_making', 'neutral_grid'] as StrategyType[]).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => updateEditingParam('strategy', st)}
                className={`py-1.5 px-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  editingParams.strategy === st
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {STRATEGY_LABELS[st]}
              </button>
            ))}
          </div>
        </div>

        {/* Coin & Capital */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="bt-coin" className="block text-xs font-medium text-slate-700 mb-1">
              交易标的
            </label>
            <select
              id="bt-coin"
              value={params.coin}
              onChange={(e) => {
                const nextCoin = e.target.value;
                updateEditingParam('coin', nextCoin);
                onSelectCoin(nextCoin);
              }}
              className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 font-medium focus:outline-none focus:border-teal-600"
            >
              {coinOptions.map((c) => (
                <option key={c} value={c}>
                  {c}-USD
                </option>
              ))}
            </select>
          </div>

          <div>
            <label htmlFor="bt-capital" className="block text-xs font-medium text-slate-700 mb-1">
              本金 (USDC)
            </label>
            <input
              id="bt-capital"
              type="number"
              min={500}
              max={5000000}
              step={1000}
              value={editingParams.capitalUsd}
              onChange={(e) => updateEditingParam('capitalUsd', Math.max(500, Number(e.target.value) || 500))}
              className="w-full px-2.5 py-2 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600"
            />
          </div>
        </div>

        {/* Fee Tier, Post-Only, Leverage & Friction */}
        <div className="space-y-3">
          <div>
            <label htmlFor="bt-fee-tier" className="block text-xs font-medium text-slate-700 mb-1">
              Hyperliquid 费率等级
            </label>
            <select
              id="bt-fee-tier"
              value={editingParams.feeTier}
              onChange={(e) => updateEditingParam('feeTier', e.target.value as FeeTierId)}
              className="w-full px-2.5 py-2 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-600"
            >
              {Object.values(FEE_TIERS).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div className="flex items-center justify-between pt-1">
            <label htmlFor="bt-postonly" className="text-xs font-medium text-slate-700 cursor-pointer">
              强制 Post-Only (ALO 纯挂单)
            </label>
            <input
              id="bt-postonly"
              type="checkbox"
              checked={editingParams.usePostOnly}
              onChange={(e) => updateEditingParam('usePostOnly', e.target.checked)}
              className="w-4 h-4 accent-teal-600 cursor-pointer"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-slate-700">
              <label htmlFor="bt-lev">永续杠杆倍数</label>
              <span className="font-mono tabular-nums font-medium">{editingParams.leverage}x</span>
            </div>
            <input
              id="bt-lev"
              type="range"
              min={1}
              max={5}
              step={1}
              value={editingParams.leverage}
              onChange={(e) => updateEditingParam('leverage', Number(e.target.value))}
              className="mt-1.5 w-full accent-teal-600 cursor-pointer"
            />
          </div>

          <div>
            <div className="flex justify-between text-xs text-slate-700">
              <label htmlFor="bt-slippage">基础滑点假设 (bps)</label>
              <span className="font-mono tabular-nums font-medium">{editingParams.slippageBps} bps</span>
            </div>
            <input
              id="bt-slippage"
              type="range"
              min={0}
              max={20}
              step={0.5}
              value={editingParams.slippageBps}
              onChange={(e) => updateEditingParam('slippageBps', Number(e.target.value))}
              className="mt-1.5 w-full accent-teal-600 cursor-pointer"
            />
          </div>

          {/* Collapsible Advanced Friction & Stress Controls */}
          <div className="border border-slate-200 rounded-lg overflow-hidden">
            <button
              type="button"
              aria-expanded={showAdvancedFriction}
              onClick={() => setShowAdvancedFriction((v) => !v)}
              className="w-full px-3 py-2 bg-slate-50 hover:bg-slate-100/80 flex items-center justify-between gap-2 text-xs font-medium text-slate-700 cursor-pointer"
            >
              <span className="flex items-center gap-1.5">
                <span>高级摩擦与压力测试</span>
                {(editingDepthImpact.enabled || editingParams.enableExtremeStressTest) && (
                  <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-teal-100 text-teal-800">
                    已开启
                  </span>
                )}
              </span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-500 transition-transform ${
                  showAdvancedFriction ? 'rotate-180' : ''
                }`}
              />
            </button>

            {showAdvancedFriction && (
              <div className="p-2.5 space-y-2.5 bg-white border-t border-slate-200">
                {/* Market Depth Impact Model */}
                <div
                  className={`p-3 border rounded-lg space-y-2.5 transition-colors ${
                    editingDepthImpact.enabled
                      ? 'bg-teal-50/50 border-teal-200'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
            <div className="flex items-start justify-between gap-2">
              <label htmlFor="bt-depth-impact" className="cursor-pointer">
                <span className="block text-xs font-semibold text-slate-900">市场深度冲击模型</span>
                <span className="block mt-0.5 text-[11px] text-slate-500 leading-snug">
                  模拟大资金成交时的盘口价差扩展损耗
                </span>
              </label>
              <input
                id="bt-depth-impact"
                type="checkbox"
                checked={editingDepthImpact.enabled}
                onChange={(e) => updateEditingParam('enableDepthImpactModel', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-teal-600 cursor-pointer shrink-0"
              />
            </div>

            {editingDepthImpact.enabled && (
              <div className="pt-2 border-t border-teal-200/80 space-y-2.5">
                <div>
                  <div className="flex justify-between text-[11px] text-slate-700">
                    <label htmlFor="bt-depth-ref-vol">参考交易量</label>
                    <span className="font-mono tabular-nums font-medium text-slate-900">
                      ${editingDepthImpact.refVolumeUsd.toLocaleString('en-US')}
                    </span>
                  </div>
                  <input
                    id="bt-depth-ref-vol"
                    type="range"
                    min={5000}
                    max={500000}
                    step={5000}
                    value={editingDepthImpact.refVolumeUsd}
                    onChange={(e) => updateEditingParam('depthImpactRefVolumeUsd', Number(e.target.value))}
                    className="mt-1 w-full accent-teal-600 cursor-pointer"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-slate-700">
                    <label htmlFor="bt-depth-spread-exp">预期价差扩展</label>
                    <span className="font-mono tabular-nums font-medium text-teal-800">
                      +{editingDepthImpact.spreadExpansionBps} bps
                    </span>
                  </div>
                  <input
                    id="bt-depth-spread-exp"
                    type="range"
                    min={1}
                    max={80}
                    step={1}
                    value={editingDepthImpact.spreadExpansionBps}
                    onChange={(e) =>
                      updateEditingParam('depthImpactSpreadExpansionBps', Number(e.target.value))
                    }
                    className="mt-1 w-full accent-teal-600 cursor-pointer"
                  />
                </div>

                <div>
                  <label htmlFor="bt-depth-exponent" className="block text-[11px] font-medium text-slate-700 mb-1">
                    穿透曲线形态
                  </label>
                  <select
                    id="bt-depth-exponent"
                    value={String(editingDepthImpact.exponent)}
                    onChange={(e) =>
                      updateEditingParam(
                        'depthImpactExponent',
                        Number(e.target.value) || DEFAULT_DEPTH_IMPACT.exponent,
                      )
                    }
                    className="w-full px-2 py-1.5 text-[11px] bg-white border border-teal-200 rounded-md text-slate-900 font-medium focus:outline-none focus:border-teal-600"
                  >
                    {DEPTH_IMPACT_CURVE_PRESETS.map((preset) => (
                      <option key={preset.value} value={String(preset.value)}>
                        {preset.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="pt-2 border-t border-teal-200/70 space-y-1 text-[11px] font-mono tabular-nums">
                  <div className="flex items-center justify-between gap-2 text-slate-700">
                    <span className="font-sans text-slate-600">单笔规模 / 单边损耗</span>
                    <span className="font-semibold text-slate-900">
                      ${Math.round(depthImpactPreview.estimatedOrderNotionalUsd).toLocaleString('en-US')} / $
                      {depthImpactPreview.oneWayCostUsd.toFixed(2)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Extreme Market Stress Injection Toggle */}
          <div
            className={`p-3 border rounded-lg space-y-2.5 transition-colors ${
              editingParams.enableExtremeStressTest
                ? 'bg-red-50/70 border-red-200'
                : 'bg-slate-50 border-slate-200'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <label htmlFor="bt-extreme-stress" className="cursor-pointer">
                <span className="block text-xs font-semibold text-slate-900">极端行情压力测试</span>
                <span className="block mt-0.5 text-[11px] text-slate-500 leading-snug">
                  注入滑点脉冲、低流动性窗口与极端费率跳变
                </span>
              </label>
              <input
                id="bt-extreme-stress"
                type="checkbox"
                checked={Boolean(editingParams.enableExtremeStressTest)}
                onChange={(e) => updateEditingParam('enableExtremeStressTest', e.target.checked)}
                className="mt-0.5 w-4 h-4 accent-red-600 cursor-pointer shrink-0"
              />
            </div>

            {editingParams.enableExtremeStressTest && (
              <div className="pt-2 border-t border-red-200/80 space-y-2">
                <select
                  id="bt-stress-preset"
                  aria-label="压力注入场景"
                  value={editingParams.extremeStressPreset ?? 'combined_black_swan'}
                  onChange={(e) =>
                    updateEditingParam('extremeStressPreset', e.target.value as ExtremeStressPreset)
                  }
                  className="w-full px-2 py-1.5 text-[11px] bg-white border border-red-200 rounded-md text-slate-900 font-medium focus:outline-none focus:border-red-500"
                >
                  {(Object.keys(EXTREME_STRESS_PRESETS) as ExtremeStressPreset[]).map((key) => (
                    <option key={key} value={key}>
                      {EXTREME_STRESS_PRESETS[key].label}
                    </option>
                  ))}
                </select>
                {stressSummary && (
                  <p className="text-[11px] font-mono tabular-nums text-red-800 leading-relaxed">
                    脉冲 {stressSummary.pulseCount} 次 ({stressSummary.peakSlippageMultiplier}x) · 枯竭{' '}
                    {stressSummary.lowLiquidityHours}h · {stressSummary.extremeFundingRangeApr}
                  </p>
                )}
              </div>
            )}
          </div>
              </div>
            )}
          </div>
        </div>

        {/* Strategy-specific parameters */}
        <div className="pt-4 border-t border-slate-200 space-y-3">
          {editingParams.strategy === 'funding_arb' && (
            <>
              <div>
                <div className="flex justify-between text-xs text-slate-700">
                  <label htmlFor="bt-min-apr">开仓年化费率门槛</label>
                  <span className="font-mono tabular-nums">{editingParams.minFundingAprThreshold}%</span>
                </div>
                <input
                  id="bt-min-apr"
                  type="range"
                  min={2}
                  max={40}
                  step={1}
                  value={editingParams.minFundingAprThreshold}
                  onChange={(e) => updateEditingParam('minFundingAprThreshold', Number(e.target.value))}
                  className="mt-1.5 w-full accent-teal-600 cursor-pointer"
                />
              </div>
              <div>
                <div className="flex justify-between text-xs text-slate-700">
                  <label htmlFor="bt-exit-apr">费率转冷平仓阈值</label>
                  <span className="font-mono tabular-nums">{editingParams.exitFundingAprThreshold}%</span>
                </div>
                <input
                  id="bt-exit-apr"
                  type="range"
                  min={-10}
                  max={10}
                  step={1}
                  value={editingParams.exitFundingAprThreshold}
                  onChange={(e) => updateEditingParam('exitFundingAprThreshold', Number(e.target.value))}
                  className="mt-1.5 w-full accent-teal-600 cursor-pointer"
                />
              </div>

              <div>
                <div className="flex justify-between items-center gap-2 text-xs text-slate-700">
                  <label htmlFor="bt-hedge-ratio" className="whitespace-nowrap">
                    动态对冲比率 (Hedge Ratio)
                  </label>
                  <span className="font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                    {Math.round(hedgeRatio * 100)}% ({hedgeRatio.toFixed(2)}x)
                  </span>
                </div>
                <input
                  id="bt-hedge-ratio"
                  type="range"
                  min={0.5}
                  max={1.5}
                  step={0.05}
                  value={hedgeRatio}
                  onChange={(e) => updateEditingParam('hedgeRatio', Number(e.target.value))}
                  className="mt-1.5 w-full accent-teal-600 cursor-pointer"
                />
              </div>

              <div
                aria-label="动态对冲与保证金利用率预览"
                className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] space-y-1.5 font-mono tabular-nums"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-sans font-medium text-slate-700">保证金利用率 / 净 Delta</span>
                  <span className="font-semibold text-teal-700">
                    {fundingCapitalProfile.totalMarginUtilizationPct.toFixed(1)}% ·{' '}
                    {Math.abs(fundingCapitalProfile.netDeltaPct) < 0.5
                      ? '0% 中性'
                      : `${fundingCapitalProfile.netDeltaPct > 0 ? '+' : ''}${fundingCapitalProfile.netDeltaPct.toFixed(1)}%`}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-slate-500">
                  <span className="font-sans">现货 / 永续仓位</span>
                  <span className="text-slate-700">
                    ${Math.round(fundingCapitalProfile.spotNotionalUsd).toLocaleString('en-US')} / $
                    {Math.round(fundingCapitalProfile.perpNotionalUsd).toLocaleString('en-US')}
                  </span>
                </div>
              </div>
            </>
          )}

          {editingParams.strategy === 'market_making' && (
            <>
              <div>
                <div className="flex justify-between text-xs text-slate-700">
                  <label htmlFor="bt-spread">基础半边报价点差</label>
                  <span className="font-mono tabular-nums">{editingParams.quoteSpreadBps.toFixed(1)} bps</span>
                </div>
                <input
                  id="bt-spread"
                  type="range"
                  min={1.5}
                  max={12}
                  step={0.5}
                  value={editingParams.quoteSpreadBps}
                  onChange={(e) => updateEditingParam('quoteSpreadBps', Number(e.target.value))}
                  className="mt-1.5 w-full accent-teal-600 cursor-pointer"
                />
              </div>
              <div>
                <div className="flex justify-between text-xs text-slate-700">
                  <label htmlFor="bt-gamma">库存偏斜惩罚系数 γ</label>
                  <span className="font-mono tabular-nums">{editingParams.inventorySkewGamma.toFixed(1)}</span>
                </div>
                <input
                  id="bt-gamma"
                  type="range"
                  min={0.2}
                  max={2.0}
                  step={0.1}
                  value={editingParams.inventorySkewGamma}
                  onChange={(e) => updateEditingParam('inventorySkewGamma', Number(e.target.value))}
                  className="mt-1.5 w-full accent-teal-600 cursor-pointer"
                />
              </div>
              <div>
                <div className="flex justify-between text-xs text-slate-700">
                  <label htmlFor="bt-max-inv">单边最大库存上限</label>
                  <span className="font-mono tabular-nums">{editingParams.maxInventoryPct}%</span>
                </div>
                <input
                  id="bt-max-inv"
                  type="range"
                  min={10}
                  max={60}
                  step={5}
                  value={editingParams.maxInventoryPct}
                  onChange={(e) => updateEditingParam('maxInventoryPct', Number(e.target.value))}
                  className="mt-1.5 w-full accent-teal-600 cursor-pointer"
                />
              </div>

              <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-[11px] space-y-1 font-mono tabular-nums">
                <div className="font-sans font-medium text-slate-700">AS 报价偏斜预览 (60% 多头)</div>
                <div className="flex items-center justify-between gap-2 text-slate-500">
                  <span className="font-sans">零库存</span>
                  <span>
                    ${formatPrice(quotePreview.neutral.bidPx)} / ${formatPrice(quotePreview.neutral.askPx)}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-teal-700">
                  <span className="font-sans">偏斜 {quotePreview.longSkew.skewBps} bps</span>
                  <span>
                    ${formatPrice(quotePreview.longSkew.bidPx)} / ${formatPrice(quotePreview.longSkew.askPx)}
                  </span>
                </div>
              </div>
            </>
          )}

          {editingParams.strategy === 'neutral_grid' && (
            <>
              <div>
                <div className="flex justify-between text-xs text-slate-700">
                  <label htmlFor="bt-grid-range">上下网格波动区间</label>
                  <span className="font-mono tabular-nums">±{editingParams.gridRangePct}%</span>
                </div>
                <input
                  id="bt-grid-range"
                  type="range"
                  min={3}
                  max={25}
                  step={1}
                  value={editingParams.gridRangePct}
                  onChange={(e) => updateEditingParam('gridRangePct', Number(e.target.value))}
                  className="mt-1.5 w-full accent-teal-600 cursor-pointer"
                />
              </div>
              <div>
                <div className="flex justify-between text-xs text-slate-700">
                  <label htmlFor="bt-grid-count">网格挂单档位数</label>
                  <span className="font-mono tabular-nums">{editingParams.gridCount} 格</span>
                </div>
                <input
                  id="bt-grid-count"
                  type="range"
                  min={6}
                  max={40}
                  step={2}
                  value={editingParams.gridCount}
                  onChange={(e) => updateEditingParam('gridCount', Number(e.target.value))}
                  className="mt-1.5 w-full accent-teal-600 cursor-pointer"
                />
              </div>
            </>
          )}
        </div>

        <div className="pt-2 space-y-2">
          {onDeepEvaluate && (
            <button
              type="button"
              data-testid="lab-to-deep-eval-btn"
              onClick={() =>
                onDeepEvaluate(params.coin, {
                  capitalUsd: params.capitalUsd,
                  leverage: params.leverage,
                })
              }
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-medium text-white bg-teal-600 hover:bg-teal-700 rounded-lg transition-colors cursor-pointer"
            >
              <Microscope className="w-4 h-4" />
              <span>一键深度评测 {params.coin} 并布局</span>
            </button>
          )}

          <button
            type="button"
            onClick={onGoToTrading}
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
          >
            <span>前往 {network === 'mainnet' ? 'Mainnet' : 'Testnet'} 作战台</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </aside>

      {/* Main Results Viewport */}
      <div className="space-y-6 min-w-0">
        {isLoadingAsset || !result || !assetHistory ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 space-y-4 animate-pulse">
            <div className="h-16 bg-slate-100 rounded-lg" />
            <div className="h-64 bg-slate-100 rounded-lg" />
          </div>
        ) : (
          <>
            <HistoricalFundingModePanel
              coin={params.coin}
              fundingRateMode={resolveFundingRateMode(params)}
              onChangeFundingRateMode={(mode: FundingRateMode) => {
                updateParamA('fundingRateMode', mode);
                setParamsB((prev) => ({ ...prev, fundingRateMode: mode }));
              }}
              activeWindowPreset={activeWindowPreset}
              isCustomRangeActive={Boolean(activeRangeMatch)}
              isLoadingRange={isLoadingHistoricalRange}
              rangeError={historicalRangeError}
              dataSource={effectiveDataSource}
              windowStartTime={result.points[0]?.timestamp ?? 0}
              windowEndTime={result.points[result.points.length - 1]?.timestamp ?? 0}
              hoursSimulated={result.kpis.hoursSimulated}
              matchedFundingHours={result.kpis.matchedFundingHours ?? 0}
              matchCoveragePct={result.kpis.fundingMatchCoveragePct ?? 0}
              positiveSettlements={result.kpis.positiveFundingSettlements ?? 0}
              negativeSettlements={result.kpis.negativeFundingSettlements ?? 0}
              comparison={historicalFundingComparison}
              onLoadPresetWindow={handleLoadPresetWindow}
              onLoadCustomRange={handleLoadCustomRange}
            />

            {/* Top Core Metrics Card (Always Visible) */}
            <section className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-slate-200">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    {params.coin}-USD · {STRATEGY_LABELS[params.strategy]} 回测报告 ({result.kpis.hoursSimulated}h)
                  </h2>
                  <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                    成交 {result.kpis.tradeCount} 笔 · 胜率 {result.kpis.winRatePct.toFixed(1)}% · 保证金占用{' '}
                    {result.kpis.avgMarginUtilizationPct.toFixed(1)}% / 峰 {result.kpis.peakMarginUtilizationPct.toFixed(1)}%
                    {result.kpis.breakevenDays !== null ? ` · 回本 ${result.kpis.breakevenDays} 天` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={isDualCompareMode}
                    onClick={() => {
                      handleToggleDualCompareMode(!isDualCompareMode);
                      if (!isDualCompareMode) setLabTab('overview');
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isDualCompareMode
                        ? 'border-blue-600 bg-blue-50 text-blue-800 hover:bg-blue-100'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <GitCompareArrows className="w-3.5 h-3.5" />
                    <span>{isDualCompareMode ? '关闭 A/B 对比' : 'A/B 双轴对比'}</span>
                  </button>

                  <div
                    role="tablist"
                    aria-label="回测分析视角"
                    className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200 text-xs"
                  >
                    {(
                      [
                        { id: 'overview', label: '收益与净值' },
                        { id: 'risk', label: '风控与强平' },
                        { id: 'optimize', label: '寻优与诊断' },
                      ] as Array<{ id: LabResultTab; label: string }>
                    ).map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={labTab === t.id}
                        data-testid={`lab-tab-${t.id}`}
                        onClick={() => setLabTab(t.id)}
                        className={`px-2.5 py-1 font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                          labTab === t.id
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div>
                  <p className="text-xs text-slate-500">折算年化收益率 (APY)</p>
                  <p
                    className={`mt-1 text-2xl font-semibold font-mono tabular-nums ${
                      result.kpis.annualizedApy >= 0 ? 'text-teal-700' : 'text-red-600'
                    }`}
                  >
                    {formatSignedPct(result.kpis.annualizedApy, 2)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                    {Math.max(1, Math.round(result.kpis.hoursSimulated / 24))}D 净收益{' '}
                    {formatSignedPct(result.kpis.netReturnPct, 2)}
                  </p>
                </div>

                <div>
                  <p className="text-xs text-slate-500">期末账户净值</p>
                  <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {formatUsd(result.kpis.finalEquityUsd)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                    净盈亏 {formatUsd(result.kpis.finalEquityUsd - result.kpis.initialCapitalUsd)}
                  </p>
                </div>

                <div>
                  <p className="text-xs text-slate-500">夏普比率 / 最大回撤</p>
                  <p className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900">
                    {result.kpis.sharpeRatio.toFixed(2)}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                    最大回撤 -{result.kpis.maxDrawdownPct.toFixed(2)}%
                  </p>
                </div>

                <div>
                  <p className="text-xs text-slate-500">费用与滑点净值影响</p>
                  <p
                    className={`mt-1 text-2xl font-semibold font-mono tabular-nums whitespace-nowrap ${
                      result.kpis.totalFeesUsd < 0 ? 'text-teal-700' : 'text-slate-900'
                    }`}
                  >
                    {result.kpis.totalFeesUsd < 0 ? (
                      <>
                        +{formatUsd(Math.abs(result.kpis.totalFeesUsd))}
                        <span className="ml-1 text-xs font-medium">返佣</span>
                      </>
                    ) : (
                      `-${formatUsd(result.kpis.totalFeesUsd)}`
                    )}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
                    滑点损耗 {formatUsd(result.kpis.totalSlippageUsd)}
                  </p>
                </div>
              </div>
            </section>

            {/* Tab 1: Overview — Friction Culling, A/B Compare, Equity & Funding */}
            {labTab === 'overview' && (
              <>
                {/* Real-World Friction Diagnosis & 3-Strategy Culling Table */}
            <section
              aria-label="真实撮合扣费筛选与策略剔除"
              className={`border rounded-xl p-5 space-y-4 ${
                result.kpis.viabilityStatus === 'eliminated_by_friction'
                  ? 'bg-red-50/70 border-red-200'
                  : result.kpis.viabilityStatus === 'viable'
                    ? 'bg-white border-slate-200'
                    : 'bg-amber-50/60 border-amber-200'
              }`}
            >
              <div className="flex items-start gap-2.5">
                {result.kpis.viabilityStatus === 'viable' ? (
                  <CheckCircle2 className="w-4 h-4 text-teal-600 mt-0.5 shrink-0" />
                ) : (
                  <AlertTriangle
                    className={`w-4 h-4 mt-0.5 shrink-0 ${
                      result.kpis.viabilityStatus === 'eliminated_by_friction'
                        ? 'text-red-600'
                        : 'text-amber-600'
                    }`}
                  />
                )}
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">
                    {result.kpis.viabilityStatus === 'eliminated_by_friction'
                      ? '策略扣费后亏损（理论盈利 → 费后倒挂）'
                      : result.kpis.viabilityStatus === 'viable'
                        ? '通过 Hyperliquid 扣费与滑点盈亏检验'
                        : '当前样本下扣费前原始信号已亏损'}
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-600 font-mono tabular-nums">
                    毛利 {result.kpis.grossPnlUsd >= 0 ? '+' : ''}
                    {formatUsd(result.kpis.grossPnlUsd)} · 费用与滑点{' '}
                    {result.kpis.totalFeesUsd + result.kpis.totalSlippageUsd <= 0
                      ? `+${formatUsd(Math.abs(result.kpis.totalFeesUsd + result.kpis.totalSlippageUsd))} 净返佣`
                      : `-${formatUsd(result.kpis.totalFeesUsd + result.kpis.totalSlippageUsd)}`}
                    {result.kpis.frictionDragPct !== null && result.kpis.frictionDragPct > 0
                      ? ` (侵蚀 ${result.kpis.frictionDragPct}%)`
                      : ''}
                    {' · '}净利 {result.kpis.netPnlUsd >= 0 ? '+' : ''}
                    {formatUsd(result.kpis.netPnlUsd)}
                  </p>
                </div>
              </div>

              {screeningRows.length > 0 && (
                <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] text-slate-500">
                        <th className="py-2 px-3 font-medium">同标的策略筛查</th>
                        <th className="py-2 px-3 text-right font-medium">理论毛利</th>
                        <th className="py-2 px-3 text-right font-medium">真实摩擦</th>
                        <th className="py-2 px-3 text-right font-medium">费后净利</th>
                        <th className="py-2 px-3 text-right font-medium">夏普</th>
                        <th className="py-2 px-3 text-right font-medium">结论</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {screeningRows.map((row) => {
                        const isSelected = row.strategy === params.strategy;
                        const k = row.result.kpis;
                        const friction = k.totalFeesUsd + k.totalSlippageUsd;
                        return (
                          <tr
                            key={row.strategy}
                            className={isSelected ? 'bg-teal-50/40' : 'hover:bg-slate-50/70'}
                          >
                            <td className="py-2 px-3">
                              <button
                                type="button"
                                onClick={() => updateParamA('strategy', row.strategy)}
                                className={`text-left font-medium cursor-pointer hover:underline ${
                                  isSelected ? 'text-teal-800 font-semibold' : 'text-slate-800'
                                }`}
                              >
                                {STRATEGY_LABELS[row.strategy]}
                                {isSelected ? ' (当前)' : ''}
                              </button>
                            </td>
                            <td
                              className={`py-2 px-3 text-right font-mono tabular-nums ${
                                k.grossPnlUsd >= 0 ? 'text-slate-800' : 'text-red-600'
                              }`}
                            >
                              {k.grossPnlUsd >= 0 ? '+' : ''}
                              {formatUsd(k.grossPnlUsd)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-500">
                              {friction <= 0 ? `+${formatUsd(Math.abs(friction))}` : `-${formatUsd(friction)}`}
                            </td>
                            <td
                              className={`py-2 px-3 text-right font-mono tabular-nums font-medium ${
                                k.netPnlUsd > 0 ? 'text-teal-700' : 'text-red-600'
                              }`}
                            >
                              {k.netPnlUsd >= 0 ? '+' : ''}
                              {formatUsd(k.netPnlUsd)}
                            </td>
                            <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-900">
                              {k.sharpeRatio.toFixed(2)}
                            </td>
                            <td className="py-2 px-3 text-right whitespace-nowrap">
                              <span
                                className={`font-medium ${
                                  k.viabilityStatus === 'viable'
                                    ? 'text-teal-700'
                                    : k.viabilityStatus === 'eliminated_by_friction'
                                      ? 'text-red-600'
                                      : 'text-amber-700'
                                }`}
                              >
                                {k.viabilityStatus === 'viable'
                                  ? '保留'
                                  : k.viabilityStatus === 'eliminated_by_friction'
                                    ? '扣费倒挂'
                                    : '信号亏损'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            {/* Dual-Axis A/B Backtest Comparison Chart */}
            {isDualCompareMode && result && resultB && (
              <DualAxisBacktestChart
                paramsA={params}
                paramsB={paramsB}
                resultA={result}
                resultB={resultB}
                onPromoteBToA={handlePromoteBToA}
                onCloseCompare={() => handleToggleDualCompareMode(false)}
              />
            )}

            {/* Equity Curve Chart + Benchmark Selector & Fee-Adjusted Alpha */}
            <section className="bg-white border border-slate-200 rounded-xl p-6">
              <div className="flex flex-col gap-3 mb-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">
                      净值曲线、基准对比与费后 Alpha 归因
                    </h3>
                    <p className="text-xs text-slate-500">
                      {effectiveChartMode === 'alpha' && benchmarkComparison
                        ? `相对 ${benchmarkComparison.label} 的累计费后 Alpha 超额走势`
                        : benchmarkComparison
                          ? `实线为策略净值 · 琥珀虚线为 ${benchmarkComparison.label} 同本金净值`
                          : '移动鼠标查看任意小时的净值、费率收入与回撤'}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <label htmlFor="benchmark-selector" className="text-[11px] font-medium text-slate-600">
                      对比基准
                    </label>
                    <select
                      id="benchmark-selector"
                      aria-label="对比基准选择器"
                      value={benchmarkId}
                      onChange={(e) => {
                        setBenchmarkId(e.target.value as BenchmarkPresetId);
                        setBenchmarkUploadError(null);
                      }}
                      className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:border-teal-600 cursor-pointer"
                    >
                      {BENCHMARK_PRESET_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.id === 'CURRENT_SPOT' ? `${params.coin} 现货持有 (当前标的)` : opt.label}
                        </option>
                      ))}
                      {customBenchmark && (
                        <option value="CUSTOM_UPLOAD">{customBenchmark.label}</option>
                      )}
                    </select>

                    <input
                      ref={benchmarkFileInputRef}
                      type="file"
                      accept=".csv,.json,.txt"
                      aria-label="上传自定义基准价格文件"
                      onChange={handleBenchmarkFileUpload}
                      className="hidden"
                    />
                    <button
                      type="button"
                      onClick={() => benchmarkFileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5 text-slate-500" />
                      <span>上传基准</span>
                    </button>

                    {customBenchmark && benchmarkId === 'CUSTOM_UPLOAD' && (
                      <button
                        type="button"
                        onClick={() => {
                          setCustomBenchmark(null);
                          setBenchmarkId('BTC');
                        }}
                        aria-label="清除自定义基准"
                        className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}

                    {benchmarkComparison && (
                      <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg">
                        <button
                          type="button"
                          onClick={() => setChartDisplayMode('equity')}
                          className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                            effectiveChartMode === 'equity'
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          净值对比
                        </button>
                        <button
                          type="button"
                          onClick={() => setChartDisplayMode('alpha')}
                          className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                            effectiveChartMode === 'alpha'
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Alpha 曲线
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {benchmarkUploadError && (
                  <p role="alert" className="text-xs text-red-600">
                    {benchmarkUploadError}
                  </p>
                )}

                {benchmarkComparison && (
                  <div
                    aria-label="费后 Alpha 超额收益统计"
                    className="grid grid-cols-2 sm:grid-cols-4 gap-3 px-4 py-3 bg-slate-50 border border-slate-200/80 rounded-lg text-xs"
                  >
                    <div>
                      <div className="text-[11px] text-slate-500">费后 Alpha 超额</div>
                      <div
                        className={`mt-0.5 text-sm font-semibold font-mono tabular-nums ${
                          benchmarkComparison.totalAlphaPct >= 0 ? 'text-teal-700' : 'text-red-600'
                        }`}
                      >
                        {formatSignedPct(benchmarkComparison.totalAlphaPct, 2)}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {benchmarkComparison.totalAlphaUsd >= 0 ? '+' : '-'}
                        {formatUsd(Math.abs(benchmarkComparison.totalAlphaUsd))} · 年化{' '}
                        {formatSignedPct(benchmarkComparison.annualizedAlphaPct, 1)}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] text-slate-500">策略费后净收益</div>
                      <div
                        className={`mt-0.5 text-sm font-semibold font-mono tabular-nums ${
                          benchmarkComparison.strategyNetReturnPct >= 0 ? 'text-slate-900' : 'text-red-600'
                        }`}
                      >
                        {formatSignedPct(benchmarkComparison.strategyNetReturnPct, 2)}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] text-slate-500 truncate">
                        基准持有 ({benchmarkComparison.label})
                      </div>
                      <div
                        className={`mt-0.5 text-sm font-semibold font-mono tabular-nums ${
                          benchmarkComparison.benchmarkReturnPct >= 0 ? 'text-amber-700' : 'text-slate-700'
                        }`}
                      >
                        {formatSignedPct(benchmarkComparison.benchmarkReturnPct, 2)}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        回撤 -{benchmarkComparison.benchmarkMaxDrawdownPct.toFixed(2)}%
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] text-slate-500">信息比率 / 跑赢占比</div>
                      <div className="mt-0.5 text-sm font-semibold font-mono tabular-nums text-slate-900">
                        IR {benchmarkComparison.informationRatio.toFixed(2)}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums">
                        {benchmarkComparison.alphaWinRatePct.toFixed(1)}% 小时跑赢
                      </div>
                    </div>
                  </div>
                )}

                {activeHoverPoint && (
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs font-mono tabular-nums text-slate-600">
                    <span>{formatTimeShort(activeHoverPoint.p.timestamp)}</span>
                    {activeHoverPoint.p.stressTag && (
                      <span className="text-red-700 font-semibold">
                        {activeHoverPoint.p.stressTag === 'slippage_pulse'
                          ? '滑点脉冲'
                          : activeHoverPoint.p.stressTag === 'low_liquidity'
                            ? '低流动性'
                            : '费率跳变'}
                      </span>
                    )}
                    <span className="font-semibold text-slate-900">
                      策略 {formatUsd(activeHoverPoint.p.equityUsd)}
                    </span>
                    {activeHoverPoint.benchPoint && (
                      <>
                        <span className="text-amber-700">
                          基准 {formatUsd(activeHoverPoint.benchPoint.benchmarkEquityUsd)}
                        </span>
                        <span
                          className={`font-semibold ${
                            activeHoverPoint.benchPoint.alphaExcessReturnPct >= 0
                              ? 'text-teal-700'
                              : 'text-red-600'
                          }`}
                        >
                          Alpha {formatSignedPct(activeHoverPoint.benchPoint.alphaExcessReturnPct, 2)}
                        </span>
                      </>
                    )}
                    <span className="text-teal-700">费率 {formatUsd(activeHoverPoint.p.cumFundingUsd)}</span>
                    <span className="text-red-600">回撤 -{activeHoverPoint.p.drawdownPct.toFixed(2)}%</span>
                  </div>
                )}
              </div>

              {chartSvg && (() => {
                const isPositive =
                  chartSvg.mode === 'alpha'
                    ? (benchmarkComparison?.totalAlphaPct ?? 0) >= 0
                    : result.kpis.netReturnPct >= 0;
                const strokeColor = isPositive ? '#0D9488' : '#DC2626';
                const startPt = chartSvg.coords[0]?.p;
                const endPt = chartSvg.coords[chartSvg.coords.length - 1]?.p;
                const stepWidth = chartSvg.coords.length > 1 ? (chartSvg.w - 28) / (chartSvg.coords.length - 1) : 6;
                return (
                  <>
                    <svg
                      viewBox={`0 0 ${chartSvg.w} ${chartSvg.h}`}
                      className="w-full h-60 overflow-visible"
                      role="img"
                      aria-label={
                        chartSvg.mode === 'alpha'
                          ? '策略费后 Alpha 超额收益曲线'
                          : '策略回测净值与基准对比曲线'
                      }
                      onMouseLeave={() => setHoverIdx(null)}
                    >
                      <defs>
                        <linearGradient id="eqGrad" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={strokeColor} stopOpacity="0.2" />
                          <stop offset="100%" stopColor={strokeColor} stopOpacity="0.01" />
                        </linearGradient>
                      </defs>
                      {chartSvg.coords.map((c) => {
                        if (!c.p.stressTag) return null;
                        const fill =
                          c.p.stressTag === 'slippage_pulse'
                            ? '#DC2626'
                            : c.p.stressTag === 'low_liquidity'
                              ? '#D97706'
                              : '#4F46E5';
                        const opacity = c.p.stressTag === 'slippage_pulse' ? 0.16 : 0.09;
                        return (
                          <rect
                            key={`stress-${c.p.timestamp}`}
                            x={c.x - stepWidth / 2}
                            y={14}
                            width={Math.max(stepWidth, 3)}
                            height={chartSvg.h - 28}
                            fill={fill}
                            fillOpacity={opacity}
                          />
                        );
                      })}
                      <line
                        x1="14"
                        y1={chartSvg.baselineY}
                        x2={chartSvg.w - 14}
                        y2={chartSvg.baselineY}
                        stroke="#CBD5E1"
                        strokeDasharray="4 4"
                        strokeWidth="1"
                      />
                      <path d={chartSvg.areaPath} fill="url(#eqGrad)" />
                      {chartSvg.benchmarkLinePath && (
                        <path
                          d={chartSvg.benchmarkLinePath}
                          fill="none"
                          stroke="#D97706"
                          strokeWidth="1.9"
                          strokeDasharray="6 3"
                        />
                      )}
                      <path d={chartSvg.linePath} fill="none" stroke={strokeColor} strokeWidth="2.2" />
                      {chartSvg.coords.map((c, idx) => (
                        <g key={c.p.timestamp}>
                          <rect
                            x={c.x - 3}
                            y={0}
                            width={6}
                            height={chartSvg.h}
                            fill="transparent"
                            onMouseEnter={() => setHoverIdx(idx)}
                          />
                          {hoverIdx === idx && (
                            <>
                              <line x1={c.x} y1={14} x2={c.x} y2={chartSvg.h - 14} stroke="#94A3B8" strokeWidth="1" />
                              {c.benchY !== null && (
                                <circle cx={c.x} cy={c.benchY} r="3.5" fill="#D97706" stroke="#FFFFFF" strokeWidth="1.5" />
                              )}
                              <circle cx={c.x} cy={c.y} r="4.5" fill={strokeColor} stroke="#FFFFFF" strokeWidth="2" />
                            </>
                          )}
                        </g>
                      ))}
                    </svg>
                    {startPt && endPt && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-400">
                        <span>
                          {formatTimeShort(startPt.timestamp)} · 最低{' '}
                          {chartSvg.mode === 'alpha'
                            ? formatSignedPct(chartSvg.minVal, 2)
                            : formatUsd(chartSvg.minVal)}
                        </span>
                        <span>
                          最高{' '}
                          {chartSvg.mode === 'alpha'
                            ? formatSignedPct(chartSvg.maxVal, 2)
                            : formatUsd(chartSvg.maxVal)}{' '}
                          · {formatTimeShort(endPt.timestamp)}
                        </span>
                      </div>
                    )}
                  </>
                );
              })()}

              <div className="mt-4 pt-4 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div>
                  <span className="text-slate-500">资金费率贡献</span>
                  <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-900">
                    {formatUsd(result.kpis.totalFundingUsd)}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">点差 / 网格收益</span>
                  <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-900">
                    {formatUsd(result.kpis.totalSpreadUsd)}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">手续费净支出/返佣</span>
                  <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-900">
                    {result.kpis.totalFeesUsd <= 0
                      ? `+${formatUsd(Math.abs(result.kpis.totalFeesUsd))}`
                      : `-${formatUsd(result.kpis.totalFeesUsd)}`}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500">滑点磨损</span>
                  <div className="mt-0.5 font-mono tabular-nums font-medium text-slate-900">
                    -{formatUsd(result.kpis.totalSlippageUsd)}
                  </div>
                </div>
              </div>
            </section>

                <section className="bg-white border border-slate-200 rounded-xl p-5">
                  <FundingHistoryChart
                    coin={params.coin}
                    points={result.points}
                    entryThresholdApr={params.minFundingAprThreshold}
                    exitThresholdApr={params.exitFundingAprThreshold}
                  />
                </section>
              </>
            )}

            {/* Tab 2: Risk Score, Liquidation & Daily Tail Distribution */}
            {labTab === 'risk' && (
              <>
                <StrategyRiskScorePanel
                  params={params}
                  candles={effectiveCandles}
                  kpis={result.kpis}
                  onApplyParams={onChangeParams}
                />

                <DailyPnlDistributionChart
                  coin={params.coin}
                  points={result.points}
                  initialCapitalUsd={result.kpis.initialCapitalUsd}
                />
              </>
            )}

            {/* Tab 3: Auto Optimizer, Parameter Sensitivity & AI Tuning */}
            {labTab === 'optimize' && (
              <>
                <StrategyAiAdvisor
                  params={params}
                  kpis={result.kpis}
                  onApplyParams={onChangeParams}
                />

                <AutoOptimizerPanel
                  params={params}
                  candles={effectiveCandles}
                  fundingHistory={effectiveFundingHistory}
                  onApplyParams={onChangeParams}
                />

                <SensitivityPanel
                  params={params}
                  candles={effectiveCandles}
                  fundingHistory={effectiveFundingHistory}
                  onApplyParams={onChangeParams}
                />
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
