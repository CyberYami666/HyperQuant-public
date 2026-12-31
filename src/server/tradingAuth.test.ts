import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTradingAuth,
  isSameOriginRequest,
  tokensMatch,
  type MinimalRequest,
} from './tradingAuth';

interface Captured {
  statusCode: number;
  body: unknown;
  nextCalled: boolean;
}

function invoke(
  handler: ReturnType<typeof createTradingAuth>,
  req: MinimalRequest & { ip?: string },
): Captured {
  const captured: Captured = { statusCode: 200, body: undefined, nextCalled: false };
  const res = {
    status(code: number) {
      captured.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      captured.body = payload;
      return this;
    },
  };
  handler(req as never, res as never, () => {
    captured.nextCalled = true;
  });
  return captured;
}

test('isSameOriginRequest accepts same-host, proxy-forwarded, APP_URL, and embedded iframe same-origin requests while blocking cross-site origins', () => {
  assert.equal(
    isSameOriginRequest(
      { method: 'POST', headers: { host: 'app.example', origin: 'https://app.example' } },
      '',
    ),
    true,
  );
  assert.equal(
    isSameOriginRequest(
      { method: 'POST', headers: { host: 'APP.EXAMPLE:443', origin: 'https://app.example' } },
      '',
    ),
    true,
  );
  assert.equal(
    isSameOriginRequest(
      {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          'x-forwarded-host': 'ais-dev-demo.asia-east1.run.app, proxy.internal',
          origin: 'https://ais-dev-demo.asia-east1.run.app',
          'sec-fetch-site': 'same-origin',
        },
      },
      '',
      true,
    ),
    true,
  );
  // Spoofed X-Forwarded-Host must be rejected when trustProxy is disabled.
  assert.equal(
    isSameOriginRequest(
      {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          'x-forwarded-host': 'evil.example',
          origin: 'https://evil.example',
        },
      },
      '',
      false,
    ),
    false,
  );
  assert.equal(
    isSameOriginRequest(
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3000',
          origin: 'https://ais-dev-demo.asia-east1.run.app',
          'sec-fetch-site': 'cross-site',
        },
      },
      'https://ais-dev-demo.asia-east1.run.app',
    ),
    true,
  );
  // Embedded iframe (e.g. AI Studio preview) where Sec-Fetch-Site is cross-site/same-site
  // even though Origin matches the app's own host.
  assert.equal(
    isSameOriginRequest(
      {
        method: 'POST',
        headers: {
          host: 'ais-dev-demo.asia-east1.run.app',
          origin: 'https://ais-dev-demo.asia-east1.run.app',
          'sec-fetch-site': 'cross-site',
        },
      },
      '',
    ),
    true,
  );
  // Genuine cross-site origins remain rejected.
  assert.equal(
    isSameOriginRequest(
      {
        method: 'POST',
        headers: {
          host: 'app.example',
          origin: 'https://evil.example',
          'sec-fetch-site': 'cross-site',
        },
      },
      'https://app.example',
    ),
    false,
  );
  assert.equal(
    isSameOriginRequest(
      { method: 'POST', headers: { host: 'app.example', 'sec-fetch-site': 'cross-site' } },
      '',
    ),
    false,
  );
  assert.equal(
    isSameOriginRequest(
      { method: 'POST', headers: { host: 'app.example', 'sec-fetch-site': 'same-origin' } },
      '',
    ),
    true,
  );
  // Non-browser clients (curl, server-to-server) send no Origin / Sec-Fetch-Site.
  assert.equal(isSameOriginRequest({ method: 'POST', headers: { host: 'app.example' } }, ''), true);
  // Malformed, null, or non-HTTP origins are always rejected.
  assert.equal(
    isSameOriginRequest({ method: 'POST', headers: { host: 'app.example', origin: 'not-a-url' } }, ''),
    false,
  );
  assert.equal(
    isSameOriginRequest({ method: 'POST', headers: { host: 'app.example', origin: 'null' } }, ''),
    false,
  );
  assert.equal(
    isSameOriginRequest(
      { method: 'POST', headers: { host: 'app.example', origin: 'javascript:alert(1)' } },
      '',
    ),
    false,
  );
});

test('tokensMatch compares exactly and refuses empty values', () => {
  assert.equal(tokensMatch('secret-token', 'secret-token'), true);
  assert.equal(tokensMatch('secret-token', 'secret-tokeN'), false);
  assert.equal(tokensMatch('secret-token', 'secret'), false);
  assert.equal(tokensMatch('', ''), false);
  assert.equal(tokensMatch('secret-token', ''), false);
});

test('createTradingAuth fails closed, allows proxied/iframe same-origin writes with token, rejects cross-site writes, and requires a bearer token', () => {
  const handler = createTradingAuth('server-token', {
    allowedAppUrl: 'https://ais-dev-demo.asia-east1.run.app',
  });

  const crossSite = invoke(handler, {
    method: 'POST',
    headers: { host: 'app.example', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(crossSite.statusCode, 403);
  assert.equal(crossSite.nextCalled, false);

  const iframeSameOriginAuthorized = invoke(handler, {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      origin: 'https://ais-dev-demo.asia-east1.run.app',
      'sec-fetch-site': 'cross-site',
      authorization: 'Bearer server-token',
    },
  });
  assert.equal(iframeSameOriginAuthorized.nextCalled, true);
  assert.equal(iframeSameOriginAuthorized.body, undefined);

  const missingToken = invoke(handler, { method: 'POST', headers: { host: 'app.example' } });
  assert.equal(missingToken.statusCode, 401);
  assert.equal(missingToken.nextCalled, false);

  const wrongToken = invoke(handler, {
    method: 'POST',
    headers: { host: 'app.example', authorization: 'Bearer nope' },
  });
  assert.equal(wrongToken.statusCode, 401);

  const authorized = invoke(handler, {
    method: 'POST',
    headers: { host: 'app.example', authorization: 'Bearer server-token' },
  });
  assert.equal(authorized.nextCalled, true);
  assert.equal(authorized.body, undefined);

  // Disabled deployment: no token configured => every guarded route stays off.
  const disabled = createTradingAuth('', { allowedAppUrl: '' });
  const disabledCall = invoke(disabled, {
    method: 'POST',
    headers: { host: 'app.example', authorization: 'Bearer anything' },
  });
  assert.equal(disabledCall.statusCode, 503);
  assert.equal(disabledCall.nextCalled, false);

  // Reads still require the token (balances must not leak), but are not origin-gated.
  const crossSiteRead = invoke(handler, {
    method: 'GET',
    headers: { host: 'app.example', origin: 'https://evil.example', authorization: 'Bearer server-token' },
  });
  assert.equal(crossSiteRead.nextCalled, true);
});
