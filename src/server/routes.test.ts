/**
 * Route-level tests for server.ts. These exercise the real middleware chain (security headers,
 * rate limiting, trading auth, JSON error handling) against a live ephemeral-port server.
 *
 * Only routes that answer without calling Hyperliquid are covered on purpose: the suite must
 * stay offline and deterministic. Upstream-dependent routes are covered by their module tests.
 */
process.env.NODE_ENV = 'production';
process.env.PORT = '0';
process.env.TRADING_API_TOKEN = 'route-test-token';
delete process.env.HL_MAIN_ADDRESS;
delete process.env.HL_AGENT_PRIVATE_KEY;
delete process.env.GEMINI_API_KEY;
delete process.env.TRADING_AUDIT_LOG;

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

// Imported dynamically so the env above is in place before server.ts reads it at module scope.
const { startServer } = await import('../../server.ts');
const { server } = await startServer();
const port = (server.address() as AddressInfo).port;
const BASE = `http://127.0.0.1:${port}`;
const ORIGIN = `http://127.0.0.1:${port}`;
const AUTH = { authorization: 'Bearer route-test-token' };

after(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

test('health endpoint reports operational state without leaking credentials', async () => {
  const res = await fetch(`${BASE}/api/health`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-powered-by'), null);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);

  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.env, 'production');
  assert.equal(body.tradingTokenConfigured, true);
  assert.equal(body.hlMainConfigured, false);
  assert.equal(body.hlMainAddressMasked, null);
  assert.equal(body.webhookConfigured, false);
  // The token itself must never be echoed back in any field.
  assert.equal(JSON.stringify(body).includes('route-test-token'), false);
});

test('every /api response advertises the rate-limit budget', async () => {
  const res = await fetch(`${BASE}/api/health`);
  assert.equal(res.headers.get('x-ratelimit-limit'), '120');
  assert.ok(Number(res.headers.get('x-ratelimit-remaining')) >= 0);
});

test('unknown /api routes return a JSON 404 instead of the SPA shell', async () => {
  const res = await fetch(`${BASE}/api/does-not-exist`);
  assert.equal(res.status, 404);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const body = await res.json();
  assert.equal(body.error, 'API endpoint not found');
});

test('malformed JSON bodies are rejected with a JSON 400', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/testnet-smoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: '{not json',
  });
  assert.equal(res.status, 400);
  assert.match(res.headers.get('content-type') ?? '', /application\/json/);
  const body = await res.json();
  assert.match(body.error, /JSON 格式无效/);
});

test('trading routes fail closed without a bearer token', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/testnet-smoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ coin: 'ETH' }),
  });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.match(body.error, /Bearer/);
});

test('trading routes reject a wrong bearer token', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/testnet-arb/flatten`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      authorization: 'Bearer wrong-token',
    },
    body: '{}',
  });
  assert.equal(res.status, 401);
});

test('cross-site writes are rejected even with a valid token', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/testnet-arb/flatten`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'https://evil.example',
      'sec-fetch-site': 'cross-site',
      ...AUTH,
    },
    body: '{}',
  });
  assert.equal(res.status, 403);
  const body = await res.json();
  assert.match(body.error, /跨站请求已被拒绝/);
});

test('an authorised same-origin write reaches the handler and reports missing credentials', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/testnet-arb/flatten`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      ...AUTH,
    },
    body: '{}',
  });
  // Auth passed; the handler itself refuses to act without HL_MAIN_ADDRESS / HL_AGENT_PRIVATE_KEY.
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /HL_MAIN_ADDRESS|HL_AGENT_PRIVATE_KEY/);
});

test('account endpoint stays behind the trading token', async () => {
  const unauth = await fetch(`${BASE}/api/hyperliquid/testnet-account`);
  assert.equal(unauth.status, 401, '/api/hyperliquid/testnet-account must not answer without a token');

  const account = await fetch(`${BASE}/api/hyperliquid/testnet-account`, { headers: AUTH });
  assert.equal(account.status, 200);
  assert.equal((await account.json()).configured, false);
});

test('positions endpoint validates a user-supplied watch address', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/positions?address=not-an-address`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /42 位以太坊地址/);
});

test('positions endpoint degrades to unconfigured without touching the network', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/positions`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.configured, false);
  assert.equal(body.addressSource, 'none');
  assert.match(body.error, /HL_MAIN_ADDRESS/);
});

test('account-history endpoint validates watch address, degrades when unconfigured, and enforces bearer auth for env address', async () => {
  const invalidRes = await fetch(`${BASE}/api/hyperliquid/account-history?address=bad-addr`);
  assert.equal(invalidRes.status, 400);
  const invalidBody = await invalidRes.json();
  assert.match(invalidBody.error, /42 位以太坊地址/);

  const unconfiguredRes = await fetch(`${BASE}/api/hyperliquid/account-history`);
  assert.equal(unconfiguredRes.status, 200);
  const unconfiguredBody = await unconfiguredRes.json();
  assert.equal(unconfiguredBody.configured, false);
  assert.equal(unconfiguredBody.addressSource, 'none');
  assert.equal(Array.isArray(unconfiguredBody.fills), true);
  assert.equal(Array.isArray(unconfiguredBody.realizedCurve), true);

  const prevAddr = process.env.HL_MAIN_ADDRESS;
  process.env.HL_MAIN_ADDRESS = '0x1111111111111111111111111111111111111111';
  try {
    const unauthRes = await fetch(`${BASE}/api/hyperliquid/account-history`);
    assert.equal(unauthRes.status, 401);
  } finally {
    if (prevAddr === undefined) delete process.env.HL_MAIN_ADDRESS;
    else process.env.HL_MAIN_ADDRESS = prevAddr;
  }
});

test('ai advice refuses to run without a configured key instead of calling out', async () => {
  const res = await fetch(`${BASE}/api/ai/strategy-advice`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ params: { coin: 'ETH' }, kpis: {} }),
  });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.match(body.error, /GEMINI_API_KEY/);
});

test('health exposes allowMainnetTrading=false by default and account supports network=mainnet', async () => {
  const healthRes = await fetch(`${BASE}/api/health`);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.allowMainnetTrading, false);

  const accountRes = await fetch(`${BASE}/api/hyperliquid/testnet-account?network=mainnet`, {
    headers: AUTH,
  });
  assert.equal(accountRes.status, 200);
  const account = await accountRes.json();
  assert.equal(account.network, 'mainnet');
  assert.equal(account.configured, false);
});

test('mainnet trading write routes fail closed with 403 unless ALLOW_MAINNET_TRADING=true', async () => {
  const writeRoutes = [
    '/api/hyperliquid/testnet-smoke',
    '/api/hyperliquid/testnet-arb/execute',
    '/api/hyperliquid/testnet-arb/flatten',
    '/api/hyperliquid/testnet-arb/pair-deploy',
    '/api/hyperliquid/testnet-arb/harvest',
    '/api/hyperliquid/testnet-arb/auto/start',
    '/api/hyperliquid/testnet-arb/auto/tick',
  ];

  const headers = {
    'content-type': 'application/json',
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    ...AUTH,
  };

  for (const path of writeRoutes) {
    const res = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ network: 'mainnet' }),
    });
    assert.equal(res.status, 403, `${path} must block mainnet writes when ALLOW_MAINNET_TRADING is disabled`);
    const body = await res.json();
    assert.equal(body.ok, false);
    assert.match(body.error, /ALLOW_MAINNET_TRADING/);
  }

  // Enabling ALLOW_MAINNET_TRADING allows mainnet write to pass the gate and reach credential validation.
  const prev = process.env.ALLOW_MAINNET_TRADING;
  process.env.ALLOW_MAINNET_TRADING = 'true';
  try {
    const allowedRes = await fetch(`${BASE}/api/hyperliquid/testnet-arb/flatten`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ network: 'mainnet' }),
    });
    assert.equal(allowedRes.status, 400);
    const allowedBody = await allowedRes.json();
    assert.match(allowedBody.error, /HL_MAIN_ADDRESS|HL_AGENT_PRIVATE_KEY/);
  } finally {
    if (prev === undefined) delete process.env.ALLOW_MAINNET_TRADING;
    else process.env.ALLOW_MAINNET_TRADING = prev;
  }
});

test('deep-eval validates coin symbol before touching upstream', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/deep-eval/INVALID!!?network=testnet`);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /无效的交易标的符号/);
});

test('notification routes enforce auth, update preferences, and report missing webhook URL cleanly', async () => {
  const unauth = await fetch(`${BASE}/api/notifications/status`);
  assert.equal(unauth.status, 401);

  const statusRes = await fetch(`${BASE}/api/notifications/status`, { headers: AUTH });
  assert.equal(statusRes.status, 200);
  const statusBody = await statusRes.json();
  assert.equal(statusBody.ok, true);
  assert.equal(statusBody.webhookConfigured, false);
  assert.equal(statusBody.provider, 'none');

  const writeHeaders = {
    'content-type': 'application/json',
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    ...AUTH,
  };

  const configRes = await fetch(`${BASE}/api/notifications/config`, {
    method: 'POST',
    headers: writeHeaders,
    body: JSON.stringify({
      enabled: true,
      onOpportunity: false,
      onExecution: true,
      onRisk: true,
      minOpportunityBps: 7.5,
    }),
  });
  assert.equal(configRes.status, 200);
  const configBody = await configRes.json();
  assert.equal(configBody.ok, true);
  assert.equal(configBody.preferences.onOpportunity, false);
  assert.equal(configBody.preferences.minOpportunityBps, 7.5);

  const testRes = await fetch(`${BASE}/api/notifications/test`, {
    method: 'POST',
    headers: writeHeaders,
    body: JSON.stringify({ network: 'testnet' }),
  });
  assert.equal(testRes.status, 400);
  const testBody = await testRes.json();
  assert.equal(testBody.ok, false);
  assert.match(testBody.error, /ALERT_WEBHOOK_URL/);
});

test('mainnet auto/start allows scan_only mode without ALLOW_MAINNET_TRADING (only reaching credential check)', async () => {
  const headers = {
    'content-type': 'application/json',
    origin: ORIGIN,
    'sec-fetch-site': 'same-origin',
    ...AUTH,
  };
  const res = await fetch(`${BASE}/api/hyperliquid/testnet-arb/auto/start`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ network: 'mainnet', mode: 'scan_only' }),
  });
  // Must NOT be 403 gated; passes straight to credential check (400 because HL_MAIN_ADDRESS is unset in test env)
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.error, /HL_MAIN_ADDRESS/);
});

test('harvest rejects malformed coin symbols with HTTP 400 instead of silently trading ETH', async () => {
  const prevMain = process.env.HL_MAIN_ADDRESS;
  const prevKey = process.env.HL_AGENT_PRIVATE_KEY;
  process.env.HL_MAIN_ADDRESS = '0x1111111111111111111111111111111111111111';
  process.env.HL_AGENT_PRIVATE_KEY =
    '0x2222222222222222222222222222222222222222222222222222222222222222';
  try {
    const res = await fetch(`${BASE}/api/hyperliquid/testnet-arb/harvest`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        'sec-fetch-site': 'same-origin',
        ...AUTH,
      },
      body: JSON.stringify({ network: 'testnet', coin: 'INVALID!!' }),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.match(body.error, /无效的交易标的符号/);
  } finally {
    if (prevMain === undefined) delete process.env.HL_MAIN_ADDRESS;
    else process.env.HL_MAIN_ADDRESS = prevMain;
    if (prevKey === undefined) delete process.env.HL_AGENT_PRIVATE_KEY;
    else process.env.HL_AGENT_PRIVATE_KEY = prevKey;
  }
});

test('health webhookConfigured rejects private/metadata URLs and accepts valid public webhooks', async () => {
  const prevUrl = process.env.ALERT_WEBHOOK_URL;
  try {
    process.env.ALERT_WEBHOOK_URL = 'http://169.254.169.254/latest/meta-data/';
    const blockedRes = await fetch(`${BASE}/api/health`);
    assert.equal(blockedRes.status, 200);
    assert.equal((await blockedRes.json()).webhookConfigured, false);

    process.env.ALERT_WEBHOOK_URL = 'https://hooks.slack.com/services/T000/B000/XXXX';
    const validRes = await fetch(`${BASE}/api/health`);
    assert.equal(validRes.status, 200);
    assert.equal((await validRes.json()).webhookConfigured, true);
  } finally {
    if (prevUrl === undefined) delete process.env.ALERT_WEBHOOK_URL;
    else process.env.ALERT_WEBHOOK_URL = prevUrl;
  }
});

test('auto/tick rejects missing server credentials with HTTP 400 instead of returning ok=true', async () => {
  const res = await fetch(`${BASE}/api/hyperliquid/testnet-arb/auto/tick`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: ORIGIN,
      'sec-fetch-site': 'same-origin',
      ...AUTH,
    },
    body: JSON.stringify({ network: 'testnet', mode: 'scan_only' }),
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.match(body.error, /HL_MAIN_ADDRESS/);
});


