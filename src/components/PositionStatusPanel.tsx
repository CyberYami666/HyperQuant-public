import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  MARGIN_BREAKER_PCT,
  MARGIN_WARN_PCT,
  evaluateLaunchPositionAudit,
  type AuditVerdict,
  type HealthSnapshotForAudit,
  type PositionNetwork,
  type PositionSnapshotResponse,
} from '../quant/positionStatus';
import { formatPrice, formatUsd } from './format';

type PositionDetailTab = 'positions' | 'delta' | 'orders' | 'spot';

interface PositionStatusPanelProps {
  network?: PositionNetwork;
  tradingToken?: string;
  refreshNonce?: number;
  onWatchAddressChange?: (address: string) => void;
  onAuditSummaryChange?: (
    summary: {
      overallStatus: 'ready' | 'caution' | 'blocked';
      openPositionsCount: number;
      marginUtilizationPct: number;
    } | null,
  ) => void;
}

function formatSignedUsd(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '—';
  const sign = value > 0 ? '+' : value < 0 ? '-' : '';
  return `${sign}${formatUsd(Math.abs(value), decimals)}`;
}

function formatClock(ts: number): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function renderAuditStatusLabel(verdict: AuditVerdict) {
  if (verdict === 'pass') {
    return (
      <span className="inline-flex items-center gap-1 text-teal-700 font-medium whitespace-nowrap">
        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
        <span>通过</span>
      </span>
    );
  }
  if (verdict === 'warn') {
    return (
      <span className="inline-flex items-center gap-1 text-amber-700 font-medium whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>待复核</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-red-700 font-semibold whitespace-nowrap">
      <XCircle className="w-3.5 h-3.5 shrink-0" />
      <span>阻断</span>
    </span>
  );
}

export function PositionStatusPanel({
  network = 'testnet',
  tradingToken = '',
  refreshNonce = 0,
  onWatchAddressChange,
  onAuditSummaryChange,
}: PositionStatusPanelProps) {
  const [watchInput, setWatchInput] = useState('');
  const [appliedWatchAddress, setAppliedWatchAddress] = useState('');
  const [watchInputError, setWatchInputError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [detailTab, setDetailTab] = useState<PositionDetailTab>('positions');

  const [liveSnapshot, setLiveSnapshot] = useState<PositionSnapshotResponse | null>(null);
  const [healthSnapshot, setHealthSnapshot] = useState<
    (HealthSnapshotForAudit & { tradingTokenConfigured?: boolean; hlMainAddressMasked?: string | null }) | null
  >(null);
  const [isLoading, setIsLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [authGuidance, setAuthGuidance] = useState<string | null>(null);
  const reqIdRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);

  const fetchPositionAndHealth = useCallback(
    async (
      targetNetwork: PositionNetwork,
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
        const healthRes = await fetch('/api/health', {
          cache: 'no-store',
          signal: controller.signal,
        }).catch(() => null);
        if (reqId !== reqIdRef.current) return;
        let parsedHealth:
          | (HealthSnapshotForAudit & {
              tradingTokenConfigured?: boolean;
              hlMainAddressMasked?: string | null;
            })
          | null = null;
        if (healthRes && healthRes.ok) {
          parsedHealth = (await healthRes.json().catch(() => null)) as
            | (HealthSnapshotForAudit & {
                tradingTokenConfigured?: boolean;
                hlMainAddressMasked?: string | null;
              })
            | null;
          if (reqId !== reqIdRef.current) return;
          if (parsedHealth) setHealthSnapshot(parsedHealth);
        }

        // Public watch-address lookups work without any token; server-configured account
        // lookups require both server TRADING_API_TOKEN and a user-supplied Bearer token.
        if (!watchAddr) {
          if (parsedHealth && parsedHealth.tradingTokenConfigured === false) {
            setLiveSnapshot(null);
            setAuthGuidance(
              '服务端尚未配置 TRADING_API_TOKEN，默认已暂停读取服务端绑定账户。请先在环境变量中配置 TRADING_API_TOKEN，或在上方输入任意 0x... 钱包地址只读查询。',
            );
            return;
          }
          if (!trimmedToken && parsedHealth?.hlMainConfigured) {
            setLiveSnapshot(null);
            const masked = parsedHealth.hlMainAddressMasked ? `（${parsedHealth.hlMainAddressMasked}）` : '';
            const netName = targetNetwork === 'mainnet' ? 'Mainnet' : 'Testnet';
            setAuthGuidance(
              `服务端已配置账户${masked}。输入 TRADING_API_TOKEN 解锁即可读取 ${netName} 实时链上余额与持仓。`,
            );
            return;
          }
        }

        const params = new URLSearchParams({ network: targetNetwork });
        if (watchAddr) params.set('address', watchAddr);
        if (forceRefresh) params.set('refresh', '1');

        const posRes = await fetch(`/api/hyperliquid/positions?${params.toString()}`, {
          cache: 'no-store',
          headers: trimmedToken ? { Authorization: `Bearer ${trimmedToken}` } : undefined,
          signal: controller.signal,
        });
        if (reqId !== reqIdRef.current) return;

        const posBody = await posRes.json().catch(() => null);
        if (reqId !== reqIdRef.current) return;
        if (!posRes.ok) {
          throw new Error((posBody as { error?: string } | null)?.error || `HTTP ${posRes.status}`);
        }
        setLiveSnapshot(posBody as PositionSnapshotResponse);
      } catch (err) {
        if (reqId !== reqIdRef.current || controller.signal.aborted) return;
        setLiveSnapshot(null);
        setFetchError(err instanceof Error ? err.message : '实时仓位状态拉取失败');
      } finally {
        if (reqId === reqIdRef.current) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  // Immediately clear stale snapshot when switching network or watch address so Testnet positions never show under Mainnet.
  useEffect(() => {
    setLiveSnapshot(null);
  }, [network, appliedWatchAddress]);

  useEffect(() => {
    onWatchAddressChange?.(appliedWatchAddress);
  }, [appliedWatchAddress, onWatchAddressChange]);

  useEffect(() => {
    void fetchPositionAndHealth(network, appliedWatchAddress, tradingToken, refreshNonce > 0);
    return () => {
      abortRef.current?.abort();
    };
  }, [network, appliedWatchAddress, tradingToken, refreshNonce, fetchPositionAndHealth]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      void fetchPositionAndHealth(network, appliedWatchAddress, tradingToken, false);
      // 30s keeps a single tab well inside the server's upstream weight budget.
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [autoRefresh, network, appliedWatchAddress, tradingToken, fetchPositionAndHealth]);

  const activeSnapshot = liveSnapshot;

  const auditSummary = useMemo(
    () => evaluateLaunchPositionAudit(activeSnapshot, healthSnapshot),
    [activeSnapshot, healthSnapshot],
  );

  useEffect(() => {
    if (!onAuditSummaryChange) return;
    if (!activeSnapshot) {
      onAuditSummaryChange(null);
      return;
    }
    onAuditSummaryChange({
      overallStatus: auditSummary.overallStatus,
      openPositionsCount: activeSnapshot.riskSummary.openPositionsCount,
      marginUtilizationPct: activeSnapshot.riskSummary.marginUtilizationPct,
    });
  }, [activeSnapshot, auditSummary.overallStatus, onAuditSummaryChange]);

  const handleApplyWatchAddress = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = watchInput.trim();
    if (!trimmed) {
      setWatchInputError(null);
      setAppliedWatchAddress('');
      return;
    }
    if (!/^0x[a-fA-F0-9]{40}$/.test(trimmed)) {
      setWatchInputError('请输入 0x 开头的 42 位标准以太坊钱包地址（仅用于只读查询）。');
      return;
    }
    setWatchInputError(null);
    setAppliedWatchAddress(trimmed);
  };

  const risk = activeSnapshot?.riskSummary;
  const isAwaitingTokenUnlock =
    !appliedWatchAddress && !activeSnapshot && Boolean(authGuidance);
  const marginBarPct = Math.min(100, Math.max(0, risk?.marginUtilizationPct ?? 0));

  const breakerTone = isAwaitingTokenUnlock
    ? 'text-slate-500'
    : risk?.circuitBreakerStatus === 'tripped'
      ? 'text-red-700'
      : risk?.circuitBreakerStatus === 'warning'
        ? 'text-amber-700'
        : 'text-teal-700';

  const breakerLabel = isAwaitingTokenUnlock
    ? '待解锁'
    : risk?.circuitBreakerStatus === 'tripped'
      ? '已触发熔断'
      : risk?.circuitBreakerStatus === 'warning'
        ? '预警观察'
        : '正常';

  return (
    <section
      aria-label="实时仓位状态与上线风控审查"
      data-testid="position-status-panel"
      className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5"
    >
      {/* Header & Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
            <h2 className="text-base font-semibold text-slate-900">
              实时仓位、Delta 对冲与风控体检
            </h2>
            {activeSnapshot && (
              <span className="font-mono tabular-nums text-slate-500">
                {activeSnapshot.configured
                  ? `· ${activeSnapshot.addressMasked} (${activeSnapshot.latencyMs}ms · ${formatClock(activeSnapshot.checkedAt)})`
                  : '· 未绑定地址'}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500">
            直连 Hyperliquid {network === 'mainnet' ? 'Mainnet' : 'Testnet'}：永续强平距离、65% 保证金红线与现货-永续 Delta 对账
          </p>
        </div>

        {/* Action Controls (Network controlled globally in TopBar) */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="toggle-auto-refresh-positions"
            aria-pressed={autoRefresh}
            onClick={() => setAutoRefresh((v) => !v)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              autoRefresh
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {autoRefresh ? '30s 轮询中' : '30s 自动轮询'}
          </button>

          <button
            type="button"
            data-testid="refresh-positions-btn"
            disabled={isLoading}
            onClick={() => void fetchPositionAndHealth(network, appliedWatchAddress, tradingToken, true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>刷新仓位</span>
          </button>
        </div>
      </div>

      {/* Read-Only Watch Address Bar */}
      <form
        onSubmit={handleApplyWatchAddress}
        className="flex flex-col sm:flex-row sm:items-center gap-2 pt-3 border-t border-slate-100"
      >
        <label htmlFor="watch-address-input" className="text-xs font-medium text-slate-600 whitespace-nowrap shrink-0">
          只读观察地址（选填）
        </label>
        <div className="flex-1 flex flex-col sm:flex-row gap-2">
          <input
            id="watch-address-input"
            data-testid="watch-address-input"
            type="text"
            value={watchInput}
            onChange={(e) => {
              setWatchInput(e.target.value);
              if (watchInputError) setWatchInputError(null);
            }}
            placeholder="留空读取已解锁的 HL_MAIN_ADDRESS，或输入任意 0x... 地址只读观察"
            className="flex-1 px-3 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-teal-600"
          />
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="submit"
              data-testid="apply-watch-address-btn"
              className="px-3 py-1.5 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
            >
              查询地址
            </button>
            {appliedWatchAddress && (
              <button
                type="button"
                onClick={() => {
                  setWatchInput('');
                  setAppliedWatchAddress('');
                  setWatchInputError(null);
                }}
                className="px-2.5 py-1.5 text-xs text-slate-500 hover:text-slate-900 whitespace-nowrap cursor-pointer"
              >
                恢复默认
              </button>
            )}
          </div>
        </div>
      </form>

      {watchInputError && (
        <p role="alert" data-testid="watch-address-error" className="text-xs text-red-700">
          {watchInputError}
        </p>
      )}

      {(authGuidance || (fetchError && !appliedWatchAddress && healthSnapshot?.tradingTokenConfigured)) && (
        <div
          data-testid="position-auth-guidance"
          className={`px-3.5 py-2.5 rounded-lg border text-xs ${
            fetchError
              ? 'bg-red-50/70 border-red-200 text-red-900'
              : 'bg-teal-50/45 border-teal-200/80 text-slate-700'
          }`}
        >
          {fetchError
            ? `真实账户连接失败：${fetchError}`
            : `${authGuidance}（请在顶部作战台填入 TRADING_API_TOKEN 一次解锁全页，或在上方输入只读地址查询）`}
        </div>
      )}

      {fetchError && (Boolean(appliedWatchAddress) || !healthSnapshot?.tradingTokenConfigured) && (
        <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
          {fetchError}
        </div>
      )}

      {/* Explicit Unconfigured / Misconfigured Banner */}
      {activeSnapshot && !activeSnapshot.configured && (
        <div
          data-testid="position-unconfigured-notice"
          className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-lg text-xs text-amber-950 flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <span>
            {activeSnapshot.error ||
              '尚未读取到有效主钱包地址：请在服务端 .env 配置 HL_MAIN_ADDRESS，或在上方输入 0x... 只读观察地址。'}
          </span>
        </div>
      )}

      {/* 4-Column Equity & Margin Circuit-Breaker Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-slate-200">
        <div>
          <p className="text-xs text-slate-500">账户总净值（Perp + Spot）</p>
          <p
            data-testid="pos-total-equity"
            className="mt-1 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-slate-900"
          >
            {isAwaitingTokenUnlock || (isLoading && !activeSnapshot)
              ? '—'
              : formatUsd(risk?.totalEquityUsd ?? 0)}
          </p>
          <p className="mt-0.5 text-xs font-mono tabular-nums text-slate-500">
            {isAwaitingTokenUnlock
              ? '输入令牌解锁后读取实时余额'
              : activeSnapshot?.isUnifiedAccount
                ? `统一账户 · Perp 已分配 ${formatUsd(risk?.perpAccountValueUsd ?? 0)} · Spot 共享 ${formatUsd(risk?.spotTotalValueUsd ?? 0)}`
                : `Perp ${formatUsd(risk?.perpAccountValueUsd ?? 0)} · Spot ${formatUsd(risk?.spotTotalValueUsd ?? 0)}`}
          </p>
        </div>

        <div>
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-slate-500 truncate">保证金占用率</p>
            <span
              data-testid="pos-breaker-status"
              className={`text-xs font-semibold whitespace-nowrap shrink-0 ${breakerTone}`}
            >
              {breakerLabel}
            </span>
          </div>
          <p
            data-testid="pos-margin-util"
            className="mt-1 text-xl sm:text-2xl font-semibold font-mono tabular-nums text-slate-900"
          >
            {isAwaitingTokenUnlock ? '—' : `${(risk?.marginUtilizationPct ?? 0).toFixed(1)}%`}
          </p>
          <div className="mt-1.5 relative w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className={`h-full transition-all duration-300 ${
                (risk?.marginUtilizationPct ?? 0) >= MARGIN_BREAKER_PCT
                  ? 'bg-red-600'
                  : (risk?.marginUtilizationPct ?? 0) >= MARGIN_WARN_PCT
                    ? 'bg-amber-500'
                    : 'bg-teal-600'
              }`}
              style={{ width: `${isAwaitingTokenUnlock ? 0 : marginBarPct}%` }}
            />
            <span
              aria-hidden="true"
              title="65% 熔断线"
              className="absolute top-0 bottom-0 w-0.5 bg-red-600/80"
              style={{ left: `${MARGIN_BREAKER_PCT}%` }}
            />
          </div>
          <p className="mt-1 text-[11px] font-mono tabular-nums text-slate-500">
            {isAwaitingTokenUnlock
              ? '65% 熔断线 · 解锁后实时计算'
              : `65% 熔断线 · 已用 ${formatUsd(risk?.perpMarginUsedUsd ?? 0, 0)}`}
          </p>
        </div>

        <div>
          <p className="text-xs text-slate-500">未实现盈亏 / 开仓累计资金费</p>
          <p
            data-testid="pos-unrealized-pnl"
            className={`mt-1 text-2xl font-semibold font-mono tabular-nums ${
              isAwaitingTokenUnlock
                ? 'text-slate-400'
                : (risk?.totalUnrealizedPnlUsd ?? 0) >= 0
                  ? 'text-teal-700'
                  : 'text-red-600'
            }`}
          >
            {isAwaitingTokenUnlock ? '—' : formatSignedUsd(risk?.totalUnrealizedPnlUsd ?? 0)}
          </p>
          <p className="mt-0.5 text-xs font-mono tabular-nums text-slate-500">
            {isAwaitingTokenUnlock ? (
              '解锁后读取实时浮盈与资金费'
            ) : (
              <>
                资金费净收{' '}
                <span
                  className={
                    (risk?.totalCumFundingSinceOpenUsd ?? 0) >= 0 ? 'text-teal-700' : 'text-red-600'
                  }
                >
                  {formatSignedUsd(risk?.totalCumFundingSinceOpenUsd ?? 0)}
                </span>
              </>
            )}
          </p>
        </div>

        <div>
          <p className="text-xs text-slate-500">持仓敞口 / 有效杠杆</p>
          <p
            data-testid="pos-active-summary"
            className="mt-1 text-2xl font-semibold font-mono tabular-nums text-slate-900"
          >
            {isAwaitingTokenUnlock
              ? '—'
              : `${risk?.openPositionsCount ?? 0} 仓 · ${(risk?.effectiveLeverage ?? 0).toFixed(2)}x`}
          </p>
          <p className="mt-0.5 text-xs font-mono tabular-nums text-slate-500">
            {isAwaitingTokenUnlock
              ? '解锁后显示活跃持仓与挂单数'
              : `名义 ${formatUsd(risk?.totalNotionalUsd ?? 0, 0)} · 净 Delta ${formatSignedUsd(risk?.netExposureUsd ?? 0, 0)} · 挂单 ${risk?.openOrdersCount ?? 0}`}
          </p>
        </div>
      </div>

      {/* Sub-Tabs for High-Density Position & Hedge Data Grids */}
      <div className="pt-4 border-t border-slate-200 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label="仓位明细分类"
            className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg"
          >
            {(
              [
                {
                  id: 'positions',
                  label: `永续持仓 (${activeSnapshot?.positions.length ?? 0})`,
                },
                {
                  id: 'delta',
                  label: `期现 Delta 对冲 (${activeSnapshot?.deltaHedges.length ?? 0})`,
                },
                {
                  id: 'orders',
                  label: `活动挂单 (${activeSnapshot?.openOrders.length ?? 0})`,
                },
                {
                  id: 'spot',
                  label: `现货余额 (${activeSnapshot?.spotBalances.length ?? 0})`,
                },
              ] as Array<{ id: PositionDetailTab; label: string }>
            ).map((tab) => {
              const active = detailTab === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  type="button"
                  data-testid={`pos-tab-${tab.id}`}
                  aria-selected={active}
                  onClick={() => setDetailTab(tab.id)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {risk && (
            <p className={`text-xs ${breakerTone}`}>{risk.circuitBreakerReason}</p>
          )}
        </div>

        {/* Loading Skeleton */}
        {isLoading && !activeSnapshot ? (
          <div className="space-y-2 py-4" aria-label="加载仓位数据中">
            <div className="h-9 bg-slate-100 rounded" />
            <div className="h-9 bg-slate-100 rounded" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            {detailTab === 'positions' && (
              <table className="w-full text-left border-collapse text-xs" data-testid="positions-table">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2.5 pr-4 font-medium whitespace-nowrap">合约标的</th>
                    <th className="py-2.5 pr-4 font-medium whitespace-nowrap">方向 / 杠杆</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">持仓数量 / 名义</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">开仓价 / 标记价</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">预估强平价 / 缓冲</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">未实现盈亏 / ROE</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">开仓累计费率</th>
                    <th className="py-2.5 font-medium whitespace-nowrap">风控状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!activeSnapshot || activeSnapshot.positions.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-500">
                        {isAwaitingTokenUnlock
                          ? '请先在上方输入 TRADING_API_TOKEN 解锁实时账户，或粘贴任意 0x 只读观察地址查看链上持仓。'
                          : `当前 ${network === 'mainnet' ? 'Mainnet' : 'Testnet'} 账户无活跃永续持仓（空仓状态，强平风险为 0）。`}
                      </td>
                    </tr>
                  ) : (
                    activeSnapshot.positions.map((pos) => (
                      <tr key={pos.coin} data-testid={`pos-row-${pos.coin}`} className="hover:bg-slate-50/70">
                        <td className="py-3 pr-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {pos.coin}-USD
                        </td>
                        <td className="py-3 pr-4 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              pos.side === 'long' ? 'text-teal-700' : 'text-red-600'
                            }`}
                          >
                            {pos.side === 'long' ? '做多' : '做空'}
                          </span>
                          <span className="text-slate-400 mx-1.5">·</span>
                          <span className="font-mono tabular-nums text-slate-700">
                            {pos.leverageValue}x {pos.leverageType === 'cross' ? '全仓' : '逐仓'}
                          </span>
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="text-slate-900 font-medium">{pos.absSize}</div>
                          <div className="text-[11px] text-slate-500">{formatUsd(pos.positionValueUsd)}</div>
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="text-slate-900">${formatPrice(pos.entryPx)}</div>
                          <div className="text-[11px] text-slate-500">${formatPrice(pos.markPx)}</div>
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums whitespace-nowrap">
                          <div className="text-slate-900">
                            {pos.liquidationPx !== null ? `$${formatPrice(pos.liquidationPx)}` : '无强平价'}
                          </div>
                          <div
                            className={`text-[11px] ${
                              pos.liqDistancePct !== null && pos.liqDistancePct < 15
                                ? 'text-red-600 font-semibold'
                                : 'text-slate-500'
                            }`}
                          >
                            {pos.liqDistancePct !== null ? `距离 ${pos.liqDistancePct.toFixed(1)}%` : '缓冲充裕'}
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums whitespace-nowrap">
                          <div
                            className={`font-semibold ${
                              pos.unrealizedPnlUsd >= 0 ? 'text-teal-700' : 'text-red-600'
                            }`}
                          >
                            {formatSignedUsd(pos.unrealizedPnlUsd)}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {pos.returnOnEquityPct >= 0 ? '+' : ''}
                            {pos.returnOnEquityPct.toFixed(2)}%
                          </div>
                        </td>
                        <td
                          className={`py-3 pr-4 text-right font-mono tabular-nums whitespace-nowrap font-medium ${
                            pos.cumFundingSinceOpenUsd >= 0 ? 'text-teal-700' : 'text-red-600'
                          }`}
                        >
                          {formatSignedUsd(pos.cumFundingSinceOpenUsd)}
                        </td>
                        <td className="py-3 whitespace-nowrap">
                          <span
                            className={
                              pos.riskLevel === 'critical'
                                ? 'text-red-700 font-semibold'
                                : pos.riskLevel === 'warn'
                                  ? 'text-amber-700 font-medium'
                                  : 'text-teal-700'
                            }
                          >
                            {pos.riskLevel === 'critical'
                              ? '高危强平'
                              : pos.riskLevel === 'warn'
                                ? '预警观察'
                                : '安全'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {detailTab === 'delta' && (
              <table className="w-full text-left border-collapse text-xs" data-testid="delta-hedge-table">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2.5 pr-4 font-medium whitespace-nowrap">标的</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">现货多头数量</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">永续头寸数量</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">净 Delta 数量</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">净敞口价值 (USD)</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">对冲偏移率</th>
                    <th className="py-2.5 font-medium whitespace-nowrap">Delta 校核结论</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!activeSnapshot || activeSnapshot.deltaHedges.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        {isAwaitingTokenUnlock
                          ? '请先在顶部鉴权栏输入 TRADING_API_TOKEN 解锁服务端账户，或输入只读观察地址查询。'
                          : '当前无非稳定币现货或永续持仓敞口。'}
                      </td>
                    </tr>
                  ) : (
                    activeSnapshot.deltaHedges.map((row) => (
                      <tr key={row.coin} data-testid={`delta-row-${row.coin}`} className="hover:bg-slate-50/70">
                        <td className="py-3 pr-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {row.coin}
                          {row.spotCoin && row.spotCoin !== row.coin && (
                            <span className="text-slate-400 font-normal ml-1">({row.spotCoin})</span>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {row.spotQty > 0 ? `+${row.spotQty}` : '0'}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {row.perpQty > 0 ? `+${row.perpQty}` : row.perpQty}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-900 font-medium whitespace-nowrap">
                          {row.netDeltaQty > 0 ? `+${row.netDeltaQty}` : row.netDeltaQty}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                          {formatSignedUsd(row.netDeltaUsd)}
                        </td>
                        <td
                          className={`py-3 pr-4 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                            row.hedgeStatus === 'hedged'
                              ? 'text-teal-700'
                              : row.hedgeStatus === 'drift_warn'
                                ? 'text-amber-700'
                                : 'text-red-600'
                          }`}
                        >
                          {row.hedgeDriftPct.toFixed(2)}%
                        </td>
                        <td className="py-3 whitespace-nowrap text-slate-700">{row.statusLabel}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {detailTab === 'orders' && (
              <table className="w-full text-left border-collapse text-xs" data-testid="open-orders-table">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2.5 pr-4 font-medium whitespace-nowrap">合约</th>
                    <th className="py-2.5 pr-4 font-medium whitespace-nowrap">方向 / 属性</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">委托限价</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">数量</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">名义价值</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">订单 ID</th>
                    <th className="py-2.5 font-medium text-right whitespace-nowrap">挂单时间</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!activeSnapshot || activeSnapshot.openOrders.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-500">
                        {isAwaitingTokenUnlock
                          ? '请先在顶部鉴权栏输入 TRADING_API_TOKEN 解锁服务端账户，或输入只读观察地址查询。'
                          : '当前无活动挂单（零残留委托）。'}
                      </td>
                    </tr>
                  ) : (
                    activeSnapshot.openOrders.map((ord) => (
                      <tr key={ord.oid} className="hover:bg-slate-50/70">
                        <td className="py-3 pr-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {ord.coin}-USD
                        </td>
                        <td className="py-3 pr-4 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              ord.side === 'buy' ? 'text-teal-700' : 'text-red-600'
                            }`}
                          >
                            {ord.side === 'buy' ? '买入' : '卖出'}
                          </span>
                          {ord.reduceOnly && (
                            <span className="text-slate-500 ml-1.5">· Reduce-Only</span>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                          ${formatPrice(ord.limitPx)}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {ord.sz}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                          {formatUsd(ord.notionalUsd)}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          #{ord.oid}
                        </td>
                        <td className="py-3 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {formatClock(ord.timestamp)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}

            {detailTab === 'spot' && (
              <table className="w-full text-left border-collapse text-xs" data-testid="spot-balances-table">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2.5 pr-4 font-medium whitespace-nowrap">现货资产</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">总余额</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">可用余额</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">冻结中</th>
                    <th className="py-2.5 pr-4 font-medium text-right whitespace-nowrap">参考市价</th>
                    <th className="py-2.5 font-medium text-right whitespace-nowrap">估值 (USD)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {!activeSnapshot || activeSnapshot.spotBalances.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        {isAwaitingTokenUnlock
                          ? '请先在顶部鉴权栏输入 TRADING_API_TOKEN 解锁服务端账户，或输入只读观察地址查询。'
                          : '当前无现货资产余额。'}
                      </td>
                    </tr>
                  ) : (
                    activeSnapshot.spotBalances.map((sb) => (
                      <tr key={sb.coin} className="hover:bg-slate-50/70">
                        <td className="py-3 pr-4 font-mono font-semibold text-slate-900 whitespace-nowrap">
                          {sb.coin}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                          {sb.total}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          {sb.available}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {sb.hold}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                          ${formatPrice(sb.priceUsd)}
                        </td>
                        <td className="py-3 text-right font-mono tabular-nums font-medium text-slate-900 whitespace-nowrap">
                          {formatUsd(sb.valueUsd)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      {/* Automated 6-Point Pre-Launch Readiness Audit Matrix */}
      <div
        data-testid="launch-audit-matrix"
        className="pt-5 border-t border-slate-200 space-y-3"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {auditSummary.overallStatus === 'ready' ? (
              <ShieldCheck className="w-4 h-4 text-teal-600 shrink-0" />
            ) : (
              <ShieldAlert
                className={`w-4 h-4 shrink-0 ${
                  auditSummary.overallStatus === 'blocked' ? 'text-red-600' : 'text-amber-600'
                }`}
              />
            )}
            <h3 className="text-sm font-semibold text-slate-900">上线前自动化审查分析（6 项实时门禁）</h3>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono tabular-nums">
            <span className="text-teal-700">通过 {auditSummary.passCount}</span>
            <span className="text-slate-300">/</span>
            <span className="text-amber-700">待复核 {auditSummary.warnCount}</span>
            <span className="text-slate-300">/</span>
            <span className="text-red-700 font-semibold">阻断 {auditSummary.failCount}</span>
          </div>
        </div>

        <p
          data-testid="launch-audit-headline"
          className={`text-xs font-medium ${
            auditSummary.overallStatus === 'ready'
              ? 'text-teal-800'
              : auditSummary.overallStatus === 'blocked'
                ? 'text-red-700'
                : 'text-amber-800'
          }`}
        >
          {auditSummary.headline}
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 pr-4 font-medium whitespace-nowrap">审查项</th>
                <th className="py-2 pr-4 font-medium whitespace-nowrap">结论</th>
                <th className="py-2 pr-4 font-medium whitespace-nowrap">实时观测值</th>
                <th className="py-2 font-medium">分析与放行建议</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {auditSummary.items.map((item) => (
                <tr key={item.id} data-testid={`audit-row-${item.id}`} className="hover:bg-slate-50/70">
                  <td className="py-2.5 pr-4 font-medium text-slate-900 whitespace-nowrap">
                    {item.title}
                  </td>
                  <td className="py-2.5 pr-4 whitespace-nowrap">
                    {renderAuditStatusLabel(item.verdict)}
                  </td>
                  <td className="py-2.5 pr-4 font-mono tabular-nums text-slate-700 whitespace-nowrap">
                    {item.metricText}
                  </td>
                  <td className="py-2.5 text-slate-600 leading-relaxed min-w-[260px]">
                    <span>{item.detail}</span>
                    {item.verdict !== 'pass' && (
                      <span className="block text-[11px] text-slate-500 mt-0.5">
                        建议：{item.actionHint}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
