import type { HyperliquidNetwork } from '../quant/types';

export type WebhookProvider = 'telegram' | 'feishu' | 'slack' | 'generic';

export type NotificationEventCategory = 'opportunity' | 'execution' | 'risk' | 'test';
export type NotificationLevel = 'info' | 'warn' | 'critical';

export interface NotificationPreferences {
  enabled: boolean;
  onOpportunity: boolean;
  onExecution: boolean;
  onRisk: boolean;
  minOpportunityBps: number;
}

export interface NotificationInput {
  category: NotificationEventCategory;
  level: NotificationLevel;
  network: HyperliquidNetwork;
  title: string;
  message: string;
  coin?: string | null;
  dedupeKey?: string;
}

export interface NotificationHistoryEntry {
  id: string;
  timestamp: number;
  category: NotificationEventCategory;
  level: NotificationLevel;
  network: HyperliquidNetwork;
  coin: string | null;
  title: string;
  message: string;
  delivered: boolean;
  provider: WebhookProvider | 'none';
  error?: string;
}

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  enabled: true,
  onOpportunity: true,
  onExecution: true,
  onRisk: true,
  minOpportunityBps: 4.0,
};

const HTTPS_ONLY_WEBHOOK_HOSTS = new Set([
  'api.telegram.org',
  'open.feishu.cn',
  'open.larksuite.com',
  'hooks.slack.com',
]);

function isBlockedIpv4Octets(a: number, b: number): boolean {
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

function isBlockedWebhookHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host === 'metadata.google.internal' ||
    host === 'metadata.goog'
  ) {
    return true;
  }

  // IPv4-mapped IPv6 in hex form (Node's URL normalizes ::ffff:127.0.0.1 -> ::ffff:7f00:1)
  const ipv4MappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  if (ipv4MappedHex) {
    const hi = parseInt(ipv4MappedHex[1], 16);
    const a = (hi >> 8) & 0xff;
    const b = hi & 0xff;
    return isBlockedIpv4Octets(a, b);
  }

  // IPv4 literal check (including dotted IPv4-mapped IPv6 like ::ffff:127.0.0.1)
  const ipv4Candidate = host.startsWith('::ffff:') ? host.slice('::ffff:'.length) : host;
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ipv4Candidate);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((part) => Number(part));
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) return true;
    return isBlockedIpv4Octets(octets[0], octets[1]);
  }

  // Non-canonical numeric/hex IPv4 literals (defensive)
  if (/^\d+$/.test(host) || /^0x[0-9a-f]+$/.test(host)) {
    const n = Number(host);
    if (!Number.isFinite(n) || n < 0 || n > 0xffffffff) return true;
    const a = (n >>> 24) & 0xff;
    const b = (n >>> 16) & 0xff;
    return isBlockedIpv4Octets(a, b);
  }

  // IPv6 loopback, unspecified, unique-local (fc00::/7), link-local (fe80::/10), multicast (ff00::/8)
  if (host.includes(':')) {
    if (host === '::' || host === '::1' || host === '0:0:0:0:0:0:0:1') return true;
    if (/^(fc|fd|fe[89ab]|ff)[0-9a-f]*:/i.test(host)) return true;
  }
  return false;
}

function parseValidWebhookUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const hostLower = parsed.hostname.toLowerCase();
    if (HTTPS_ONLY_WEBHOOK_HOSTS.has(hostLower) && parsed.protocol !== 'https:') return null;
    if (isBlockedWebhookHost(hostLower)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function redactWebhookSecrets(rawMessage: string, webhookUrl: string): string {
  let clean = rawMessage;
  const trimmedUrl = webhookUrl.trim();
  if (trimmedUrl) {
    clean = clean.split(trimmedUrl).join('[REDACTED_WEBHOOK_URL]');
  }
  clean = clean.replace(/https?:\/\/\S+/gi, '[REDACTED_URL]');
  clean = clean.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]');
  return clean.slice(0, 180);
}

function parseFiniteNumberInput(value: unknown): number | null {
  if (value === null || value === undefined || typeof value === 'boolean') return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function detectWebhookProvider(url: string): WebhookProvider {
  const parsed = parseValidWebhookUrl(url);
  if (!parsed) return 'generic';
  const host = parsed.hostname.toLowerCase();
  if (host === 'api.telegram.org') return 'telegram';
  if (host === 'open.feishu.cn' || host === 'open.larksuite.com') return 'feishu';
  if (host === 'hooks.slack.com') return 'slack';
  return 'generic';
}

export function sanitizeNotificationPreferences(
  raw: Partial<Record<keyof NotificationPreferences, unknown>> | null | undefined,
  current: NotificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES,
): NotificationPreferences {
  const r = raw ?? {};
  const rawMinBps = parseFiniteNumberInput(r.minOpportunityBps);
  const minOpportunityBps =
    rawMinBps !== null
      ? Number(Math.max(0, Math.min(100, rawMinBps)).toFixed(1))
      : current.minOpportunityBps;

  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : current.enabled,
    onOpportunity: typeof r.onOpportunity === 'boolean' ? r.onOpportunity : current.onOpportunity,
    onExecution: typeof r.onExecution === 'boolean' ? r.onExecution : current.onExecution,
    onRisk: typeof r.onRisk === 'boolean' ? r.onRisk : current.onRisk,
    minOpportunityBps,
  };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function levelBadge(level: NotificationLevel): string {
  if (level === 'critical') return '[CRITICAL]';
  if (level === 'warn') return '[WARN]';
  return '[INFO]';
}

export function buildWebhookPayload(
  provider: WebhookProvider,
  event: NotificationInput,
  telegramChatId?: string,
): Record<string, unknown> {
  const netTag = event.network === 'mainnet' ? 'MAINNET' : 'TESTNET';
  const coinPart = event.coin ? ` · ${event.coin}-USD` : '';
  const plainText = `${levelBadge(event.level)} [HyperQuant · ${netTag}${coinPart}] ${event.title}\n${event.message}`;

  if (provider === 'telegram') {
    const htmlText = `<b>${escapeHtml(levelBadge(event.level))} [HyperQuant · ${netTag}${escapeHtml(coinPart)}] ${escapeHtml(event.title)}</b>\n${escapeHtml(event.message)}`;
    return {
      ...(telegramChatId ? { chat_id: telegramChatId } : {}),
      text: htmlText,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    };
  }

  if (provider === 'feishu') {
    return {
      msg_type: 'text',
      content: {
        text: plainText,
      },
    };
  }

  if (provider === 'slack') {
    return {
      text: plainText,
    };
  }

  return {
    source: 'hyperquant-lab',
    timestamp: new Date().toISOString(),
    level: event.level,
    category: event.category,
    network: event.network,
    coin: event.coin ?? null,
    title: event.title,
    message: event.message,
    text: plainText,
  };
}

export interface NotificationServiceOptions {
  getWebhookUrl: () => string;
  getTelegramChatId: () => string;
  fetchImpl?: typeof fetch;
  opportunityCooldownMs?: number;
  maxHistory?: number;
}

export function createNotificationService(opts: NotificationServiceOptions) {
  const fetchFn = opts.fetchImpl ?? fetch;
  const cooldownMs = opts.opportunityCooldownMs ?? 10 * 60_000;
  const maxHistory = opts.maxHistory ?? 40;

  let preferences: NotificationPreferences = { ...DEFAULT_NOTIFICATION_PREFERENCES };
  let history: NotificationHistoryEntry[] = [];
  const lastSentByDedupeKey = new Map<string, number>();

  function shouldSend(event: NotificationInput): boolean {
    if (event.category === 'test') return true;
    if (!preferences.enabled) return false;
    if (event.category === 'opportunity' && !preferences.onOpportunity) return false;
    if (event.category === 'execution' && !preferences.onExecution) return false;
    if (event.category === 'risk' && !preferences.onRisk) return false;
    return true;
  }

  function pushHistory(entry: NotificationHistoryEntry) {
    history = [entry, ...history].slice(0, maxHistory);
  }

  async function send(event: NotificationInput): Promise<NotificationHistoryEntry | null> {
    if (!shouldSend(event)) return null;

    const now = Date.now();
    const rawUrl = opts.getWebhookUrl().trim();
    const id = `notif-${now}-${Math.random().toString(36).slice(2, 7)}`;

    if (!rawUrl) {
      const entry: NotificationHistoryEntry = {
        id,
        timestamp: now,
        category: event.category,
        level: event.level,
        network: event.network,
        coin: event.coin ?? null,
        title: event.title,
        message: event.message,
        delivered: false,
        provider: 'none',
        error: '未配置 ALERT_WEBHOOK_URL',
      };
      pushHistory(entry);
      return entry;
    }

    const parsedUrl = parseValidWebhookUrl(rawUrl);
    if (!parsedUrl) {
      const entry: NotificationHistoryEntry = {
        id,
        timestamp: now,
        category: event.category,
        level: event.level,
        network: event.network,
        coin: event.coin ?? null,
        title: event.title,
        message: event.message,
        delivered: false,
        provider: 'generic',
        error: 'ALERT_WEBHOOK_URL 无效或指向内网/受限地址（需使用公网 http:// 或 https:// Webhook 地址）',
      };
      pushHistory(entry);
      return entry;
    }

    const provider = detectWebhookProvider(rawUrl);
    const telegramChatId = opts.getTelegramChatId().trim();
    if (provider === 'telegram' && !telegramChatId) {
      const entry: NotificationHistoryEntry = {
        id,
        timestamp: now,
        category: event.category,
        level: event.level,
        network: event.network,
        coin: event.coin ?? null,
        title: event.title,
        message: event.message,
        delivered: false,
        provider,
        error: 'Telegram Webhook 缺少 ALERT_TELEGRAM_CHAT_ID',
      };
      pushHistory(entry);
      return entry;
    }

    let prevDedupeTs: number | undefined;
    const useDedupe = Boolean(event.dedupeKey && event.category !== 'test');
    if (useDedupe && event.dedupeKey) {
      if (lastSentByDedupeKey.size > 200) {
        for (const [key, ts] of lastSentByDedupeKey) {
          if (now - ts >= cooldownMs) lastSentByDedupeKey.delete(key);
        }
      }
      prevDedupeTs = lastSentByDedupeKey.get(event.dedupeKey);
      if (prevDedupeTs !== undefined && now - prevDedupeTs < cooldownMs) {
        return null;
      }
      lastSentByDedupeKey.set(event.dedupeKey, now);
    }

    const rollbackDedupe = () => {
      if (!useDedupe || !event.dedupeKey) return;
      if (prevDedupeTs === undefined) lastSentByDedupeKey.delete(event.dedupeKey);
      else lastSentByDedupeKey.set(event.dedupeKey, prevDedupeTs);
    };

    const payload = buildWebhookPayload(provider, event, telegramChatId || undefined);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5_000);
    timer.unref?.();

    try {
      const res = await fetchFn(parsedUrl.toString(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: controller.signal,
      });
      const text = await res.text().catch(() => '');
      if (!res.ok) {
        rollbackDedupe();
        const entry: NotificationHistoryEntry = {
          id,
          timestamp: now,
          category: event.category,
          level: event.level,
          network: event.network,
          coin: event.coin ?? null,
          title: event.title,
          message: event.message,
          delivered: false,
          provider,
          error: redactWebhookSecrets(
            `HTTP ${res.status}${text ? `: ${text.slice(0, 120)}` : ''}`,
            rawUrl,
          ),
        };
        pushHistory(entry);
        return entry;
      }

      // Check provider-specific logical errors even on HTTP 200 (Feishu / Telegram)
      if (text && (provider === 'feishu' || provider === 'telegram')) {
        try {
          const parsedBody = JSON.parse(text) as Record<string, unknown>;
          if (provider === 'feishu') {
            const code = parsedBody.code ?? parsedBody.StatusCode;
            if (typeof code === 'number' && code !== 0) {
              rollbackDedupe();
              const msg = String(parsedBody.msg ?? parsedBody.StatusMessage ?? `code=${code}`);
              const entry: NotificationHistoryEntry = {
                id,
                timestamp: now,
                category: event.category,
                level: event.level,
                network: event.network,
                coin: event.coin ?? null,
                title: event.title,
                message: event.message,
                delivered: false,
                provider,
                error: redactWebhookSecrets(`飞书返回错误: ${msg}`, rawUrl),
              };
              pushHistory(entry);
              return entry;
            }
          } else if (provider === 'telegram' && parsedBody.ok === false) {
            rollbackDedupe();
            const desc = String(parsedBody.description ?? 'Telegram API ok=false');
            const entry: NotificationHistoryEntry = {
              id,
              timestamp: now,
              category: event.category,
              level: event.level,
              network: event.network,
              coin: event.coin ?? null,
              title: event.title,
              message: event.message,
              delivered: false,
              provider,
              error: redactWebhookSecrets(`Telegram 返回错误: ${desc}`, rawUrl),
            };
            pushHistory(entry);
            return entry;
          }
        } catch {
          // Non-JSON 200 response (e.g. Slack "ok")
        }
      }

      const entry: NotificationHistoryEntry = {
        id,
        timestamp: now,
        category: event.category,
        level: event.level,
        network: event.network,
        coin: event.coin ?? null,
        title: event.title,
        message: event.message,
        delivered: true,
        provider,
      };
      pushHistory(entry);
      return entry;
    } catch (err) {
      rollbackDedupe();
      const rawErr = err instanceof Error ? err.message : 'Webhook 网络请求异常';
      const entry: NotificationHistoryEntry = {
        id,
        timestamp: now,
        category: event.category,
        level: event.level,
        network: event.network,
        coin: event.coin ?? null,
        title: event.title,
        message: event.message,
        delivered: false,
        provider,
        error: redactWebhookSecrets(rawErr, rawUrl),
      };
      pushHistory(entry);
      return entry;
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    getStatus() {
      const rawUrl = opts.getWebhookUrl().trim();
      const valid = parseValidWebhookUrl(rawUrl);
      const provider: WebhookProvider | 'none' = valid ? detectWebhookProvider(rawUrl) : 'none';
      return {
        webhookConfigured: Boolean(valid),
        telegramChatIdConfigured: Boolean(opts.getTelegramChatId().trim()),
        provider,
        preferences: { ...preferences },
        history: [...history],
      };
    },
    updatePreferences(raw: Partial<Record<keyof NotificationPreferences, unknown>>) {
      preferences = sanitizeNotificationPreferences(raw, preferences);
      return { ...preferences };
    },
    getPreferences() {
      return { ...preferences };
    },
    send,
  };
}
