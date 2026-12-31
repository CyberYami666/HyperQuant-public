import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, Play, RefreshCw, ShieldAlert, Square, Zap } from 'lucide-react';
import type { HyperliquidNetwork } from '../quant/types';
import type { AutoArbConfig, AutoArbLogEntry, AutoArbMode } from '../server/testnetAutoArb';

interface AutoArbStatusResponse {
  ok: boolean;
  network?: HyperliquidNetwork;
  allowMainnetTrading?: boolean;
  running: boolean;
  cycleInFlight: boolean;
  startedAt: number | null;
  lastCycleAt: number | null;
  nextCycleAt: number | null;
  cycleCount: number;
  executedCount: number;
  consecutiveErrors: number;
  inCooldown?: boolean;
  cooldownUntil?: number | null;
  stopReason: string | null;
  config: AutoArbConfig;
  lastDecision: { action: string; coin: string | null; reason: string } | null;
  opportunities?: unknown[];
  fundingPair?: unknown;
  performance?: unknown;
  openOrders?: unknown[];
  balances?: {
    perpAccountValueUsd: number;
    effectiveMarginCollateralUsd?: number;
    perpWithdrawableUsd?: number;
    spotUsdcTotal: number;
  } | null;
  logs: AutoArbLogEntry[];
  message?: string;
  error?: string;
}

interface AutoArbPublicSummary {
  ok: boolean;
  autoManaged: boolean;
  network: HyperliquidNetwork;
  running: boolean;
  cycleInFlight: boolean;
  mode: AutoArbMode;
  intervalSec: number;
  leverage: number;
  startedAt: number | null;
  lastCycleAt: number | null;
  nextCycleAt: number | null;
  cycleCount: number;
  executedCount: number;
  consecutiveErrors: number;
  maxConsecutiveErrors: number;
  inCooldown: boolean;
  cooldownUntil: number | null;
  lastDecisionAction: string | null;
  lastDecisionCoin: string | null;
}

interface TestnetAutoArbPanelProps {
  network: HyperliquidNetwork;
  allowMainnetTrading: boolean | null;
  tradingToken: string;
  serverTradingTokenConfigured: boolean | null;
  onSyncArbState?: (payload: {
    opportunities?: unknown[];
    fundingPair?: unknown;
    performance?: unknown;
    openOrders?: unknown[];
  }) => void;
  onRequestConfirm: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void> | void;
  }) => void;
}

const MODE_LABELS: Record<AutoArbMode, string> = {
  auto_alo_harvest: '自动扫描 + ALO 自动套利',
  auto_funding_pair: '自动扫描 + 双腿吃息对冲',
  scan_only: '仅自动扫描（不自动下单）',
};

const ACTION_BADGES: Record<
  AutoArbLogEntry['action'],
  { label: string; tone: string }
> = {
  quote_alo: { label: 'ALO 双边挂单', tone: 'text-teal-700 bg-teal-50 border-teal-200' },
  manage_inventory: { label: '库存止盈', tone: 'text-sky-700 bg-sky-50 border-sky-200' },
  deploy_funding_pair: { label: '双腿吃息', tone: 'text-indigo-700 bg-indigo-50 border-indigo-200' },
  scan: { label: '扫描完成', tone: 'text-slate-700 bg-slate-100 border-slate-200' },
  skip: { label: '风控跳过', tone: 'text-amber-700 bg-amber-50 border-amber-200' },
  error: { label: '执行异常', tone: 'text-red-700 bg-red-50 border-red-200' },
  lifecycle: { label: '引擎状态', tone: 'text-slate-700 bg-slate-100 border-slate-200' },
};

function formatTime(ts: number | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function TestnetAutoArbPanel({
  network,
  allowMainnetTrading,
  tradingToken,
  serverTradingTokenConfigured,
  onSyncArbState,
  onRequestConfirm,
}: TestnetAutoArbPanelProps) {
  const [mode, setMode] = useState<AutoArbMode>('auto_alo_harvest');
  const [leverage, setLeverage] = useState('4');
  const [intervalSec, setIntervalSec] = useState('25');
  const [notionalUsd, setNotionalUsd] = useState('120');
  const [maxExposureUsd, setMaxExposureUsd] = useState('1200');
  const [minNetBps, setMinNetBps] = useState('2.5');
  const [minDayVolumeUsd, setMinDayVolumeUsd] = useState(
    network === 'mainnet' ? '50000' : '20000',
  );
  const [maxErrors, setMaxErrors] = useState('3');

  const [status, setStatus] = useState<AutoArbStatusResponse | null>(null);
  const [publicSummary, setPublicSummary] = useState<AutoArbPublicSummary | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  const authHeaders = useCallback((): Record<string, string> => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (tradingToken.trim()) {
      h.Authorization = `Bearer ${tradingToken.trim()}`;
    }
    return h;
  }, [tradingToken]);

  const onSyncArbStateRef = useRef(onSyncArbState);
  onSyncArbStateRef.current = onSyncArbState;
  const networkRef = useRef(network);
  networkRef.current = network;
  const fetchAbortRef = useRef<AbortController | null>(null);
  const startRefreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort();
      if (startRefreshTimerRef.current !== null) {
        window.clearTimeout(startRefreshTimerRef.current);
      }
    };
  }, []);

  const applyStatus = useCallback((data: AutoArbStatusResponse) => {
    setStatus(data);
    if (data.running && data.config) {
      setMode(data.config.mode);
      setLeverage(String(data.config.leverage ?? 4));
      setIntervalSec(String(data.config.intervalSec));
      setNotionalUsd(String(data.config.notionalUsd));
      setMaxExposureUsd(String(data.config.maxTotalExposureUsd));
      setMinNetBps(String(data.config.minNetCaptureBps));
      setMinDayVolumeUsd(String(data.config.minDayVolumeUsd ?? 20_000));
      setMaxErrors(String(data.config.maxConsecutiveErrors ?? 3));
    }
    const sync = onSyncArbStateRef.current;
    // Compare against live networkRef so a delayed Testnet poll never overwrites Mainnet UI state.
    if (
      sync &&
      (!data.network || data.network === networkRef.current) &&
      ((Array.isArray(data.opportunities) && data.opportunities.length > 0) ||
        data.performance ||
        data.fundingPair)
    ) {
      sync({
        opportunities: data.opportunities,
        fundingPair: data.fundingPair,
        performance: data.performance,
        openOrders: data.openOrders,
      });
    }
  }, []);

  const fetchStatus = useCallback(async () => {
    if (!serverTradingTokenConfigured || !tradingToken.trim()) return;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    try {
      const res = await fetch('/api/hyperliquid/testnet-arb/auto/status', {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${tradingToken.trim()}` },
        signal: controller.signal,
      });
      if (!res.ok || controller.signal.aborted) return;
      const data = (await res.json()) as AutoArbStatusResponse;
      if (data.ok && !controller.signal.aborted) applyStatus(data);
    } catch {
      // Non-blocking poll
    }
  }, [serverTradingTokenConfigured, tradingToken, applyStatus]);

  useEffect(() => {
    if (!tradingToken.trim()) {
      setStatus(null);
      let active = true;
      const pollSummary = async () => {
        try {
          const res = await fetch('/api/hyperliquid/testnet-arb/auto/summary', {
            cache: 'no-store',
          });
          if (!res.ok || !active) return;
          const data = (await res.json()) as AutoArbPublicSummary;
          if (!active || !data.ok) return;
          setPublicSummary(data);
          if (data.running) {
            setMode(data.mode);
            setIntervalSec(String(data.intervalSec));
            setLeverage(String(data.leverage));
          }
        } catch {
          // Non-blocking poll
        }
      };
      void pollSummary();
      const timer = window.setInterval(() => void pollSummary(), 5_000);
      return () => {
        active = false;
        window.clearInterval(timer);
      };
    }
    setPublicSummary(null);
    void fetchStatus();
  }, [fetchStatus, tradingToken]);

  useEffect(() => {
    setActionError(null);
    setActionNotice(null);
    if (!status?.running && !publicSummary?.running) {
      setMinDayVolumeUsd(network === 'mainnet' ? '50000' : '20000');
    }
  }, [network, status?.running, publicSummary?.running]);

  useEffect(() => {
    if (!status?.running || !tradingToken.trim()) return;
    const timer = window.setInterval(() => {
      void fetchStatus();
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [status?.running, tradingToken, fetchStatus]);

  const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
  const effectiveMainnetAllowed =
    status?.allowMainnetTrading ?? (allowMainnetTrading === true);
  // scan_only never signs or places exchange orders, so allow it on Mainnet even when trading writes are gated.
  const mainnetBlocked = network === 'mainnet' && mode !== 'scan_only' && !effectiveMainnetAllowed;

  const buildPayload = () => ({
    network,
    mode,
    leverage: Number(leverage),
    intervalSec: Number(intervalSec),
    notionalUsd: Number(notionalUsd),
    maxTotalExposureUsd: Number(maxExposureUsd),
    minNetCaptureBps: Number(minNetBps),
    minDayVolumeUsd: Number(minDayVolumeUsd),
    maxConsecutiveErrors: Number(maxErrors),
  });

  const executeStart = async () => {
    if (!tradingToken.trim()) {
      setActionError(`请先在上方解锁栏输入 TRADING_API_TOKEN，再启动 ${netLabel} 自动扫描套利。`);
      return;
    }
    setIsBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch('/api/hyperliquid/testnet-arb/auto/start', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(buildPayload()),
      });
      const body = (await res.json().catch(() => ({}))) as AutoArbStatusResponse;
      if (!res.ok || !body.ok) {
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      applyStatus(body);
      setActionNotice(body.message || `${netLabel} 自动扫描套利引擎已启动。`);
      if (startRefreshTimerRef.current !== null) {
        window.clearTimeout(startRefreshTimerRef.current);
      }
      startRefreshTimerRef.current = window.setTimeout(() => {
        startRefreshTimerRef.current = null;
        void fetchStatus();
      }, 2500);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '启动自动套利失败');
    } finally {
      setIsBusy(false);
    }
  };

  const handleStartClick = () => {
    if (!tradingToken.trim()) {
      setActionError(`请先在上方解锁栏输入 TRADING_API_TOKEN，再启动 ${netLabel} 自动扫描套利。`);
      return;
    }
    if (mainnetBlocked) {
      setActionError('服务端未开启 ALLOW_MAINNET_TRADING=true，无法启动主网实盘自动套利（可切换为「仅自动扫描」模式）。');
      return;
    }
    if (mode === 'scan_only') {
      void executeStart();
      return;
    }
    const pairLegPreview = Math.max(25, Math.min(500, (Number(notionalUsd) || 120) * 2));
    const sizingText =
      mode === 'auto_funding_pair'
        ? `${leverage}x 杠杆 · 双腿每边 $${pairLegPreview}（总敞口上限 $${maxExposureUsd}）`
        : `${leverage}x 杠杆 · 单腿 $${notionalUsd}（总敞口上限 $${maxExposureUsd}）`;
    onRequestConfirm({
      title: `确认启动 ${netLabel} ${MODE_LABELS[mode]}？`,
      description:
        network === 'mainnet'
          ? `【主网真实资金警告】服务端将每 ${intervalSec}s 在 Hyperliquid Mainnet 使用真实资金自动挂单/止盈（${sizingText}，动态净值上限 55%×净值×杠杆，65% 保证金熔断）。`
          : `服务端将每 ${intervalSec}s 自动扫描 Hyperliquid Testnet 链上机会，并使用 Agent 钱包以 Post-Only (ALO) 自动挂单/止盈（${sizingText}，动态净值上限 55%×净值×杠杆，65% 保证金熔断）。`,
      confirmLabel: network === 'mainnet' ? '确认启动 Mainnet 实盘引擎' : '确认启动自动套利',
      danger: network === 'mainnet',
      onConfirm: executeStart,
    });
  };

  const executeStop = async (cancelOpenOrders: boolean) => {
    setIsBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch('/api/hyperliquid/testnet-arb/auto/stop', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ cancelOpenOrders }),
      });
      const body = (await res.json().catch(() => ({}))) as AutoArbStatusResponse;
      if (body.config) applyStatus(body);
      if (!res.ok || !body.ok) {
        throw new Error(body.error || body.message || `HTTP ${res.status}`);
      }
      setActionNotice(body.message || '自动引擎已停止。');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '停止自动引擎失败');
    } finally {
      setIsBusy(false);
    }
  };

  const handleStopWithCancel = () => {
    onRequestConfirm({
      title: `确认停止并撤销全部 ${runningNetLabel} 活动挂单？`,
      description: `将立即停止服务端自动引擎，并撤销 ${runningNetLabel} 账户上全部未成交挂单。`,
      confirmLabel: `确认停止并撤单 (${runningNetLabel})`,
      danger: true,
      onConfirm: () => executeStop(true),
    });
  };

  const executeSingleTick = async () => {
    if (!tradingToken.trim()) {
      setActionError('请先在上方解锁栏输入 TRADING_API_TOKEN。');
      return;
    }
    setIsBusy(true);
    setActionError(null);
    setActionNotice(null);
    try {
      const res = await fetch('/api/hyperliquid/testnet-arb/auto/tick', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(buildPayload()),
      });
      const body = (await res.json().catch(() => ({}))) as AutoArbStatusResponse;
      if (!res.ok || !body.ok) {
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      applyStatus(body);
      setActionNotice(body.message || '已完成单次自动巡检。');
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '单次执行失败');
    } finally {
      setIsBusy(false);
    }
  };

  const handleRunSingleTick = () => {
    if (mainnetBlocked) {
      setActionError('服务端未开启 ALLOW_MAINNET_TRADING=true，无法在主网执行实盘巡检下单（可切换「仅自动扫描」模式）。');
      return;
    }
    if (network === 'mainnet' && mode !== 'scan_only') {
      onRequestConfirm({
        title: `确认在 Mainnet 执行单次 ${MODE_LABELS[mode]} 巡检？`,
        description: `【主网真实资金警告】将在 Hyperliquid Mainnet 立即执行一轮扫描与策略决策（${leverage}x 杠杆 · 单腿 $${notionalUsd}）。`,
        confirmLabel: '确认执行 Mainnet 巡检',
        danger: true,
        onConfirm: executeSingleTick,
      });
      return;
    }
    void executeSingleTick();
  };

  const isUnlocked = Boolean(tradingToken.trim());
  const effectiveRunning = Boolean(status?.running ?? publicSummary?.running);
  const effectiveNetwork = status?.network ?? publicSummary?.network ?? network;
  const effectiveIntervalSec = status?.config.intervalSec ?? publicSummary?.intervalSec ?? Number(intervalSec);
  const effectiveInCooldown = Boolean(status?.inCooldown ?? publicSummary?.inCooldown);
  const effectiveCooldownUntil = status?.cooldownUntil ?? publicSummary?.cooldownUntil ?? null;
  const effectiveCycleCount = status?.cycleCount ?? publicSummary?.cycleCount ?? 0;
  const effectiveExecutedCount = status?.executedCount ?? publicSummary?.executedCount ?? 0;
  const effectiveLastCycleAt = status?.lastCycleAt ?? publicSummary?.lastCycleAt ?? null;
  const effectiveNextCycleAt = status?.nextCycleAt ?? publicSummary?.nextCycleAt ?? null;
  const effectiveConsecutiveErrors = status?.consecutiveErrors ?? publicSummary?.consecutiveErrors ?? 0;
  const effectiveMaxErrors = status?.config.maxConsecutiveErrors ?? publicSummary?.maxConsecutiveErrors ?? Number(maxErrors);
  const effectiveCycleInFlight = Boolean(status?.cycleInFlight ?? publicSummary?.cycleInFlight);
  const isRunning = effectiveRunning;
  const runningNetLabel = effectiveNetwork === 'mainnet' ? 'Mainnet' : 'Testnet';
  const crossNetworkActive = Boolean(
    (status?.network ?? publicSummary?.network) &&
      effectiveNetwork !== network &&
      (isRunning || effectiveCycleCount > 0),
  );
  const cooldownRemainSec = effectiveCooldownUntil
    ? Math.max(1, Math.ceil((effectiveCooldownUntil - Date.now()) / 1000))
    : null;

  return (
    <div
      data-testid="testnet-auto-arb-panel"
      className={`p-4 rounded-xl border space-y-3.5 ${
        isRunning
          ? effectiveNetwork === 'mainnet'
            ? 'bg-amber-50/50 border-amber-300/90'
            : effectiveInCooldown
              ? 'bg-amber-50/40 border-amber-200'
              : 'bg-teal-50/40 border-teal-300/90'
          : 'bg-slate-50/90 border-slate-200'
      }`}
    >
      {/* Header Row */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <Zap className={`w-4 h-4 shrink-0 ${isRunning ? 'text-teal-600' : 'text-slate-600'}`} />
            <h3 className="text-sm font-semibold text-slate-900">
              {netLabel} 自动扫描与自动套利引擎（服务端托管循环）
            </h3>
            <span
              data-testid="auto-arb-status-badge"
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded-full border ${
                isRunning
                  ? effectiveNetwork === 'mainnet' || effectiveInCooldown
                    ? 'bg-amber-100 text-amber-900 border-amber-300'
                    : 'bg-teal-100/80 text-teal-800 border-teal-300'
                  : 'bg-white text-slate-600 border-slate-200'
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isRunning
                    ? effectiveNetwork === 'mainnet' || effectiveInCooldown
                      ? 'bg-amber-600 animate-pulse'
                      : 'bg-teal-600 animate-pulse'
                    : 'bg-slate-400'
                }`}
              />
              <span>
                {isRunning
                  ? effectiveInCooldown && cooldownRemainSec !== null
                    ? `自动冷却中 (${runningNetLabel}) · ${cooldownRemainSec}s 后恢复`
                    : `全自动运行中 (${runningNetLabel}) · 每 ${effectiveIntervalSec}s`
                  : '待机中'}
              </span>
            </span>
          </div>
          <p className="text-[11px] text-slate-600 leading-relaxed">
            由服务端全自动托管（Testnet 启动即自动运行，异常时自动冷却并恢复），无需打开页面或人工触发；优先管理现有库存挂 ALO 止盈，空仓时自动向高净点差标的挂双边 Post-Only 报价。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isRunning ? (
            <>
              <button
                type="button"
                data-testid="auto-arb-start-btn"
                disabled={isBusy || mainnetBlocked}
                onClick={handleStartClick}
                className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                  network === 'mainnet'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-teal-700 hover:bg-teal-800'
                }`}
              >
                <Play className="w-3.5 h-3.5" />
                <span>
                  {isBusy
                    ? '启动中...'
                    : mode === 'scan_only'
                      ? `启动 ${netLabel} 自动扫描`
                      : `启动 ${netLabel} 自动套利`}
                </span>
              </button>
              <button
                type="button"
                data-testid="auto-arb-tick-btn"
                disabled={isBusy || mainnetBlocked || !isUnlocked}
                onClick={handleRunSingleTick}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Activity className="w-3.5 h-3.5" />
                <span>单次立即巡检</span>
              </button>
            </>
          ) : !isUnlocked ? (
            <span className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-teal-800 bg-white border border-teal-200 rounded-lg whitespace-nowrap">
              <RefreshCw className={`w-3.5 h-3.5 text-teal-600 ${effectiveCycleInFlight ? 'animate-spin' : ''}`} />
              <span>后台全自动托管中</span>
            </span>
          ) : (
            <>
              <button
                type="button"
                data-testid="auto-arb-stop-btn"
                disabled={isBusy}
                onClick={() => void executeStop(false)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <Square className="w-3 h-3 fill-current" />
                <span>停止 {runningNetLabel}</span>
              </button>
              <button
                type="button"
                data-testid="auto-arb-stop-cancel-btn"
                disabled={isBusy || (effectiveNetwork === 'mainnet' && !effectiveMainnetAllowed)}
                onClick={handleStopWithCancel}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>停止并撤 {runningNetLabel} 单</span>
              </button>
              <button
                type="button"
                aria-label="刷新自动套利状态"
                onClick={() => void fetchStatus()}
                className="p-2 text-slate-600 bg-white border border-slate-200 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${effectiveCycleInFlight ? 'animate-spin' : ''}`} />
              </button>
            </>
          )}
        </div>
      </div>

      {isRunning && !isUnlocked && (
        <div className="p-2.5 bg-teal-50/70 border border-teal-200 rounded-lg text-[11px] text-teal-900">
          服务端已在后台全自动运行 <strong>{runningNetLabel}</strong> 套利（无需人工点击启动或保持页面打开）。如需暂停、撤单或修改参数，请在顶部输入 TRADING_API_TOKEN 解锁控制权限。
        </div>
      )}

      {crossNetworkActive && (
        <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-950">
          注意：服务端自动引擎当前绑定在 <strong>{runningNetLabel}</strong>（而非当前浏览的 {netLabel}），下方统计与停止按钮作用于 <strong>{runningNetLabel}</strong>。
        </div>
      )}

      {/* Strategy & Guardrail Parameters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2.5 border-t border-slate-200/70">
        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-600">运行模式</span>
          <select
            data-testid="auto-arb-mode-select"
            value={mode}
            disabled={isRunning}
            onChange={(e) => setMode(e.target.value as AutoArbMode)}
            className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg text-slate-900 disabled:bg-slate-100 cursor-pointer"
          >
            <option value="auto_alo_harvest">自动扫描 + ALO 自动套利</option>
            <option value="auto_funding_pair">自动扫描 + 双腿吃息对冲</option>
            <option value="scan_only">仅自动扫描（不自动下单）</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-600">目标杠杆 (1x–5x 可控)</span>
          <select
            data-testid="auto-arb-leverage-select"
            value={leverage}
            disabled={isRunning}
            onChange={(e) => setLeverage(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 disabled:bg-slate-100 cursor-pointer"
          >
            {[1, 2, 3, 4, 5].map((lv) => (
              <option key={lv} value={String(lv)}>
                {lv}x 全仓{lv === 4 ? '（推荐平衡）' : lv === 5 ? '（可控上限）' : ''}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-600">扫描周期 (15–300s)</span>
          <input
            type="number"
            min={15}
            max={300}
            step={5}
            disabled={isRunning}
            data-testid="auto-arb-interval-input"
            value={intervalSec}
            onChange={(e) => setIntervalSec(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 disabled:bg-slate-100"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-600">单腿限额 ($15–$300)</span>
          <input
            type="number"
            min={15}
            max={300}
            step={10}
            disabled={isRunning}
            data-testid="auto-arb-notional-input"
            value={notionalUsd}
            onChange={(e) => setNotionalUsd(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 disabled:bg-slate-100"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-600">总敞口上限 ($50–$3000)</span>
          <input
            type="number"
            min={50}
            max={3000}
            step={50}
            disabled={isRunning}
            data-testid="auto-arb-exposure-input"
            value={maxExposureUsd}
            onChange={(e) => setMaxExposureUsd(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 disabled:bg-slate-100"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-600">最低净点差 (bps)</span>
          <input
            type="number"
            min={0.5}
            max={50}
            step={0.5}
            disabled={isRunning}
            data-testid="auto-arb-minbps-input"
            value={minNetBps}
            onChange={(e) => setMinNetBps(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 disabled:bg-slate-100"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-600">最低 24h 成交量</span>
          <select
            data-testid="auto-arb-minvol-select"
            value={minDayVolumeUsd}
            disabled={isRunning}
            onChange={(e) => setMinDayVolumeUsd(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 disabled:bg-slate-100 cursor-pointer"
          >
            <option value="10000">$10,000（高频宽网）</option>
            <option value="20000">$20,000（Testnet 推荐）</option>
            <option value="50000">$50,000（Mainnet / 严格）</option>
            <option value="100000">$100,000（头部主流）</option>
            <option value="250000">$250,000（高深度）</option>
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[11px] font-medium text-slate-600">连续异常熔断 (次)</span>
          <select
            data-testid="auto-arb-maxerrors-select"
            value={maxErrors}
            disabled={isRunning}
            onChange={(e) => setMaxErrors(e.target.value)}
            className="w-full px-2.5 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-lg text-slate-900 disabled:bg-slate-100 cursor-pointer"
          >
            <option value="2">2 次立即停机</option>
            <option value="3">3 次（默认稳健）</option>
            <option value="5">5 次（宽容波动）</option>
          </select>
        </label>
      </div>

      {/* Controlled-Risk Margin Budget Readout */}
      {(() => {
        const levNum = Math.max(1, Math.min(5, Number(leverage) || 4));
        const expNum = Math.max(50, Math.min(3000, Number(maxExposureUsd) || 1200));
        const estFullMarginUsd = Math.round(expNum / levNum);
        const liveEquityUsd =
          status?.balances?.effectiveMarginCollateralUsd ?? status?.balances?.perpAccountValueUsd ?? null;
        const dynamicEquityCapUsd =
          liveEquityUsd !== null && liveEquityUsd > 0 ? Math.round(liveEquityUsd * levNum * 0.55) : null;
        const effectiveCapPreview =
          dynamicEquityCapUsd !== null ? Math.min(expNum, dynamicEquityCapUsd) : expNum;
        const estUtilPct =
          liveEquityUsd !== null && liveEquityUsd > 0
            ? ((effectiveCapPreview / levNum / liveEquityUsd) * 100).toFixed(1)
            : null;
        return (
          <div
            data-testid="auto-arb-risk-budget"
            className="px-3 py-2 bg-white/80 border border-slate-200/80 rounded-lg flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600"
          >
            <span className="font-mono tabular-nums">
              满仓估算初始保证金 <strong className="text-slate-900">${estFullMarginUsd}</strong>
              {estUtilPct !== null && dynamicEquityCapUsd !== null && (
                <>
                  {' '}· 有效敞口上限 <strong className="text-teal-700">${effectiveCapPreview}</strong>（约占净值{' '}
                  <strong className="text-teal-700">{estUtilPct}%</strong>）
                </>
              )}
            </span>
            <span className="text-slate-500">
              内置 55%×净值×杠杆动态上限 · 65% 保证金熔断 · 现有持仓优先止盈
            </span>
          </div>
        );
      })()}

      {actionError && (
        <div
          role="alert"
          data-testid="auto-arb-error"
          className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700"
        >
          {actionError}
        </div>
      )}

      {actionNotice && (
        <div className="p-2.5 bg-teal-50 border border-teal-200 rounded-lg text-xs text-teal-800">
          {actionNotice}
        </div>
      )}

      {!isRunning && tradingToken.trim() && status && status.cycleCount === 0 && !actionError && (
        <div className="p-2.5 bg-white border border-slate-200 rounded-lg text-[11px] text-slate-600">
          自动引擎当前处于待机状态。点击右上角「
          {mode === 'scan_only' ? `启动 ${netLabel} 自动扫描` : `启动 ${netLabel} 自动套利`}
          」或「单次立即巡检」即可开始扫描并自动挂单（Testnet 启动后会持久化状态，服务重启自动恢复；Mainnet 始终默认待机）。
        </div>
      )}

      {/* Live Engine Telemetry & Recent Execution Log */}
      {(status || publicSummary) && (effectiveCycleCount > 0 || (status?.logs.length ?? 0) > 0 || isRunning) && (
        <div className="space-y-2.5 pt-2 border-t border-slate-200/70">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono tabular-nums">
            <div className="p-2.5 bg-white border border-slate-200 rounded-lg">
              <span className="block text-[11px] font-sans text-slate-500">已巡检 / 自动下单</span>
              <span className="font-semibold text-slate-900">
                {effectiveCycleCount} 轮 / {effectiveExecutedCount} 次
              </span>
            </div>
            <div className="p-2.5 bg-white border border-slate-200 rounded-lg">
              <span className="block text-[11px] font-sans text-slate-500">最近巡检 / 下次巡检</span>
              <span className="font-semibold text-slate-900">
                {formatTime(effectiveLastCycleAt)} / {formatTime(effectiveNextCycleAt)}
              </span>
            </div>
            <div className="p-2.5 bg-white border border-slate-200 rounded-lg">
              <span className="block text-[11px] font-sans text-slate-500">
                {status?.balances ? `${runningNetLabel} 可用保证金` : '当前最新动作'}
              </span>
              <span className="font-semibold text-slate-900">
                {status?.balances
                  ? `$${(status.balances.effectiveMarginCollateralUsd ?? status.balances.perpAccountValueUsd).toFixed(2)}`
                  : publicSummary?.lastDecisionCoin
                    ? `${publicSummary.lastDecisionCoin} · ${publicSummary.lastDecisionAction ?? '运行中'}`
                    : isRunning
                      ? '自动巡检中'
                      : '—'}
              </span>
            </div>
            <div className="p-2.5 bg-white border border-slate-200 rounded-lg">
              <span className="block text-[11px] font-sans text-slate-500">异常 / 自动冷却</span>
              <span
                className={`font-semibold ${
                  effectiveConsecutiveErrors > 0 ? 'text-amber-700' : 'text-teal-700'
                }`}
              >
                {effectiveConsecutiveErrors} / {effectiveMaxErrors}
                {effectiveInCooldown ? '（冷却中）' : ''}
              </span>
            </div>
          </div>

          {status?.lastDecision && (
            <div
              data-testid="auto-arb-last-decision"
              className="px-3 py-2 bg-white border border-slate-200 rounded-lg text-xs text-slate-700 flex flex-wrap items-center gap-2"
            >
              <span className="text-[11px] font-medium text-slate-500 shrink-0">最新决策</span>
              {status.lastDecision.coin && (
                <span className="font-mono font-semibold text-slate-900 shrink-0">
                  {status.lastDecision.coin}
                </span>
              )}
              <span className="text-slate-700">{status.lastDecision.reason}</span>
            </div>
          )}

          {status && status.logs.length > 0 && (
            <div
              data-testid="auto-arb-log-list"
              className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-100 max-h-52 overflow-y-auto"
            >
              {status.logs.slice(0, 12).map((entry) => {
                const badge = ACTION_BADGES[entry.action] ?? ACTION_BADGES.lifecycle;
                return (
                  <div
                    key={entry.id}
                    className="px-3 py-2 flex flex-col sm:flex-row sm:items-start justify-between gap-1.5 text-xs"
                  >
                    <div className="space-y-0.5 min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono tabular-nums text-[11px] text-slate-400">
                          {formatTime(entry.timestamp)}
                        </span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-500">
                          #{entry.cycle}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 text-[10px] font-medium rounded border ${badge.tone}`}
                        >
                          {badge.label}
                        </span>
                        {entry.coin && (
                          <span className="font-mono font-semibold text-slate-900">
                            {entry.coin}
                          </span>
                        )}
                      </div>
                      <p className="text-slate-700 leading-snug">{entry.summary}</p>
                      {entry.detail && (
                        <p className="text-[11px] font-mono tabular-nums text-slate-500">
                          {entry.detail}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
