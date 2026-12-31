import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWebhookPayload,
  createNotificationService,
  detectWebhookProvider,
  sanitizeNotificationPreferences,
} from './notifications';

test('detectWebhookProvider classifies Telegram, Feishu, Slack, and generic URLs', () => {
  assert.equal(detectWebhookProvider('https://api.telegram.org/bot123/sendMessage'), 'telegram');
  assert.equal(detectWebhookProvider('https://open.feishu.cn/open-apis/bot/v2/hook/abc'), 'feishu');
  assert.equal(detectWebhookProvider('https://hooks.slack.com/services/T0/B0/X'), 'slack');
  assert.equal(detectWebhookProvider('https://example.com/webhook'), 'generic');
});

test('buildWebhookPayload adapts structure for Telegram, Feishu, and Slack', () => {
  const event = {
    category: 'risk' as const,
    level: 'critical' as const,
    network: 'mainnet' as const,
    coin: 'ETH',
    title: '保证金熔断告警',
    message: '保证金占用 > 65%',
  };

  const tg = buildWebhookPayload('telegram', event, '998877');
  assert.equal(tg.chat_id, '998877');
  assert.equal(tg.parse_mode, 'HTML');
  assert.match(String(tg.text), /MAINNET.*ETH-USD/);

  const fs = buildWebhookPayload('feishu', event);
  assert.equal(fs.msg_type, 'text');
  assert.match(String((fs.content as { text: string }).text), /保证金熔断告警/);

  const slack = buildWebhookPayload('slack', event);
  assert.match(String(slack.text), /\[CRITICAL\]/);
});

test('createNotificationService sends webhooks, respects preferences, and deduplicates opportunity alerts', async () => {
  const sentBodies: Array<Record<string, unknown>> = [];
  let webhookUrl = 'https://hooks.slack.com/services/T/B/X';
  const svc = createNotificationService({
    getWebhookUrl: () => webhookUrl,
    getTelegramChatId: () => '',
    opportunityCooldownMs: 60_000,
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response('ok', { status: 200 });
    }) as typeof fetch,
  });

  const first = await svc.send({
    category: 'opportunity',
    level: 'info',
    network: 'testnet',
    coin: 'HYPE',
    title: '高净点差机会',
    message: 'HYPE +8.5 bps',
    dedupeKey: 'opp:testnet:HYPE',
  });
  assert.equal(first?.delivered, true);
  assert.equal(first?.provider, 'slack');
  assert.equal(sentBodies.length, 1);

  // Duplicate within cooldown window is suppressed
  const dup = await svc.send({
    category: 'opportunity',
    level: 'info',
    network: 'testnet',
    coin: 'HYPE',
    title: '高净点差机会',
    message: 'HYPE +8.5 bps',
    dedupeKey: 'opp:testnet:HYPE',
  });
  assert.equal(dup, null);
  assert.equal(sentBodies.length, 1);

  // Disabling onExecution skips execution events
  svc.updatePreferences({ onExecution: false });
  const skipped = await svc.send({
    category: 'execution',
    level: 'info',
    network: 'testnet',
    coin: 'ETH',
    title: '下单完成',
    message: '已挂出双边 ALO',
  });
  assert.equal(skipped, null);

  // Missing webhook records failure gracefully without throwing
  webhookUrl = '';
  const testRes = await svc.send({
    category: 'test',
    level: 'info',
    network: 'testnet',
    title: '测试推送',
    message: 'hello',
  });
  assert.equal(testRes?.delivered, false);
  assert.match(String(testRes?.error), /ALERT_WEBHOOK_URL/);
});

test('sanitizeNotificationPreferences clamps minOpportunityBps safely and ignores null/empty', () => {
  const prefs = sanitizeNotificationPreferences({ minOpportunityBps: 500, onRisk: false });
  assert.equal(prefs.minOpportunityBps, 100);
  assert.equal(prefs.onRisk, false);

  // Empty string or null must keep current value instead of coercing to 0
  const kept = sanitizeNotificationPreferences({ minOpportunityBps: '' }, prefs);
  assert.equal(kept.minOpportunityBps, 100);
  const keptNull = sanitizeNotificationPreferences({ minOpportunityBps: null }, prefs);
  assert.equal(keptNull.minOpportunityBps, 100);
});

test('notifications detect Feishu HTTP-200 error, roll back dedupe on failure, and redact URL secrets', async () => {
  let attempt = 0;
  const svc = createNotificationService({
    getWebhookUrl: () => 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-999',
    getTelegramChatId: () => '',
    opportunityCooldownMs: 60_000,
    fetchImpl: (async () => {
      attempt += 1;
      if (attempt === 1) {
        return new Response(JSON.stringify({ code: 19024, msg: 'Key Words Not Found' }), {
          status: 200,
        });
      }
      if (attempt === 2) {
        throw new Error(
          'fetch failed for https://open.feishu.cn/open-apis/bot/v2/hook/secret-token-999',
        );
      }
      return new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 });
    }) as typeof fetch,
  });

  const first = await svc.send({
    category: 'opportunity',
    level: 'info',
    network: 'mainnet',
    coin: 'ETH',
    title: 'Feishu test',
    message: 'hello',
    dedupeKey: 'opp:mainnet:ETH',
  });
  assert.equal(first?.delivered, false);
  assert.match(String(first?.error), /Key Words Not Found/);

  // Dedupe rolled back on failure, so retry is not suppressed and URL secret is redacted
  const second = await svc.send({
    category: 'opportunity',
    level: 'info',
    network: 'mainnet',
    coin: 'ETH',
    title: 'Feishu test',
    message: 'hello',
    dedupeKey: 'opp:mainnet:ETH',
  });
  assert.equal(second?.delivered, false);
  assert.equal(String(second?.error).includes('secret-token-999'), false);

  const third = await svc.send({
    category: 'opportunity',
    level: 'info',
    network: 'mainnet',
    coin: 'ETH',
    title: 'Feishu test',
    message: 'hello',
    dedupeKey: 'opp:mainnet:ETH',
  });
  assert.equal(third?.delivered, true);
});

test('detectWebhookProvider checks hostname strictly (never fooled by query/path)', () => {
  assert.equal(
    detectWebhookProvider('https://relay.example.com/proxy?target=api.telegram.org'),
    'generic',
  );
  assert.equal(detectWebhookProvider('not-a-valid-url'), 'generic');
});

test('createNotificationService rejects loopback, private network, and cloud metadata webhook URLs', async () => {
  const blockedUrls = [
    'http://127.0.0.1:8080/hook',
    'http://localhost:3000/hook',
    'http://169.254.169.254/latest/meta-data/',
    'http://metadata.google.internal/computeMetadata/v1/',
    'http://10.0.0.5/webhook',
    'http://172.16.1.10/webhook',
    'http://192.168.1.20/webhook',
    'http://[::1]:8080/hook',
    'http://[fe80::1]/hook',
    'file:///etc/passwd',
  ];

  let fetchCalled = 0;
  for (const url of blockedUrls) {
    const svc = createNotificationService({
      getWebhookUrl: () => url,
      getTelegramChatId: () => '',
      fetchImpl: (async () => {
        fetchCalled += 1;
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(svc.getStatus().webhookConfigured, false, `must reject ${url}`);
    const res = await svc.send({
      category: 'test',
      level: 'info',
      network: 'testnet',
      title: 'Blocked test',
      message: 'should not send',
    });
    assert.equal(res?.delivered, false, `must not deliver to ${url}`);
    assert.match(String(res?.error), /无效或指向内网/);
  }
  assert.equal(fetchCalled, 0, 'blocked URLs must never trigger outbound fetch');
});

test('createNotificationService blocks IPv4-mapped IPv6 hex form, non-HTTPS known providers, and sets redirect: error', async () => {
  const blockedUrls = [
    'http://[::ffff:127.0.0.1]:8080/hook',
    'http://[::ffff:7f00:1]/hook',
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::ffff:10.0.0.8]/hook',
    'http://[ff02::1]/hook',
    'http://api.telegram.org/bot123/sendMessage',
    'http://open.feishu.cn/open-apis/bot/v2/hook/abc',
    'http://open.larksuite.com/open-apis/bot/v2/hook/abc',
    'http://hooks.slack.com/services/T0/B0/X',
  ];

  let fetchCalled = 0;
  for (const url of blockedUrls) {
    const svc = createNotificationService({
      getWebhookUrl: () => url,
      getTelegramChatId: () => '12345',
      fetchImpl: (async () => {
        fetchCalled += 1;
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    });
    assert.equal(svc.getStatus().webhookConfigured, false, `must reject ${url}`);
    const res = await svc.send({
      category: 'test',
      level: 'info',
      network: 'testnet',
      title: 'Blocked test',
      message: 'should not send',
    });
    assert.equal(res?.delivered, false, `must not deliver to ${url}`);
  }
  assert.equal(fetchCalled, 0, 'blocked URLs must never trigger outbound fetch');

  // Verify redirect: 'error' is passed for valid outbound webhooks
  let capturedRedirect: RequestInit['redirect'];
  const okSvc = createNotificationService({
    getWebhookUrl: () => 'https://hooks.slack.com/services/T/B/X',
    getTelegramChatId: () => '',
    fetchImpl: (async (_url: unknown, init?: RequestInit) => {
      capturedRedirect = init?.redirect;
      return new Response('ok', { status: 200 });
    }) as typeof fetch,
  });
  const okRes = await okSvc.send({
    category: 'test',
    level: 'info',
    network: 'testnet',
    title: 'Valid test',
    message: 'hello',
  });
  assert.equal(okRes?.delivered, true);
  assert.equal(capturedRedirect, 'error');
});

test('createNotificationService prunes expired dedupe keys after exceeding threshold', async () => {
  const realNow = Date.now;
  let fakeNow = 1_700_000_000_000;
  Date.now = () => fakeNow;
  let calls = 0;
  try {
    const svc = createNotificationService({
      getWebhookUrl: () => 'https://example.com/webhook',
      getTelegramChatId: () => '',
      opportunityCooldownMs: 1_000,
      fetchImpl: (async () => {
        calls += 1;
        return new Response('ok', { status: 200 });
      }) as typeof fetch,
    });

    for (let i = 0; i < 205; i++) {
      await svc.send({
        category: 'opportunity',
        level: 'info',
        network: 'testnet',
        coin: 'ETH',
        title: `opp ${i}`,
        message: 'msg',
        dedupeKey: `k:${i}`,
      });
    }
    assert.equal(calls, 205);

    // Advance past cooldown and confirm expired entries are cleanly pruned and resend succeeds
    fakeNow += 5_000;
    const resent = await svc.send({
      category: 'opportunity',
      level: 'info',
      network: 'testnet',
      coin: 'ETH',
      title: 'opp 0 retry',
      message: 'msg',
      dedupeKey: 'k:0',
    });
    assert.equal(resent?.delivered, true);
    assert.equal(calls, 206);
  } finally {
    Date.now = realNow;
  }
});


