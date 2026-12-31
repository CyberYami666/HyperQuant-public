import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export interface TradingAuditLogger {
  log: (message: string) => void;
  error: (message: string, err: unknown) => void;
}

export function formatTradingAuditLine(
  event: Record<string, unknown>,
  now: Date = new Date(),
): string {
  return JSON.stringify({ ts: now.toISOString(), ...event });
}

export function appendTradingAuditLine(filePath: string, line: string): void {
  const trimmed = filePath.trim();
  if (!trimmed) return;
  const resolvedPath = path.resolve(trimmed);
  mkdirSync(path.dirname(resolvedPath), { recursive: true });
  appendFileSync(resolvedPath, `${line}\n`, { encoding: 'utf8' });
}

export function writeTradingAuditEvent(
  event: Record<string, unknown>,
  options?: {
    auditLogPath?: string;
    now?: Date;
    logger?: TradingAuditLogger;
  },
): string {
  const logger = options?.logger ?? console;
  const line = formatTradingAuditLine(event, options?.now);
  logger.log(`[trading-audit] ${line}`);

  const rawPath =
    options?.auditLogPath !== undefined ? options.auditLogPath : (process.env.TRADING_AUDIT_LOG ?? '');
  const file = rawPath.trim();
  if (!file) return line;

  try {
    appendTradingAuditLine(file, line);
  } catch (err) {
    logger.error('[trading-audit] append failed:', err);
  }
  return line;
}
