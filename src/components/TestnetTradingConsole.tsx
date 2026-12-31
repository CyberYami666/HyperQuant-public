import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bell,
  ChevronDown,
  Clock,
  Microscope,
  Radar,
  Rocket,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { DeepEvaluationReport } from '../quant/deepEvaluation';
import type { BacktestParams, HyperliquidNetwork } from '../quant/types';
import { AccountPerformanceHistoryPanel } from './AccountPerformanceHistoryPanel';
import { DeepEvalModalCard } from './DeepEvalModalCard';
import { PositionStatusPanel } from './PositionStatusPanel';
import { RiskAndNotifyPanel } from './RiskAndNotifyPanel';
import { TestnetAutoArbPanel } from './TestnetAutoArbPanel';

interface TestnetTradingConsoleProps {
  network: HyperliquidNetwork;
  onChangeNetwork: (network: HyperliquidNetwork) => void;
  tradingToken: string;
  onChangeTradingToken: (token: string) => void;
  initialEvalRequest?: { coin: string; capitalUsd?: number; leverage?: number } | null;
  onClearInitialEvalRequest?: () => void;
  onAdoptBacktestParams: (params: BacktestParams) => void;
}

interface ArbOpportunityItem {
  coin: string;
  strategyKind: string;
  strategyLabel: string;
  executable: boolean;
  spotArbViable: boolean;
  spotArbReason: string;
  markPx: number;
  oraclePx: number;
  bookSpreadBps: number;
  oracleBasisBps: number;
  fundingAprPct: number;
  dayNtlVlmUsd: number;
  quoteBidPx: string;
  quoteAskPx: string;
  quoteSz: string;
  quoteNotionalUsd: number;
  grossCaptureBps: number;
  netCaptureAfterMakerFeesBps: number;
  expectedProfitPerCycleUsd: number;
  biasDirection: 'short_skew' | 'neutral';
  rationale: string;
}

interface ArbPerformanceData {
  totalRealizedPnlUsd: number;
  totalFeesUsd: number;
  netRealizedUsd: number;
  totalFundingUsd: number;
  fillsCount: number;
  openOrdersCount: number;
  openPositionsCount: number;
  totalUnrealizedPnlUsd: number;
  positions: Array<{
    coin: string;
    szi: number;
    entryPx: number;
    unrealizedPnlUsd: number;
    positionValueUsd: number;
  }>;
  recentFills: Array<{
    coin: string;
    side: string;
    px: number;
    sz: number;
    closedPnlUsd: number;
    feeUsd: number;
    time: number;
  }>;
}

interface ArbFundingPairData {
  shortLeg: {
    coin: string;
    fundingAprPct: number;
    fundingHourlyBps: number;
    oracleBasisBps: number;
    aloEntryPx: string;
    sizeStr: string;
    notionalUsd: number;
  };
  longLeg: {
    coin: string;
    fundingAprPct: number;
    fundingHourlyBps: number;
    oracleBasisBps: number;
    aloEntryPx: string;
    sizeStr: string;
    notionalUsd: number;
  };
  totalNotionalUsd: number;
  combinedFundingHourlyBps: number;
  combinedFundingAprPct: number;
  expectedHourlyFundingUsd: number;
  expectedDailyFundingUsd: number;
  combinedBasisConvergenceBps: number;
  breakEvenHours: number;
  rationale: string;
}

export function TestnetTradingConsole({
  network,
  onChangeNetwork,
  tradingToken,
  onChangeTradingToken,
  initialEvalRequest,
  onClearInitialEvalRequest,
  onAdoptBacktestParams,
}: TestnetTradingConsoleProps) {
  const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
  const networkRef = useRef<HyperliquidNetwork>(network);
  networkRef.current = network;
  const scanReqIdRef = useRef(0);
  const evalReqIdRef = useRef(0);
  const probeReqIdRef = useRef(0);
  const [authRefreshTick, setAuthRefreshTick] = useState(0);
  const [positionRefreshNonce, setPositionRefreshNonce] = useState(0);
  const [notifRefreshNonce, setNotifRefreshNonce] = useState(0);
  const [sharedWatchAddress, setSharedWatchAddress] = useState('');
  const [tokenInputDraft, setTokenInputDraft] = useState<string>(tradingToken);
  const [accountAuthError, setAccountAuthError] = useState<string | null>(null);
  const [isConnectingAccount, setIsConnectingAccount] = useState(false);
  const [serverTradingTokenConfigured, setServerTradingTokenConfigured] = useState<boolean | null>(
    null,
  );
  const [serverWebhookConfigured, setServerWebhookConfigured] = useState<boolean | null>(null);
  const [allowMainnetTrading, setAllowMainnetTrading] = useState<boolean | null>(null);
  const [auditSummary, setAuditSummary] = useState<{
    overallStatus: 'ready' | 'caution' | 'blocked';
    openPositionsCount: number;
    marginUtilizationPct: number;
  } | null>(null);
  const [deepEvalReport, setDeepEvalReport] = useState<DeepEvaluationReport | null>(null);
  const [isEvaluatingCoin, setIsEvaluatingCoin] = useState<string | null>(null);
  const [evalError, setEvalError] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => Promise<void> | void;
  } | null>(null);

  // Live Probe State
  const [probeCoin, setProbeCoin] = useState<string>('ETH');
  const [isProbingTestnet, setIsProbingTestnet] = useState(false);
  const [probeError, setProbeError] = useState<string | null>(null);
  const [probeResult, setProbeResult] = useState<{
    latencyMs: number;
    market: {
      coin: string;
      perpFound: boolean;
      assetIndex: number | null;
      szDecimals: number | null;
      maxLeverage: number | null;
      markPx: number;
      spreadBps: number;
      fundingAprPct: number;
      dayNtlVlmUsd: number;
      spotPairDisplay: string | null;
      spotApiName: string | null;
      spotAssetId: number | null;
      spotBookOk: boolean;
      samplePerpLimitPx: string | null;
      sampleOrderSz: string | null;
      status: 'ready' | 'perp_only_or_spot_illiquid' | 'unavailable';
      diagnostics: string[];
    };
  } | null>(null);

  // Account & Signed Smoke Test State
  const [accountSnapshot, setAccountSnapshot] = useState<{
    configured: boolean;
    network?: HyperliquidNetwork;
    mainAddressMasked: string | null;
    agentAddressMasked: string | null;
    agentAuthorized: boolean | null;
    mainnetRole?: string | null;
    userAbstraction?: 'unifiedAccount' | 'portfolioMargin' | 'disabled' | 'default' | null;
    effectiveMarginUsd?: number;
    perpAccountValueUsd: number;
    perpWithdrawableUsd: number;
    spotUsdcTotal: number;
    openOrdersCount: number;
    checkedAt?: number;
    bridgeDiagnostics?: {
      mainnetRole: string;
      mainnetActivated: boolean;
      totalRejectedUsdc: number;
      rejections: Array<{
        time: number;
        block: number;
        hash: string;
        bridgeKind: 'spot_bridge' | 'perp_core_deposit';
        amountUsdc: number;
        error: string;
      }>;
      headline: string;
      recoveryAdvice: string;
    } | null;
    recentLedgerEvents?: Array<{
      time: number;
      type: string;
      amountUsd: number | null;
      summary: string;
    }>;
    error?: string;
  } | null>(null);
  const [isRunningSmoke, setIsRunningSmoke] = useState(false);
  const [smokeError, setSmokeError] = useState<string | null>(null);
  const [smokeResult, setSmokeResult] = useState<{
    ok: boolean;
    network?: HyperliquidNetwork;
    coin: string;
    assetIndex: number;
    latencyMs: number;
    mainAddressMasked: string;
    agentAddressMasked: string;
    agentAuthorized: boolean;
    accountBefore: {
      perpAccountValueUsd: number;
      perpWithdrawableUsd: number;
      spotUsdcTotal: number;
      openOrdersCount: number;
    };
    leverageCheck: { attempted: boolean; ok: boolean; message: string };
    orderStep: {
      side: string;
      tif: string;
      limitPx: string;
      sz: string;
      notionalUsd: number;
      status: string;
      oid: number | null;
      verifiedInOpenOrders: boolean;
      cancelConfirmed: boolean;
      remainingOpenOrders: number;
      message: string;
    };
    scheduleCancelCheck: { supported: boolean; message: string };
  } | null>(null);

  // Live Arbitrage Scanner & Execution State
  const [arbOpportunities, setArbOpportunities] = useState<ArbOpportunityItem[]>([]);
  const [arbFundingPair, setArbFundingPair] = useState<ArbFundingPairData | null>(null);
  const [arbPerformance, setArbPerformance] = useState<ArbPerformanceData | null>(null);
  const [arbOpenOrders, setArbOpenOrders] = useState<
    Array<{ coin: string; oid: number; side: string; limitPx: string; sz: string }>
  >([]);
  const [isScanningArb, setIsScanningArb] = useState(false);
  const [isExecutingArbCoin, setIsExecutingArbCoin] = useState<string | null>(null);
  const [isDeployingPair, setIsDeployingPair] = useState(false);
  const [isFlatteningArb, setIsFlatteningArb] = useState(false);
  const [arbError, setArbError] = useState<string | null>(null);
  const [arbNotice, setArbNotice] = useState<string | null>(null);
  const [orderNotionalUsd, setOrderNotionalUsd] = useState<number>(100);
  const [orderLeverage, setOrderLeverage] = useState<number>(4);
  const orderNotionalRef = useRef<number>(orderNotionalUsd);
  orderNotionalRef.current = orderNotionalUsd;
  const [showEngineeringTools, setShowEngineeringTools] = useState(false);

  // Fail closed on Mainnet until /api/health explicitly confirms ALLOW_MAINNET_TRADING=true.
  const mainnetWritesBlocked = network === 'mainnet' && allowMainnetTrading !== true;

  const bumpPostTradeRefresh = useCallback(() => {
    setPositionRefreshNonce((n) => n + 1);
    setNotifRefreshNonce((n) => n + 1);
  }, []);

  const tradingFetch = (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (tradingToken) headers.set('Authorization', `Bearer ${tradingToken}`);
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    return fetch(url, { ...init, headers });
  };

  const refreshArbScan = async (notionalOverride?: number) => {
    if (!tradingToken.trim()) {
      setArbError('请先在顶部输入 TRADING_API_TOKEN 解锁账户后再扫描套利机会。');
      return;
    }
    const notional = notionalOverride ?? orderNotionalUsd;
    const pairLeg = Math.max(50, notional);
    const reqNetwork = network;
    const reqId = ++scanReqIdRef.current;
    setIsScanningArb(true);
    setArbError(null);
    try {
      const res = await tradingFetch(
        `/api/hyperliquid/testnet-arb/scan?network=${reqNetwork}&notionalUsd=${notional}&pairLegNotionalUsd=${pairLeg}&refresh=1`,
        { cache: 'no-store' },
      );
      const body = await res.json().catch(() => ({}));
      if (reqId !== scanReqIdRef.current || networkRef.current !== reqNetwork) return;
      if (!res.ok || !body.ok) {
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
      }
      setArbOpportunities(Array.isArray(body.opportunities) ? body.opportunities : []);
      setArbFundingPair(body.fundingPair ?? null);
      setArbPerformance(body.performance ?? null);
      setArbOpenOrders(Array.isArray(body.openOrders) ? body.openOrders : []);
    } catch (err) {
      if (reqId !== scanReqIdRef.current || networkRef.current !== reqNetwork) return;
      setArbError(err instanceof Error ? err.message : `${netLabel} 套利机会扫描失败`);
    } finally {
      if (reqId === scanReqIdRef.current) {
        setIsScanningArb(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    fetch('/api/health', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            tradingTokenConfigured?: boolean;
            allowMainnetTrading?: boolean;
            webhookConfigured?: boolean;
          } | null,
        ) => {
          if (active && data) {
            setServerTradingTokenConfigured(Boolean(data.tradingTokenConfigured));
            setServerWebhookConfigured(Boolean(data.webhookConfigured));
            setAllowMainnetTrading(Boolean(data.allowMainnetTrading));
          }
        },
      )
      .catch(() => {
        if (active) {
          setServerTradingTokenConfigured(false);
          setServerWebhookConfigured(false);
          setAllowMainnetTrading(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    setTokenInputDraft(tradingToken);
  }, [tradingToken]);

  // Clear network-scoped snapshots whenever the active network switches and invalidate in-flight requests.
  useEffect(() => {
    scanReqIdRef.current += 1;
    evalReqIdRef.current += 1;
    probeReqIdRef.current += 1;
    setIsScanningArb(false);
    setIsEvaluatingCoin(null);
    setIsProbingTestnet(false);
    setAuditSummary(null);
    setAccountSnapshot(null);
    setProbeResult(null);
    setProbeError(null);
    setSmokeResult(null);
    setSmokeError(null);
    setArbOpportunities([]);
    setArbFundingPair(null);
    setArbPerformance(null);
    setArbOpenOrders([]);
    setArbError(null);
    setArbNotice(null);
    setDeepEvalReport(null);
    setEvalError(null);
  }, [network]);

  const handleRunDeepEval = useCallback(
    async (coin: string, opts?: { capitalUsd?: number; leverage?: number }) => {
      const targetCoin = coin.trim().toUpperCase() || 'ETH';
      const reqNetwork = network;
      const reqId = ++evalReqIdRef.current;
      const capital = opts?.capitalUsd ?? 25_000;
      const leverage = opts?.leverage ?? 2;
      setIsEvaluatingCoin(targetCoin);
      setEvalError(null);
      try {
        const res = await fetch(
          `/api/hyperliquid/deep-eval/${encodeURIComponent(targetCoin)}?network=${reqNetwork}&capitalUsd=${capital}&leverage=${leverage}`,
          { cache: 'no-store' },
        );
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          report?: DeepEvaluationReport;
          error?: string;
        };
        if (reqId !== evalReqIdRef.current || networkRef.current !== reqNetwork) return;
        if (!res.ok || !body.ok || !body.report) {
          throw new Error(body.error || `HTTP ${res.status}`);
        }
        setDeepEvalReport(body.report);
      } catch (err) {
        if (reqId !== evalReqIdRef.current || networkRef.current !== reqNetwork) return;
        setEvalError(err instanceof Error ? err.message : `${targetCoin} 深度评测失败`);
      } finally {
        if (reqId === evalReqIdRef.current) {
          setIsEvaluatingCoin(null);
        }
      }
    },
    [network],
  );

  useEffect(() => {
    if (!initialEvalRequest) return;
    setProbeCoin(initialEvalRequest.coin);
    void handleRunDeepEval(initialEvalRequest.coin, {
      capitalUsd: initialEvalRequest.capitalUsd,
      leverage: initialEvalRequest.leverage,
    });
    onClearInitialEvalRequest?.();
  }, [initialEvalRequest, handleRunDeepEval, onClearInitialEvalRequest]);

  useEffect(() => {
    if (!serverTradingTokenConfigured || !tradingToken.trim()) {
      setAccountAuthError(null);
      setAccountSnapshot(null);
      setArbOpportunities([]);
      setArbFundingPair(null);
      setArbPerformance(null);
      setArbOpenOrders([]);
      return;
    }
    let active = true;
    const reqNetwork = network;
    setIsConnectingAccount(true);
    setAccountAuthError(null);
    const authHeaders = { Authorization: `Bearer ${tradingToken.trim()}` };
    fetch(`/api/hyperliquid/testnet-account?network=${reqNetwork}`, {
      cache: 'no-store',
      headers: authHeaders,
    })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!active || networkRef.current !== reqNetwork) return;
        if (!res.ok) {
          setAccountSnapshot(null);
          setAccountAuthError(
            (body as { error?: string } | null)?.error || `${netLabel} 鉴权失败（HTTP ${res.status}）`,
          );
          return;
        }
        if (body) setAccountSnapshot(body);
      })
      .catch(() => {
        if (active && networkRef.current === reqNetwork) {
          setAccountAuthError(`连接 ${netLabel} 账户接口超时，请稍后重试。`);
        }
      })
      .finally(() => {
        if (active) setIsConnectingAccount(false);
      });
    const notional = orderNotionalRef.current;
    const pairLeg = Math.max(50, notional);
    fetch(
      `/api/hyperliquid/testnet-arb/scan?network=${reqNetwork}&notionalUsd=${notional}&pairLegNotionalUsd=${pairLeg}`,
      {
        cache: 'no-store',
        headers: authHeaders,
      },
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (active && networkRef.current === reqNetwork && body?.ok) {
          setArbOpportunities(Array.isArray(body.opportunities) ? body.opportunities : []);
          setArbFundingPair(body.fundingPair ?? null);
          setArbPerformance(body.performance ?? null);
          setArbOpenOrders(Array.isArray(body.openOrders) ? body.openOrders : []);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [serverTradingTokenConfigured, tradingToken, network, netLabel, authRefreshTick]);

  useEffect(() => {
    if (!pendingConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPendingConfirm(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingConfirm]);

  const handleRunProbe = async () => {
    const reqNetwork = network;
    const reqId = ++probeReqIdRef.current;
    setIsProbingTestnet(true);
    setProbeError(null);
    try {
      const res = await fetch(
        `/api/hyperliquid/testnet-probe?network=${reqNetwork}&coin=${encodeURIComponent(probeCoin)}`,
        { cache: 'no-store' },
      );
      if (reqId !== probeReqIdRef.current || networkRef.current !== reqNetwork) return;
      if (!res.ok) {
        const errBody = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || `HTTP ${res.status}`);
      }
      const data = await res.json();
      if (reqId !== probeReqIdRef.current || networkRef.current !== reqNetwork) return;
      setProbeResult(data);
    } catch (err) {
      if (reqId !== probeReqIdRef.current || networkRef.current !== reqNetwork) return;
      setProbeError(err instanceof Error ? err.message : `${netLabel} 实时探测失败`);
    } finally {
      if (reqId === probeReqIdRef.current) {
        setIsProbingTestnet(false);
      }
    }
  };

  const executeSmoke = async () => {
    const reqNetwork = network;
    setIsRunningSmoke(true);
    setSmokeError(null);
    try {
      const res = await tradingFetch('/api/hyperliquid/testnet-smoke', {
        method: 'POST',
        body: JSON.stringify({ network: reqNetwork, coin: probeCoin }),
      });
      const body = await res.json().catch(() => ({}));
      if (networkRef.current !== reqNetwork) return;
      if (!res.ok) {
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
      }
      if ((body as { ok?: boolean }).ok === false) {
        const msg =
          (body as { error?: string }).error ||
          (body as { orderStep?: { message?: string } }).orderStep?.message ||
          '冒烟验证未通过（订单未成功挂出或撤单未确认）';
        throw new Error(msg);
      }
      setSmokeResult(body);
      bumpPostTradeRefresh();
      tradingFetch(`/api/hyperliquid/testnet-account?network=${reqNetwork}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((acct) => {
          if (acct && networkRef.current === reqNetwork) setAccountSnapshot(acct);
        })
        .catch(() => {});
    } catch (err) {
      if (networkRef.current !== reqNetwork) return;
      setSmokeError(err instanceof Error ? err.message : `${netLabel} 签名挂撤单验证失败`);
    } finally {
      setIsRunningSmoke(false);
    }
  };

  const handleRunSmoke = () => {
    if (!tradingToken.trim()) {
      setSmokeError('请先在顶部鉴权栏输入 TRADING_API_TOKEN 解锁账户。');
      return;
    }
    setPendingConfirm({
      title: `确认执行 ${probeCoin} ${netLabel} 签名挂撤单验证？`,
      description:
        network === 'mainnet'
          ? '【主网真实资金警告】将使用服务端 Agent 私钥在 Hyperliquid Mainnet 提交一笔真实限价测试单并立即撤单。'
          : '将使用服务端 Agent 私钥在 Hyperliquid Testnet 提交一笔安全测试单并立即撤单。',
      confirmLabel: network === 'mainnet' ? '确认执行 Mainnet 验证' : '确认执行验证',
      danger: network === 'mainnet',
      onConfirm: executeSmoke,
    });
  };

  const executeArb = async (coin: string) => {
    const reqNetwork = network;
    setIsExecutingArbCoin(coin);
    setArbError(null);
    setArbNotice(null);
    try {
      const res = await tradingFetch('/api/hyperliquid/testnet-arb/execute', {
        method: 'POST',
        body: JSON.stringify({
          network: reqNetwork,
          coin,
          notionalUsd: orderNotionalUsd,
          leverage: orderLeverage,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (networkRef.current !== reqNetwork) return;
      if (body.performance) setArbPerformance(body.performance);
      if (Array.isArray(body.openOrders)) setArbOpenOrders(body.openOrders);
      bumpPostTradeRefresh();
      if (!res.ok) {
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
      }
      if ((body as { ok?: boolean }).ok === false) {
        const rejected = (body as { placedOids?: Array<{ side: string; status: string }> }).placedOids
          ?.map((o) => `${o.side}:${o.status}`)
          .join('；');
        throw new Error(rejected ? `双腿均未成交或被拒：${rejected}` : '套利下单失败（服务端返回 ok=false）');
      }
      setArbNotice((body as { message?: string }).message || `${coin}-USD 已在 ${netLabel} 提交双向 ALO 挂单`);
      tradingFetch(`/api/hyperliquid/testnet-account?network=${reqNetwork}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((acct) => {
          if (acct && networkRef.current === reqNetwork) setAccountSnapshot(acct);
        })
        .catch(() => {});
    } catch (err) {
      if (networkRef.current !== reqNetwork) return;
      setArbError(err instanceof Error ? err.message : `${netLabel} 套利下单失败`);
    } finally {
      setIsExecutingArbCoin(null);
    }
  };

  const handleExecuteArb = (coin: string) => {
    if (!tradingToken.trim()) {
      setArbError('请先在顶部鉴权栏输入 TRADING_API_TOKEN 解锁账户。');
      return;
    }
    setPendingConfirm({
      title: `确认在 ${netLabel} 提交 ${coin}-USD 双向 ALO 挂单？`,
      description:
        network === 'mainnet'
          ? `【主网真实资金警告】将在 Hyperliquid Mainnet 对 ${coin}-USD 以 ${orderLeverage}x 杠杆提交每边约 $${orderNotionalUsd} 名义价值的真实纯挂单（Post-Only ALO）。`
          : `将在 Hyperliquid Testnet 对 ${coin}-USD 以 ${orderLeverage}x 杠杆提交每边约 $${orderNotionalUsd} 名义价值的纯挂单（Post-Only ALO）。`,
      confirmLabel: network === 'mainnet' ? '确认 Mainnet 挂单' : '确认提交挂单',
      danger: network === 'mainnet',
      onConfirm: () => executeArb(coin),
    });
  };

  const executeFlattenArb = async () => {
    const reqNetwork = network;
    setIsFlatteningArb(true);
    setArbError(null);
    setArbNotice(null);
    try {
      const res = await tradingFetch('/api/hyperliquid/testnet-arb/flatten', {
        method: 'POST',
        body: JSON.stringify({ network: reqNetwork }),
      });
      const body = await res.json().catch(() => ({}));
      if (networkRef.current !== reqNetwork) return;
      if (body.performance) setArbPerformance(body.performance);
      if (Array.isArray(body.openOrders)) setArbOpenOrders(body.openOrders);
      bumpPostTradeRefresh();
      tradingFetch(`/api/hyperliquid/testnet-account?network=${reqNetwork}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((acct) => {
          if (acct && networkRef.current === reqNetwork) setAccountSnapshot(acct);
        })
        .catch(() => {});
      if (!res.ok) {
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
      }
      // Critical safety check: never show green success banner when flatten returned ok=false (partial/unconfirmed close).
      if ((body as { ok?: boolean }).ok === false) {
        throw new Error(
          (body as { message?: string }).message || '撤单或平仓未完全确认，请立即人工核对账户！',
        );
      }
      setArbNotice((body as { message?: string }).message || '已撤清全部挂单并平仓');
    } catch (err) {
      if (networkRef.current !== reqNetwork) return;
      setArbError(err instanceof Error ? err.message : '一键撤单平仓失败');
    } finally {
      setIsFlatteningArb(false);
    }
  };

  const handleFlattenArb = () => {
    if (!tradingToken.trim()) {
      setArbError('请先在顶部鉴权栏输入 TRADING_API_TOKEN 解锁账户后再执行撤单平仓。');
      return;
    }
    setPendingConfirm({
      title: `确认一键撤清 ${netLabel} 全部挂单并市价平仓？`,
      description: `将立即撤销 ${netLabel} 全部未成交挂单，并对当前全部永续持仓提交 reduceOnly 市价平仓。`,
      confirmLabel: '确认撤单并平仓',
      danger: true,
      onConfirm: executeFlattenArb,
    });
  };

  const pairLegNotionalUsd = Math.max(50, orderNotionalUsd);

  const executeDeployFundingPair = async (entryMode: 'alo' | 'ioc' = 'ioc') => {
    const reqNetwork = network;
    setIsDeployingPair(true);
    setArbError(null);
    setArbNotice(null);
    try {
      const res = await tradingFetch('/api/hyperliquid/testnet-arb/pair-deploy', {
        method: 'POST',
        body: JSON.stringify({
          network: reqNetwork,
          legNotionalUsd: pairLegNotionalUsd,
          leverage: orderLeverage,
          entryMode,
        }),
      });
      const body = await res.json().catch(() => ({}));
      if (networkRef.current !== reqNetwork) return;
      if (body.performance) setArbPerformance(body.performance);
      if (Array.isArray(body.openOrders)) setArbOpenOrders(body.openOrders);
      if (body.pair) setArbFundingPair(body.pair);
      bumpPostTradeRefresh();
      tradingFetch(`/api/hyperliquid/testnet-account?network=${reqNetwork}`, { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : null))
        .then((acct) => {
          if (acct && networkRef.current === reqNetwork) setAccountSnapshot(acct);
        })
        .catch(() => {});
      if (!res.ok) {
        throw new Error((body as { error?: string }).error || `HTTP ${res.status}`);
      }
      if ((body as { ok?: boolean }).ok === false) {
        throw new Error((body as { message?: string }).message || '双腿仅一条达成，组合未成立');
      }
      setArbNotice((body as { message?: string }).message || 'Delta 中性双腿吃息组合已部署');
    } catch (err) {
      if (networkRef.current !== reqNetwork) return;
      setArbError(err instanceof Error ? err.message : 'Delta 中性对冲组合部署失败');
    } finally {
      setIsDeployingPair(false);
    }
  };

  const handleDeployFundingPair = (entryMode: 'alo' | 'ioc' = 'ioc') => {
    if (!tradingToken.trim()) {
      setArbError('请先在顶部鉴权栏输入 TRADING_API_TOKEN 解锁账户。');
      return;
    }
    setPendingConfirm({
      title: `确认在 ${netLabel} 部署 Delta 中性双腿组合（${entryMode.toUpperCase()}）？`,
      description:
        network === 'mainnet'
          ? `【主网真实资金警告】将在 Hyperliquid Mainnet 以 ${orderLeverage}x 杠杆提交每腿约 $${pairLegNotionalUsd} 真实资金对冲订单（${entryMode.toUpperCase()} 入场）。`
          : `将在 Hyperliquid Testnet 以 ${orderLeverage}x 杠杆提交每腿约 $${pairLegNotionalUsd} 名义价值的真实签名对冲订单（${entryMode.toUpperCase()} 入场）。`,
      confirmLabel: network === 'mainnet' ? '确认 Mainnet 部署' : '确认部署组合',
      danger: network === 'mainnet',
      onConfirm: () => executeDeployFundingPair(entryMode),
    });
  };

  const handleDeployFromEval = (report: DeepEvaluationReport) => {
    if (report.recommendedAction === 'watch_only') return;
    if (report.recommendedAction === 'deploy_funding_pair') {
      handleDeployFundingPair('ioc');
      return;
    }
    handleExecuteArb(report.coin);
  };

  const scrollToSection = (id: string) => {
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const topExecutableOpportunity = arbOpportunities.find((o) => o.executable) ?? null;
  const quickEvalCoin = topExecutableOpportunity?.coin ?? arbOpportunities[0]?.coin ?? probeCoin;
  const liveAccountSnapshot = useMemo(() => {
    if (!accountSnapshot?.configured || !accountSnapshot.checkedAt) return null;
    const netValueUsd =
      accountSnapshot.effectiveMarginUsd ??
      accountSnapshot.perpAccountValueUsd + accountSnapshot.spotUsdcTotal;
    return {
      timestamp: accountSnapshot.checkedAt,
      netValueUsd,
    };
  }, [accountSnapshot]);
  const probeCoinOptions = ['ETH', 'BTC', 'SOL', 'HYPE', 'DOGE', 'SUI', 'ARB', 'PURR'].includes(probeCoin)
    ? ['ETH', 'BTC', 'SOL', 'HYPE', 'DOGE', 'SUI', 'ARB', 'PURR']
    : [probeCoin, 'ETH', 'BTC', 'SOL', 'HYPE', 'DOGE', 'SUI', 'ARB', 'PURR'];

  return (
    <div className="space-y-6" data-testid="prelaunch-checklist-board">
      {/* 6-Pillar On-Chain Command Center + Unified Single Account Auth Bar */}
      <section
        aria-label="链上作战台六维快捷控制条"
        data-testid="command-center-strip"
        className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-3.5"
      >
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-base font-semibold text-slate-900">
                {netLabel} 链上作战台
              </h1>
              <span
                className={`px-2 py-0.5 text-[11px] font-semibold rounded-full border ${
                  network === 'mainnet'
                    ? 'bg-amber-50 text-amber-800 border-amber-300'
                    : 'bg-teal-50 text-teal-800 border-teal-200'
                }`}
              >
                {network === 'mainnet'
                  ? allowMainnetTrading
                    ? 'Mainnet 实盘已解锁'
                    : 'Mainnet 只读模式'
                  : 'Testnet 测试网'}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              一键扫描 · 定时巡检 · 多策略深度评测 · 可调规模 ALO/双腿布局 · 风险熔断 · Webhook 通知
            </p>
          </div>

          {/* Single Unified Auth Form for the Entire Command Center */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              onChangeTradingToken(tokenInputDraft.trim());
              setAuthRefreshTick((n) => n + 1);
            }}
            className="flex flex-wrap items-center gap-2 shrink-0"
          >
            <input
              type="password"
              autoComplete="off"
              aria-label="交易令牌 (TRADING_API_TOKEN)"
              data-testid="trading-token-input"
              value={tokenInputDraft}
              onChange={(e) => setTokenInputDraft(e.target.value)}
              placeholder={tradingToken ? '已解锁（令牌仅驻留内存）' : '输入 TRADING_API_TOKEN 解锁'}
              className="px-2.5 py-1.5 text-xs font-mono bg-slate-50 border border-slate-200 rounded-lg text-slate-800 w-56 sm:w-64 focus:bg-white focus:outline-none focus:border-teal-600"
            />
            <button
              type="submit"
              data-testid="apply-trading-token-btn"
              disabled={isConnectingAccount || !tokenInputDraft.trim()}
              className="px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isConnectingAccount ? '连接中...' : tradingToken ? '刷新鉴权' : '解锁账户'}
            </button>
            {tradingToken && (
              <button
                type="button"
                data-testid="lock-trading-token-btn"
                onClick={() => {
                  setTokenInputDraft('');
                  onChangeTradingToken('');
                }}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                锁定
              </button>
            )}
          </form>
        </div>

        {/* Account Status / Mainnet Gate / Auth Error inline right below header */}
        {mainnetWritesBlocked && (
          <div
            data-testid="mainnet-gate-notice"
            className="p-2.5 bg-amber-50/80 border border-amber-200 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                Mainnet 写操作门禁已锁定（仅只读），实盘下单需服务端开启{' '}
                <code className="font-mono text-[11px] bg-amber-100 px-1 py-0.5 rounded">
                  ALLOW_MAINNET_TRADING=true
                </code>
              </span>
            </div>
            <button
              type="button"
              onClick={() => onChangeNetwork('testnet')}
              className="px-2.5 py-1 text-[11px] font-medium text-amber-900 bg-white border border-amber-300 hover:bg-amber-100 rounded-md cursor-pointer whitespace-nowrap"
            >
              切至 Testnet 执行
            </button>
          </div>
        )}

        {accountAuthError && (
          <div
            role="alert"
            data-testid="testnet-account-auth-error"
            className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700"
          >
            {accountAuthError}
          </div>
        )}

        {accountSnapshot && accountSnapshot.error && (
          <div
            data-testid="testnet-account-unconfigured"
            className="p-2.5 bg-amber-50/70 border border-amber-200 rounded-lg text-xs text-amber-900"
          >
            {netLabel} 账户状态提醒：{accountSnapshot.error}
          </div>
        )}

        {accountSnapshot && accountSnapshot.configured && (
          <div className="space-y-2">
            <div
              data-testid="testnet-account-banner"
              className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-slate-700">
                <span className="font-semibold text-slate-900 font-sans">已连接 {netLabel}</span>
                <span>主地址 {accountSnapshot.mainAddressMasked}</span>
                {accountSnapshot.agentAddressMasked && (
                  <span>· Agent {accountSnapshot.agentAddressMasked}</span>
                )}
                <span
                  className={
                    accountSnapshot.agentAuthorized
                      ? 'text-teal-700 font-sans font-medium'
                      : 'text-amber-700 font-sans font-medium'
                  }
                >
                  · {accountSnapshot.agentAuthorized ? 'Agent 授权有效' : '待核验 Agent 授权'}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono tabular-nums text-slate-700">
                {(accountSnapshot.userAbstraction === 'unifiedAccount' ||
                  accountSnapshot.userAbstraction === 'portfolioMargin') && (
                  <span className="font-semibold text-teal-700">
                    统一保证金 ${(accountSnapshot.effectiveMarginUsd ?? accountSnapshot.spotUsdcTotal).toFixed(2)}
                  </span>
                )}
                <span>
                  {accountSnapshot.userAbstraction === 'unifiedAccount' ||
                  accountSnapshot.userAbstraction === 'portfolioMargin'
                    ? `Perp 已分配 $${accountSnapshot.perpAccountValueUsd.toFixed(2)}`
                    : `Perp $${accountSnapshot.perpAccountValueUsd.toFixed(2)}`}
                </span>
                <span>Spot USDC ${accountSnapshot.spotUsdcTotal.toFixed(2)}</span>
                <span>挂单 {accountSnapshot.openOrdersCount}</span>
              </div>
            </div>

            {accountSnapshot.perpAccountValueUsd < 15 && accountSnapshot.spotUsdcTotal >= 15 && (
              <div
                data-testid="testnet-unified-margin-notice"
                className="px-3 py-2 bg-teal-50/60 border border-teal-200 rounded-lg text-[11px] text-teal-950 leading-relaxed"
              >
                {accountSnapshot.userAbstraction === 'unifiedAccount' ||
                accountSnapshot.userAbstraction === 'portfolioMargin' ? (
                  <>
                    <span className="font-semibold">统一账户模式（Unified Account）：</span>
                    闲置资金统一存放在 Spot USDC（${accountSnapshot.spotUsdcTotal.toFixed(2)}），未持仓时 Perp 余额显示 $0.00 属正常现象，资金并未丢失；永续开仓与自动套利会自动共用 Spot USDC 作为保证金。
                  </>
                ) : (
                  <>
                    <span className="font-semibold">资金位于 Spot 账户：</span>
                    当前 Perp 余额为 ${accountSnapshot.perpAccountValueUsd.toFixed(2)}，但 Spot 仍有 ${accountSnapshot.spotUsdcTotal.toFixed(2)} USDC。标准账户模式下需在 Hyperliquid 官网将 USDC 从 Spot 划转至 Perp 后再开仓。
                  </>
                )}
              </div>
            )}

            {accountSnapshot.recentLedgerEvents &&
              accountSnapshot.recentLedgerEvents.length > 0 &&
              (accountSnapshot.perpAccountValueUsd < 15 ||
                accountSnapshot.recentLedgerEvents.some(
                  (ev) => ev.type === 'liquidation' || ev.type === 'withdraw',
                )) && (
                <div
                  data-testid="testnet-recent-ledger"
                  className="px-3 py-2 bg-slate-50/80 border border-slate-200 rounded-lg text-[11px] text-slate-700 space-y-1"
                >
                  <div className="font-medium text-slate-900">近 30 天链上资金流水（只读核验）</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 font-mono tabular-nums text-slate-600">
                    {accountSnapshot.recentLedgerEvents.slice(0, 3).map((ev, idx) => (
                      <span key={`${ev.time}-${idx}`}>
                        {new Date(ev.time).toLocaleDateString('zh-CN', {
                          month: '2-digit',
                          day: '2-digit',
                        })}{' '}
                        {ev.summary}
                      </span>
                    ))}
                  </div>
                </div>
              )}

            {accountSnapshot.bridgeDiagnostics &&
              (!accountSnapshot.bridgeDiagnostics.mainnetActivated ||
                (accountSnapshot.bridgeDiagnostics.totalRejectedUsdc > 0 &&
                  accountSnapshot.perpAccountValueUsd + accountSnapshot.spotUsdcTotal < 15)) && (
                <div
                  data-testid="testnet-bridge-diagnostics"
                  className="p-3 bg-amber-50/70 border border-amber-200 rounded-lg space-y-1 text-xs text-amber-950"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                      <span>{accountSnapshot.bridgeDiagnostics.headline}</span>
                    </span>
                    {accountSnapshot.bridgeDiagnostics.totalRejectedUsdc > 0 && (
                      <span className="font-mono tabular-nums font-semibold text-amber-800">
                        L1 拦截总额 ${accountSnapshot.bridgeDiagnostics.totalRejectedUsdc.toFixed(2)} USDC
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-amber-900 leading-relaxed">
                    {accountSnapshot.bridgeDiagnostics.recoveryAdvice}
                  </p>
                </div>
              )}
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <button
            type="button"
            data-testid="cmd-one-click-scan-btn"
            disabled={isScanningArb}
            onClick={() => void refreshArbScan()}
            className="flex flex-col items-start gap-1 p-3 text-left rounded-lg border border-slate-200 bg-slate-50 hover:border-teal-300 hover:bg-teal-50/40 disabled:opacity-60 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <Radar className="w-3.5 h-3.5 text-teal-700 shrink-0" />
              <span>{isScanningArb ? '正在扫描...' : '1. 一键扫描'}</span>
            </div>
            <span className="text-[11px] text-slate-500">
              {arbOpportunities.length > 0
                ? `已捕获 ${arbOpportunities.length} 个机会`
                : '即时扫描基差与费率'}
            </span>
          </button>

          <button
            type="button"
            data-testid="cmd-scheduled-scan-btn"
            onClick={() => scrollToSection('auto-arb-section')}
            className="flex flex-col items-start gap-1 p-3 text-left rounded-lg border border-slate-200 bg-slate-50 hover:border-teal-300 hover:bg-teal-50/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <Clock className="w-3.5 h-3.5 text-teal-700 shrink-0" />
              <span>2. 定时扫描</span>
            </div>
            <span className="text-[11px] text-slate-500">服务端轮询 & 自动套利</span>
          </button>

          <button
            type="button"
            data-testid="cmd-deep-eval-btn"
            disabled={isEvaluatingCoin !== null}
            onClick={() => void handleRunDeepEval(quickEvalCoin)}
            className="flex flex-col items-start gap-1 p-3 text-left rounded-lg border border-teal-200 bg-teal-50/50 hover:bg-teal-100/60 disabled:opacity-60 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-900">
              <Microscope className="w-3.5 h-3.5 text-teal-700 shrink-0" />
              <span>
                {isEvaluatingCoin ? `评测 ${isEvaluatingCoin} 中...` : `3. 深度评测 ${quickEvalCoin}`}
              </span>
            </div>
            <span className="text-[11px] text-teal-800/80">3策略回测 + 强平 + 评分</span>
          </button>

          <button
            type="button"
            data-testid="cmd-one-click-deploy-btn"
            disabled={
              mainnetWritesBlocked ||
              isExecutingArbCoin !== null ||
              isDeployingPair ||
              (!topExecutableOpportunity && !arbFundingPair)
            }
            onClick={() => {
              if (topExecutableOpportunity) {
                handleExecuteArb(topExecutableOpportunity.coin);
              } else if (arbFundingPair) {
                handleDeployFundingPair('ioc');
              }
            }}
            className="flex flex-col items-start gap-1 p-3 text-left rounded-lg border border-slate-200 bg-slate-50 hover:border-teal-300 hover:bg-teal-50/40 disabled:opacity-50 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <Rocket className="w-3.5 h-3.5 text-teal-700 shrink-0" />
              <span>4. 一键布局</span>
            </div>
            <span className="text-[11px] text-slate-500">
              {topExecutableOpportunity
                ? `首推 ${topExecutableOpportunity.coin} ALO ($${orderNotionalUsd} · ${orderLeverage}x)`
                : arbFundingPair
                  ? `双腿吃息 ($${pairLegNotionalUsd}×2 · ${orderLeverage}x)`
                  : '请先扫描套利机会'}
            </span>
          </button>

          <button
            type="button"
            data-testid="cmd-risk-control-btn"
            onClick={() => scrollToSection('risk-notify-section')}
            className="flex flex-col items-start gap-1 p-3 text-left rounded-lg border border-slate-200 bg-slate-50 hover:border-red-300 hover:bg-red-50/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
              <span>5. 风险控制</span>
            </div>
            <span className="text-[11px] text-slate-500">
              {auditSummary
                ? `保证金 ${auditSummary.marginUtilizationPct.toFixed(1)}% · 紧急熔断`
                : '待拉取仓位 · 紧急熔断'}
            </span>
          </button>

          <button
            type="button"
            data-testid="cmd-notifications-btn"
            onClick={() => scrollToSection('risk-notify-section')}
            className="flex flex-col items-start gap-1 p-3 text-left rounded-lg border border-slate-200 bg-slate-50 hover:border-teal-300 hover:bg-teal-50/40 transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
              <Bell className="w-3.5 h-3.5 text-teal-700 shrink-0" />
              <span>6. 消息通知</span>
            </div>
            <span className="text-[11px] text-slate-500">Webhook 机会与告警推送</span>
          </button>
        </div>

        {evalError && (
          <div role="alert" className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
            深度评测失败：{evalError}
          </div>
        )}
      </section>

      {deepEvalReport && (
        <DeepEvalModalCard
          network={network}
          report={deepEvalReport}
          mainnetWritesBlocked={mainnetWritesBlocked}
          isDeploying={isExecutingArbCoin !== null || isDeployingPair}
          aloNotionalUsd={orderNotionalUsd}
          pairLegNotionalUsd={pairLegNotionalUsd}
          fundingPairLabel={
            arbFundingPair
              ? `空${arbFundingPair.shortLeg.coin}/多${arbFundingPair.longLeg.coin}`
              : null
          }
          onAdoptToBacktest={onAdoptBacktestParams}
          onDeployFromEval={handleDeployFromEval}
          onClose={() => setDeepEvalReport(null)}
        />
      )}

      {/* Arbitrage Execution Desk (Manual Opportunities + Scheduled Auto-Engine) */}
      <section
        aria-label={`${netLabel} 链上套利与执行台`}
        data-testid="testnet-validation-section"
        className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
      >
        {/* Manual Arbitrage Scanner & Execution Desk */}
        <div
          data-testid="testnet-arb-desk"
          className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3"
        >
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                {netLabel} 实时机会扫描与一键布局
              </h2>
              <p className="text-[11px] text-slate-600 mt-0.5">
                扣费净点差排序 · Post-Only (ALO) 纯挂单执行，可按可控风险调整杠杆与单腿规模
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="inline-flex items-center gap-1.5 text-xs">
                <label htmlFor="order-leverage-select" className="text-slate-600 whitespace-nowrap">
                  杠杆
                </label>
                <select
                  id="order-leverage-select"
                  data-testid="order-leverage-select"
                  value={orderLeverage}
                  onChange={(e) => setOrderLeverage(Number(e.target.value) || 4)}
                  className="px-2 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 cursor-pointer"
                >
                  {[1, 2, 3, 4, 5].map((lv) => (
                    <option key={lv} value={lv}>
                      {lv}x
                    </option>
                  ))}
                </select>
              </div>
              <div className="inline-flex items-center gap-1.5 text-xs">
                <label htmlFor="order-notional-select" className="text-slate-600 whitespace-nowrap">
                  单腿规模
                </label>
                <select
                  id="order-notional-select"
                  data-testid="order-notional-select"
                  value={orderNotionalUsd}
                  onChange={(e) => {
                    const next = Number(e.target.value) || 100;
                    setOrderNotionalUsd(next);
                    if (tradingToken.trim()) void refreshArbScan(next);
                  }}
                  className="px-2 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900 cursor-pointer"
                >
                  {[25, 50, 100, 150, 250, 500, 1000].map((v) => (
                    <option key={v} value={v}>
                      ${v}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                data-testid="scan-testnet-arb-btn"
                disabled={isScanningArb}
                onClick={() => void refreshArbScan()}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-100 disabled:opacity-60 rounded-md whitespace-nowrap cursor-pointer"
              >
                {isScanningArb ? '扫描中...' : '立即扫描'}
              </button>
              <button
                type="button"
                data-testid="run-testnet-arb-btn"
                disabled={isExecutingArbCoin !== null || !topExecutableOpportunity || mainnetWritesBlocked}
                onClick={() => {
                  if (topExecutableOpportunity) handleExecuteArb(topExecutableOpportunity.coin);
                }}
                className={`px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50 rounded-md whitespace-nowrap cursor-pointer ${
                  network === 'mainnet'
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : 'bg-teal-700 hover:bg-teal-800'
                }`}
              >
                {isExecutingArbCoin
                  ? `挂单 ${isExecutingArbCoin} 中...`
                  : topExecutableOpportunity
                    ? `首推 ALO (${topExecutableOpportunity.coin} $${orderNotionalUsd} · ${orderLeverage}x)`
                    : '暂无可执行 ALO'}
              </button>
              <button
                type="button"
                data-testid="flatten-testnet-arb-btn"
                disabled={isFlatteningArb || mainnetWritesBlocked}
                onClick={handleFlattenArb}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:text-red-700 hover:border-red-200 disabled:opacity-50 rounded-md whitespace-nowrap cursor-pointer"
              >
                {isFlatteningArb ? '撤清平仓中...' : '一键全平'}
              </button>
            </div>
          </div>

          {arbError && (
            <div role="alert" className="p-2.5 bg-red-50 border border-red-200 rounded text-xs text-red-700">
              {arbError}
            </div>
          )}
          {arbNotice && (
            <div className="p-2.5 bg-teal-50 border border-teal-200 rounded text-xs text-teal-800">
              {arbNotice}
            </div>
          )}

          {arbFundingPair && (
            <div
              data-testid="testnet-funding-pair-card"
              className="p-3.5 bg-white border border-teal-200/80 rounded-md flex flex-col lg:flex-row lg:items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                  <span className="font-semibold text-slate-900">Delta 中性双腿吃息组合</span>
                  <span className="font-mono tabular-nums text-red-700 font-medium">
                    空 {arbFundingPair.shortLeg.coin} (+{arbFundingPair.shortLeg.fundingAprPct}%)
                  </span>
                  <span className="text-slate-400">+</span>
                  <span className="font-mono tabular-nums text-teal-700 font-medium">
                    多 {arbFundingPair.longLeg.coin} ({arbFundingPair.longLeg.fundingAprPct}%)
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] font-mono tabular-nums text-slate-600">
                  <span>
                    叠加吃息 <strong className="text-teal-700">+{arbFundingPair.combinedFundingHourlyBps} bps/h</strong>
                  </span>
                  <span>
                    预估日收 <strong className="text-teal-700">+${arbFundingPair.expectedDailyFundingUsd.toFixed(2)}</strong>
                  </span>
                  <span>
                    回本周期 <strong className="text-slate-900">{arbFundingPair.breakEvenHours}h</strong>
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  data-testid="deploy-funding-pair-btn"
                  disabled={isDeployingPair || isFlatteningArb || mainnetWritesBlocked}
                  onClick={() => handleDeployFundingPair('ioc')}
                  className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-50 rounded-md whitespace-nowrap cursor-pointer"
                >
                  {isDeployingPair ? '部署中...' : `部署双腿 ($${pairLegNotionalUsd}×2 · ${orderLeverage}x)`}
                </button>
              </div>
            </div>
          )}

          {arbOpportunities.length > 0 && (
            <div className="overflow-x-auto bg-white border border-slate-200 rounded-md">
              <table className="w-full text-left border-collapse text-[11px]">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 bg-slate-50/70">
                    <th className="py-2 px-3 font-medium">标的与策略</th>
                    <th className="py-2 px-3 font-medium text-right">Oracle 基差 / 费率</th>
                    <th className="py-2 px-3 font-medium text-right">ALO 买一 / 卖一</th>
                    <th className="py-2 px-3 font-medium text-right">扣费净抓点差</th>
                    <th className="py-2 px-3 font-medium">现货核验</th>
                    <th className="py-2 px-3 font-medium text-right">操作</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {arbOpportunities.slice(0, 5).map((opp) => (
                    <tr key={opp.coin} className="hover:bg-slate-50/60">
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className="font-mono font-semibold text-slate-900">{opp.coin}-USD</span>
                        <span className="text-slate-400 mx-1">·</span>
                        <span className="text-slate-700">{opp.strategyLabel}</span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap">
                        <span className={opp.oracleBasisBps >= 25 ? 'text-teal-700 font-semibold' : 'text-slate-700'}>
                          {opp.oracleBasisBps >= 0 ? '+' : ''}
                          {opp.oracleBasisBps} bps
                        </span>
                        <span className="text-slate-400 mx-1">/</span>
                        <span className="text-slate-700">
                          {opp.fundingAprPct >= 0 ? '+' : ''}
                          {opp.fundingAprPct}%
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-800">
                        {opp.quoteBidPx} / {opp.quoteAskPx} ({opp.quoteSz})
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums whitespace-nowrap text-teal-700 font-semibold">
                        +{opp.netCaptureAfterMakerFeesBps} bps
                      </td>
                      <td className="py-2 px-3 text-slate-600 max-w-xs truncate" title={opp.spotArbReason}>
                        {opp.spotArbReason}
                      </td>
                      <td className="py-2 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={isEvaluatingCoin !== null}
                            onClick={() => void handleRunDeepEval(opp.coin)}
                            className="px-2 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 disabled:opacity-50 rounded cursor-pointer"
                          >
                            {isEvaluatingCoin === opp.coin ? '评测中...' : '深度评测'}
                          </button>
                          <button
                            type="button"
                            disabled={isExecutingArbCoin !== null || !opp.executable || mainnetWritesBlocked}
                            onClick={() => handleExecuteArb(opp.coin)}
                            className="px-2 py-1 text-[11px] font-medium text-teal-700 bg-teal-50 hover:bg-teal-100 disabled:opacity-50 rounded cursor-pointer"
                          >
                            {isExecutingArbCoin === opp.coin ? '挂单中...' : `挂单 $${orderNotionalUsd}`}
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {arbPerformance && (
            <div
              data-testid="testnet-arb-performance"
              className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-3 bg-white border border-slate-200 rounded-md text-xs font-mono tabular-nums"
            >
              <div>
                <span className="text-[11px] font-sans text-slate-500 block">净已实现盈亏</span>
                <span
                  className={`font-semibold ${
                    arbPerformance.netRealizedUsd >= 0 ? 'text-teal-700' : 'text-red-600'
                  }`}
                >
                  {arbPerformance.netRealizedUsd >= 0 ? '+' : ''}
                  ${arbPerformance.netRealizedUsd.toFixed(4)}
                </span>
              </div>
              <div>
                <span className="text-[11px] font-sans text-slate-500 block">平仓毛利 / 手续费</span>
                <span className="text-slate-900 font-semibold">
                  ${arbPerformance.totalRealizedPnlUsd.toFixed(3)} / ${arbPerformance.totalFeesUsd.toFixed(3)}
                </span>
              </div>
              <div>
                <span className="text-[11px] font-sans text-slate-500 block">资金费率净收</span>
                <span className="text-slate-900 font-semibold">
                  ${arbPerformance.totalFundingUsd.toFixed(4)}
                </span>
              </div>
              <div>
                <span className="text-[11px] font-sans text-slate-500 block">当前挂单 / 成交</span>
                <span className="text-slate-900 font-semibold">
                  {arbOpenOrders.length} 挂 / {arbPerformance.fillsCount} 填
                </span>
              </div>
              <div>
                <span className="text-[11px] font-sans text-slate-500 block">近期成交</span>
                <span className="text-slate-700 font-normal truncate block">
                  {arbPerformance.recentFills[0]
                    ? `${arbPerformance.recentFills[0].coin} ${arbPerformance.recentFills[0].side === 'B' ? '买' : '卖'} @ $${arbPerformance.recentFills[0].px}`
                    : '暂无'}
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Server-Side Automated Scan & Arbitrage Engine */}
        <div id="auto-arb-section">
          <TestnetAutoArbPanel
            network={network}
            allowMainnetTrading={allowMainnetTrading}
            tradingToken={tradingToken}
            serverTradingTokenConfigured={serverTradingTokenConfigured}
            onRequestConfirm={(opts) => setPendingConfirm(opts)}
            onSyncArbState={(payload) => {
              if (Array.isArray(payload.opportunities) && payload.opportunities.length > 0) {
                setArbOpportunities(payload.opportunities as ArbOpportunityItem[]);
              }
              if (payload.fundingPair !== undefined) {
                setArbFundingPair(payload.fundingPair as ArbFundingPairData | null);
              }
              if (payload.performance) {
                setArbPerformance(payload.performance as ArbPerformanceData);
              }
              if (Array.isArray(payload.openOrders)) {
                setArbOpenOrders(
                  payload.openOrders as Array<{
                    coin: string;
                    side: string;
                    limitPx: string;
                    sz: string;
                    oid: number;
                  }>,
                );
              }
            }}
          />
        </div>

        {/* Collapsible One-Time Engineering Verification (Probe & Signed Smoke Test) */}
        <div className="border border-slate-200 rounded-lg overflow-hidden">
          <button
            type="button"
            aria-expanded={showEngineeringTools}
            onClick={() => setShowEngineeringTools((v) => !v)}
            className="w-full px-4 py-2.5 bg-slate-50 hover:bg-slate-100/80 flex items-center justify-between gap-2 text-xs font-medium text-slate-700 cursor-pointer"
          >
            <span>工程校验与签名冒烟测试（首次部署核验精度与 Agent 签收）</span>
            <ChevronDown
              className={`w-4 h-4 text-slate-500 transition-transform ${
                showEngineeringTools ? 'rotate-180' : ''
              }`}
            />
          </button>

          {showEngineeringTools && (
            <div className="p-4 space-y-3 bg-white border-t border-slate-200">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label={`选择 ${netLabel} 探测标的`}
                  data-testid="testnet-probe-coin-select"
                  value={probeCoin}
                  onChange={(e) => setProbeCoin(e.target.value)}
                  className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-lg text-slate-800 cursor-pointer"
                >
                  {probeCoinOptions.map((c) => (
                    <option key={c} value={c}>
                      {c}-USD
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  data-testid="run-testnet-probe-btn"
                  disabled={isProbingTestnet}
                  onClick={handleRunProbe}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Activity className="w-3.5 h-3.5" />
                  <span>{isProbingTestnet ? '探测中...' : `${netLabel} 兼容探测`}</span>
                </button>
                <button
                  type="button"
                  data-testid="run-testnet-smoke-btn"
                  disabled={isRunningSmoke || mainnetWritesBlocked}
                  onClick={handleRunSmoke}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    network === 'mainnet'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-teal-700 hover:bg-teal-800'
                  }`}
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{isRunningSmoke ? '挂撤单中...' : '签名挂撤单冒烟测试'}</span>
                </button>
              </div>

              {(probeError || smokeError) && (
                <div role="alert" className="p-2.5 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
                  {smokeError || probeError}
                </div>
              )}

              {smokeResult && (
                <div
                  data-testid="testnet-smoke-result-card"
                  className={`p-3 border rounded-lg space-y-1.5 text-xs ${
                    smokeResult.ok ? 'bg-teal-50/50 border-teal-200' : 'bg-amber-50/50 border-amber-200'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {smokeResult.coin}-USD {smokeResult.network === 'mainnet' ? 'Mainnet' : 'Testnet'} 签名挂撤单 · OID #{smokeResult.orderStep.oid ?? '-'} ({smokeResult.latencyMs}ms)
                    </span>
                    <span className={`font-semibold ${smokeResult.ok ? 'text-teal-700' : 'text-amber-700'}`}>
                      {smokeResult.ok ? '签收通过（零残留）' : '部分受限'}
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-700">
                    {smokeResult.leverageCheck.message} · {smokeResult.orderStep.message} ·{' '}
                    {smokeResult.scheduleCancelCheck.message}
                  </p>
                </div>
              )}

              {probeResult && (
                <div
                  data-testid="testnet-probe-result-card"
                  className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold font-mono text-slate-900">
                      {probeResult.market.coin}-USD Asset #{probeResult.market.assetIndex ?? '-'} · szDecimals={probeResult.market.szDecimals ?? '-'} · 最大 {probeResult.market.maxLeverage ?? '-'}x ({probeResult.latencyMs}ms)
                    </span>
                    <span
                      className={`font-medium ${
                        probeResult.market.status === 'ready'
                          ? 'text-teal-700'
                          : probeResult.market.status === 'perp_only_or_spot_illiquid'
                            ? 'text-amber-700'
                            : 'text-red-700'
                      }`}
                    >
                      {probeResult.market.status === 'ready'
                        ? '永续与现货就绪'
                        : probeResult.market.status === 'perp_only_or_spot_illiquid'
                          ? '仅永续可交易'
                          : '不可用'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono tabular-nums text-[11px] text-slate-700">
                    <span>Mark ${probeResult.market.markPx} · 点差 {probeResult.market.spreadBps} bps</span>
                    <span>费率 {probeResult.market.fundingAprPct >= 0 ? '+' : ''}{probeResult.market.fundingAprPct}%</span>
                    <span>样本单 {probeResult.market.sampleOrderSz} @ {probeResult.market.samplePerpLimitPx}</span>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* Live Positions, Delta Hedge & Risk Audit */}
      <PositionStatusPanel
        network={network}
        tradingToken={tradingToken}
        refreshNonce={positionRefreshNonce}
        onWatchAddressChange={setSharedWatchAddress}
        onAuditSummaryChange={setAuditSummary}
      />

      {/* Account Equity / Profit Trends & On-Chain History */}
      <AccountPerformanceHistoryPanel
        network={network}
        tradingToken={tradingToken}
        watchAddress={sharedWatchAddress}
        refreshNonce={positionRefreshNonce}
        liveSnapshot={liveAccountSnapshot}
      />

      {/* Risk Control & Server-Side Webhook Notification Center */}
      <div id="risk-notify-section">
        <RiskAndNotifyPanel
          network={network}
          tradingToken={tradingToken}
          serverTradingTokenConfigured={serverTradingTokenConfigured}
          serverWebhookConfigured={serverWebhookConfigured}
          allowMainnetTrading={allowMainnetTrading}
          mainnetWritesBlocked={mainnetWritesBlocked}
          refreshNonce={notifRefreshNonce}
          auditSummary={auditSummary}
          isFlattening={isFlatteningArb}
          onEmergencyFlatten={handleFlattenArb}
        />
      </div>

      {/* Accessible In-App Confirmation Modal */}
      {pendingConfirm && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="prelaunch-confirm-title"
          data-testid="prelaunch-confirm-dialog"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={() => setPendingConfirm(null)}
        >
          <div
            className="w-full max-w-md rounded-xl bg-white border border-slate-200 shadow-xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1.5">
              <h3 id="prelaunch-confirm-title" className="text-sm font-semibold text-slate-900">
                {pendingConfirm.title}
              </h3>
              <p className="text-xs leading-relaxed text-slate-600">{pendingConfirm.description}</p>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setPendingConfirm(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg cursor-pointer"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="prelaunch-confirm-submit"
                onClick={() => {
                  const action = pendingConfirm.onConfirm;
                  setPendingConfirm(null);
                  void action();
                }}
                className={`px-3.5 py-1.5 text-xs font-medium text-white rounded-lg cursor-pointer ${
                  pendingConfirm.danger
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-teal-600 hover:bg-teal-700'
                }`}
              >
                {pendingConfirm.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
