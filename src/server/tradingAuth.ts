import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface MinimalRequest {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}

function normalizeHostHeader(value: string | string[] | undefined): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== 'string') return '';
  const first = raw.split(',')[0]?.trim().toLowerCase() ?? '';
  if (!first) return '';
  if (first.endsWith(':443') || first.endsWith(':80')) {
    return first.slice(0, first.lastIndexOf(':'));
  }
  return first;
}

function extractUrlHost(rawUrl: string | undefined): string {
  if (!rawUrl || !rawUrl.trim()) return '';
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.host.toLowerCase();
  } catch {
    return '';
  }
}

/**
 * Allows same-origin browser requests—including behind reverse proxies (X-Forwarded-Host /
 * APP_URL) and inside embedded preview iframes where Sec-Fetch-Site may be cross-site even
 * when Origin matches the app's own host—while rejecting genuine cross-site origins and
 * malformed Origin headers on state-changing trading routes.
 */
export function isSameOriginRequest(
  req: MinimalRequest,
  allowedAppUrl: string | undefined = process.env.APP_URL,
  trustProxy = false,
): boolean {
  const originHeader = req.headers.origin;
  const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  const fetchSiteHeader = req.headers['sec-fetch-site'];
  const fetchSite = (Array.isArray(fetchSiteHeader) ? fetchSiteHeader[0] : fetchSiteHeader)
    ?.trim()
    .toLowerCase();

  if (typeof origin === 'string' && origin.trim().length > 0) {
    const originHost = extractUrlHost(origin);
    if (!originHost) return false;

    const allowedHosts = new Set<string>();
    const host = normalizeHostHeader(req.headers.host);
    if (host) allowedHosts.add(host);
    if (trustProxy) {
      const forwardedHost = normalizeHostHeader(req.headers['x-forwarded-host']);
      if (forwardedHost) allowedHosts.add(forwardedHost);
    }
    const appHost = extractUrlHost(allowedAppUrl);
    if (appHost) allowedHosts.add(appHost);

    return allowedHosts.has(originHost);
  }

  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return false;
  }
  return true;
}

export function readBearerToken(req: MinimalRequest): string {
  const header = req.headers.authorization;
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string' || !value.startsWith('Bearer ')) return '';
  return value.slice(7).trim();
}

export function tokensMatch(expected: string, provided: string): boolean {
  if (!expected || !provided) return false;
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  return providedBuf.length === expectedBuf.length && timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Guards every route that can sign orders or expose account balances.
 * Fails closed: without a configured token the endpoints stay disabled, so a
 * misconfigured deployment cannot execute trades.
 */
export function createTradingAuth(
  expectedToken: string,
  options?: { allowedAppUrl?: string; trustProxy?: boolean },
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const allowedAppUrl = options?.allowedAppUrl ?? process.env.APP_URL;
    const trustProxy = Boolean(options?.trustProxy);
    if (!SAFE_HTTP_METHODS.has(req.method) && !isSameOriginRequest(req, allowedAppUrl, trustProxy)) {
      return res.status(403).json({
        error: '跨站请求已被拒绝，请确认在应用同源页面内发起交易操作。',
      });
    }
    if (!expectedToken) {
      return res.status(503).json({
        error: '交易与账户接口未启用：请在服务端配置 TRADING_API_TOKEN 环境变量后重试。',
      });
    }
    const provided = readBearerToken({ method: req.method, headers: req.headers });
    if (!tokensMatch(expectedToken, provided)) {
      return res.status(401).json({
        error: '缺少或无效的交易令牌（Authorization: Bearer <TRADING_API_TOKEN>）。',
      });
    }
    return next();
  };
}
