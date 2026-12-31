import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCircle2, RefreshCw, Send, ShieldAlert, XCircle } from 'lucide-react';
import type { HyperliquidNetwork } from '../quant/types';
import type {
  NotificationHistoryEntry,
  NotificationPreferences,
  WebhookProvider,
} from '../server/notifications';

interface NotificationStatusResponse {
  ok: boolean;
  webhookConfigured: boolean;
  telegramChatIdConfigured: boolean;
  provider: WebhookProvider | 'none';
  preferences: NotificationPreferences;
  history: NotificationHistoryEntry[];
  message?: string;
  error?: string;
}

interface RiskAndNotifyPanelProps {
  network: HyperliquidNetwork;
  tradingToken: string;
  serverTradingTokenConfigured: boolean | null;
  serverWebhookConfigured?: boolean | null;
  allowMainnetTrading: boolean | null;
  mainnetWritesBlocked: boolean;
  refreshNonce?: number;
  auditSummary: {
    overallStatus: 'ready' | 'caution' | 'blocked';
    openPositionsCount: number;
    marginUtilizationPct: number;
  } | null;
  isFlattening: boolean;
  onEmergencyFlatten: () => void;
}

const PROVIDER_LABELS: Record<WebhookProvider | 'none', string> = {
  telegram: 'Telegram Bot',
  feishu: '飞书机器人',
  slack: 'Slack Webhook',
  generic: '通用 Webhook',
  none: '未配置 ALERT_WEBHOOK_URL',
};

function formatClock(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

const DEFAULT_NOTIFICATION_PREFS: NotificationPreferences = {
  enabled: true,
  onOpportunity: true,
  onExecution: true,
  onRisk: true,
  minOpportunityBps: 4.0,
};

export function RiskAndNotifyPanel({
  network,
  tradingToken,
  serverTradingTokenConfigured,
  serverWebhookConfigured = null,
  allowMainnetTrading,
  mainnetWritesBlocked,
  refreshNonce = 0,
  auditSummary,
  isFlattening,
  onEmergencyFlatten,
}: RiskAndNotifyPanelProps) {
  const netLabel = network === 'mainnet' ? 'Mainnet' : 'Testnet';
  const [notifStatus, setNotifStatus] = useState<NotificationStatusResponse | null>(null);
  const [prefsDraft, setPrefsDraft] = useState<NotificationPreferences>(DEFAULT_NOTIFICATION_PREFS);
  const [minBpsText, setMinBpsText] = useState<string>('4');
  const [isSavingPrefs, setIsSavingPrefs] = useState(false);
  const [isTestingWebhook, setIsTestingWebhook] = useState(false);
  const [notifFeedback, setNotifFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const saveReqIdRef = useRef(0);
  const statusAbortRef = useRef<AbortController | null>(null);

  const fetchNotifStatus = useCallback(async () => {
    if (!serverTradingTokenConfigured || !tradingToken.trim()) return;
    statusAbortRef.current?.abort();
    const controller = new AbortController();
    statusAbortRef.current = controller;
    try {
      const res = await fetch('/api/notifications/status', {
        cache: 'no-store',
        headers: { Authorization: `Bearer ${tradingToken.trim()}` },
        signal: controller.signal,
      });
      if (!res.ok || controller.signal.aborted) return;
      const body = (await res.json()) as NotificationStatusResponse;
      if (body.ok && !controller.signal.aborted) {
        setNotifStatus(body);
        setPrefsDraft(body.preferences);
        setMinBpsText(String(body.preferences.minOpportunityBps));
      }
    } catch {
      // Non-blocking
    }
  }, [serverTradingTokenConfigured, tradingToken]);

  useEffect(() => {
    if (!tradingToken.trim()) {
      statusAbortRef.current?.abort();
      setNotifStatus(null);
      setNotifFeedback(null);
      setPrefsDraft(DEFAULT_NOTIFICATION_PREFS);
      setMinBpsText(String(DEFAULT_NOTIFICATION_PREFS.minOpportunityBps));
      return;
    }
    void fetchNotifStatus();
    return () => {
      statusAbortRef.current?.abort();
    };
  }, [fetchNotifStatus, refreshNonce, tradingToken]);

  const handleSavePrefs = async (next: NotificationPreferences) => {
    const prevCommitted = notifStatus?.preferences ?? prefsDraft;
    setPrefsDraft(next);
    setMinBpsText(String(next.minOpportunityBps));
    if (!tradingToken.trim()) return;
    const reqId = ++saveReqIdRef.current;
    setIsSavingPrefs(true);
    setNotifFeedback(null);
    try {
      const res = await fetch('/api/notifications/config', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tradingToken.trim()}`,
        },
        body: JSON.stringify(next),
      });
      const body = (await res.json().catch(() => ({}))) as NotificationStatusResponse;
      if (reqId !== saveReqIdRef.current) return;
      if (!res.ok || !body.ok) {
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      setNotifStatus(body);
      setPrefsDraft(body.preferences);
      setMinBpsText(String(body.preferences.minOpportunityBps));
      setNotifFeedback({ ok: true, text: '通知规则已同步至服务端。' });
    } catch (err) {
      if (reqId !== saveReqIdRef.current) return;
      // Roll back optimistic state on save failure so UI never lies about server rules.
      setPrefsDraft(prevCommitted);
      setMinBpsText(String(prevCommitted.minOpportunityBps));
      setNotifFeedback({
        ok: false,
        text: err instanceof Error ? err.message : '保存通知规则失败',
      });
    } finally {
      if (reqId === saveReqIdRef.current) {
        setIsSavingPrefs(false);
      }
    }
  };

  const commitMinBpsDraft = () => {
    const trimmed = minBpsText.trim();
    const parsed = trimmed === '' ? Number.NaN : Number(trimmed);
    const committedBps = notifStatus?.preferences.minOpportunityBps ?? prefsDraft.minOpportunityBps;
    if (!Number.isFinite(parsed)) {
      setMinBpsText(String(committedBps));
      return;
    }
    const clamped = Number(Math.max(0, Math.min(100, parsed)).toFixed(1));
    setMinBpsText(String(clamped));
    if (clamped !== committedBps) {
      void handleSavePrefs({ ...prefsDraft, minOpportunityBps: clamped });
    }
  };

  const handleTestWebhook = async () => {
    if (!tradingToken.trim()) {
      setNotifFeedback({ ok: false, text: '请先填入 TRADING_API_TOKEN 解锁服务端通知接口。' });
      return;
    }
    setIsTestingWebhook(true);
    setNotifFeedback(null);
    try {
      const res = await fetch('/api/notifications/test', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tradingToken.trim()}`,
        },
        body: JSON.stringify({ network }),
      });
      const body = (await res.json().catch(() => ({}))) as NotificationStatusResponse;
      if (body.preferences) setNotifStatus(body);
      if (!res.ok || !body.ok) {
        throw new Error(body.error || `HTTP ${res.status}`);
      }
      setNotifFeedback({ ok: true, text: body.message || '测试通知发送成功。' });
    } catch (err) {
      setNotifFeedback({
        ok: false,
        text: err instanceof Error ? err.message : '测试通知发送失败',
      });
    } finally {
      setIsTestingWebhook(false);
    }
  };

  const marginPct = auditSummary?.marginUtilizationPct ?? null;

  return (
    <section
      aria-label="风险控制与消息通知中心"
      data-testid="risk-and-notify-panel"
      className="grid grid-cols-1 lg:grid-cols-2 gap-5"
    >
      {/* Left: Risk Control & Emergency Kill-Switch */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
        <div className="space-y-3.5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900">风险控制与紧急熔断</h3>
            </div>
            <span
              className={`px-2 py-0.5 text-[11px] font-medium rounded-full border ${
                !auditSummary
                  ? 'bg-slate-50 text-slate-600 border-slate-200'
                  : auditSummary.overallStatus === 'blocked'
                    ? 'bg-red-50 text-red-700 border-red-200'
                    : auditSummary.overallStatus === 'caution'
                      ? 'bg-amber-50 text-amber-800 border-amber-200'
                      : 'bg-teal-50 text-teal-800 border-teal-200'
              }`}
            >
              {!auditSummary
                ? '待拉取仓位'
                : auditSummary.overallStatus === 'blocked'
                  ? '风控阻断'
                  : auditSummary.overallStatus === 'caution'
                    ? '需人工复核'
                    : '防线正常'}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-3 text-xs">
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <span className="text-[11px] text-slate-500 block">当前保证金水位 / 红线</span>
              <span
                className={`mt-0.5 block text-base font-semibold font-mono tabular-nums ${
                  marginPct === null
                    ? 'text-slate-500'
                    : marginPct >= 65
                      ? 'text-red-600'
                      : marginPct >= 45
                        ? 'text-amber-700'
                        : 'text-teal-700'
                }`}
              >
                {marginPct === null ? '—%' : `${marginPct.toFixed(1)}%`}{' '}
                <span className="text-xs font-normal text-slate-500">/ 65%</span>
              </span>
            </div>
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <span className="text-[11px] text-slate-500 block">主网写入门禁状态</span>
              <span
                className={`mt-0.5 block text-sm font-semibold ${
                  allowMainnetTrading === null
                    ? 'text-slate-500'
                    : allowMainnetTrading
                      ? 'text-amber-700'
                      : 'text-teal-700'
                }`}
              >
                {allowMainnetTrading === null
                  ? '校验门禁中...'
                  : allowMainnetTrading
                    ? 'ALLOW_MAINNET_TRADING 已开'
                    : '仅允许 Testnet 写入'}
              </span>
            </div>
          </div>

          <ul className="space-y-1.5 text-xs text-slate-600">
            <li className="flex items-center justify-between gap-2">
              <span>• 持仓熔断护栏</span>
              <span className="font-mono text-slate-800">保证金 ≥ 65% 阻断新开仓</span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span>• 自动引擎异常熔断</span>
              <span className="font-mono text-slate-800">连续 3 次报错自动停机并告警</span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span>• 单腿防裸露保护</span>
              <span className="font-mono text-slate-800">双腿布局单边失败自动撤单/回滚</span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span>• API 安全隔离</span>
              <span className="font-mono text-slate-800">Bearer Token + 同源校验 + 审计日志</span>
            </li>
          </ul>
        </div>

        <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-slate-500">
            当前活跃持仓 {auditSummary ? `${auditSummary.openPositionsCount} 个` : '待拉取'} · 目标网络 {netLabel}
          </span>
          <button
            type="button"
            data-testid="risk-panel-emergency-flatten-btn"
            disabled={isFlattening || mainnetWritesBlocked || !tradingToken.trim()}
            onClick={onEmergencyFlatten}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            <span>
              {isFlattening
                ? '正在执行熔断...'
                : !tradingToken.trim()
                  ? `解锁后可执行 ${netLabel} 熔断`
                  : `紧急熔断：${netLabel} 全撤全平`}
            </span>
          </button>
        </div>
      </div>

      {/* Right: Server-Side Webhook Notification Center */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4">
        <div className="space-y-3.5">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-teal-600 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900">消息通知（服务端 Webhook）</h3>
            </div>
            <span
              data-testid="webhook-provider-badge"
              className={`px-2 py-0.5 text-[11px] font-medium rounded-full border ${
                notifStatus?.webhookConfigured || (!notifStatus && serverWebhookConfigured)
                  ? 'bg-teal-50 text-teal-800 border-teal-200'
                  : 'bg-slate-50 text-slate-600 border-slate-200'
              }`}
            >
              {notifStatus
                ? PROVIDER_LABELS[notifStatus.provider]
                : serverWebhookConfigured === null
                  ? '检测状态中...'
                  : serverWebhookConfigured
                    ? '已配置 · 解锁查看'
                    : PROVIDER_LABELS.none}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={prefsDraft.enabled}
                disabled={isSavingPrefs || !tradingToken.trim()}
                onChange={(e) => void handleSavePrefs({ ...prefsDraft, enabled: e.target.checked })}
                className="w-3.5 h-3.5 accent-teal-600 cursor-pointer"
              />
              <span>启用总开关</span>
            </label>
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={prefsDraft.onOpportunity}
                disabled={isSavingPrefs || !tradingToken.trim()}
                onChange={(e) =>
                  void handleSavePrefs({ ...prefsDraft, onOpportunity: e.target.checked })
                }
                className="w-3.5 h-3.5 accent-teal-600 cursor-pointer"
              />
              <span>高优套利机会推送</span>
            </label>
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={prefsDraft.onExecution}
                disabled={isSavingPrefs || !tradingToken.trim()}
                onChange={(e) =>
                  void handleSavePrefs({ ...prefsDraft, onExecution: e.target.checked })
                }
                className="w-3.5 h-3.5 accent-teal-600 cursor-pointer"
              />
              <span>下单与布局回执</span>
            </label>
            <label className="flex items-center gap-2 text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={prefsDraft.onRisk}
                disabled={isSavingPrefs || !tradingToken.trim()}
                onChange={(e) => void handleSavePrefs({ ...prefsDraft, onRisk: e.target.checked })}
                className="w-3.5 h-3.5 accent-teal-600 cursor-pointer"
              />
              <span>风控与熔断告警</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex items-center gap-2 text-xs">
              <label htmlFor="notif-min-bps" className="text-slate-600 whitespace-nowrap">
                机会通知门槛
              </label>
              <input
                id="notif-min-bps"
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={minBpsText}
                disabled={isSavingPrefs || !tradingToken.trim()}
                onChange={(e) => setMinBpsText(e.target.value)}
                onBlur={commitMinBpsDraft}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitMinBpsDraft();
                }}
                className="w-16 px-2 py-1 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-900"
              />
              <span className="text-slate-500 font-mono">bps</span>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="刷新通知投递记录"
                disabled={!tradingToken.trim()}
                onClick={() => void fetchNotifStatus()}
                className="p-1.5 text-slate-500 hover:text-slate-800 bg-white border border-slate-200 rounded-lg disabled:opacity-50 cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                data-testid="test-webhook-btn"
                disabled={isTestingWebhook || !tradingToken.trim()}
                onClick={() => void handleTestWebhook()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{isTestingWebhook ? '发送中...' : '发送测试通知'}</span>
              </button>
            </div>
          </div>

          {notifFeedback && (
            <p
              role="status"
              className={`text-xs px-2.5 py-1.5 rounded border ${
                notifFeedback.ok
                  ? 'bg-teal-50 border-teal-200 text-teal-800'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              {notifFeedback.text}
            </p>
          )}

          {/* Delivery History */}
          {notifStatus && notifStatus.history.length > 0 ? (
            <div className="space-y-1.5 max-h-36 overflow-y-auto pt-1 border-t border-slate-100">
              {notifStatus.history.slice(0, 5).map((item) => (
                <div
                  key={item.id}
                  className="flex items-start justify-between gap-2 text-[11px] bg-slate-50 px-2.5 py-1.5 rounded border border-slate-200/70"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      {item.delivered ? (
                        <CheckCircle2 className="w-3 h-3 text-teal-600 shrink-0" />
                      ) : (
                        <XCircle className="w-3 h-3 text-amber-600 shrink-0" />
                      )}
                      <span className="font-medium text-slate-900 truncate">{item.title}</span>
                    </div>
                    <p className="text-slate-500 truncate">
                      {item.delivered ? item.message : item.error || item.message}
                    </p>
                  </div>
                  <span className="font-mono text-slate-400 shrink-0">
                    {formatClock(item.timestamp)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-slate-500 leading-relaxed pt-1 border-t border-slate-100">
              在服务端 <code className="font-mono bg-slate-100 px-1 rounded">.env</code> 配置{' '}
              <code className="font-mono bg-slate-100 px-1 rounded">ALERT_WEBHOOK_URL</code>（支持 Telegram / 飞书 / Slack），命中高优套利机会、完成布局或触发熔断时自动推送。
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
