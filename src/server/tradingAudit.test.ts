import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appendTradingAuditLine,
  formatTradingAuditLine,
  writeTradingAuditEvent,
} from './tradingAudit';

test('appendTradingAuditLine creates missing parent directories recursively and appends NDJSON lines', () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'hq-audit-'));
  try {
    const logPath = path.join(tmpRoot, 'logs', 'nested', 'trading_audit.log');
    assert.equal(existsSync(path.dirname(logPath)), false);

    appendTradingAuditLine(logPath, '{"action":"scan","ok":true}');
    appendTradingAuditLine(logPath, '{"action":"quote_alo","ok":true}');

    const lines = readFileSync(logPath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.deepEqual(JSON.parse(lines[0]), { action: 'scan', ok: true });
    assert.deepEqual(JSON.parse(lines[1]), { action: 'quote_alo', ok: true });
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('appendTradingAuditLine recreates directory if removed between writes', () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'hq-audit-recreate-'));
  try {
    const logDir = path.join(tmpRoot, 'logs');
    const logPath = path.join(logDir, 'trading_audit.log');

    appendTradingAuditLine(logPath, '{"step":1}');
    rmSync(logDir, { recursive: true, force: true });
    assert.equal(existsSync(logDir), false);

    appendTradingAuditLine(logPath, '{"step":2}');
    const content = readFileSync(logPath, 'utf8').trim();
    assert.equal(content, '{"step":2}');
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('writeTradingAuditEvent formats timestamp, logs to stdout, and writes audit file without errors', () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'hq-audit-event-'));
  try {
    const logPath = path.join(tmpRoot, 'logs', 'trading_audit.log');
    const logs: string[] = [];
    const errors: unknown[] = [];
    const fixedDate = new Date('2026-11-29T01:42:33.000Z');

    const line = writeTradingAuditEvent(
      { action: 'auto_tick', network: 'testnet', ok: true },
      {
        auditLogPath: logPath,
        now: fixedDate,
        logger: {
          log: (msg) => logs.push(msg),
          error: (msg, err) => errors.push([msg, err]),
        },
      },
    );

    assert.equal(errors.length, 0);
    assert.equal(logs.length, 1);
    assert.equal(logs[0], `[trading-audit] ${line}`);
    assert.equal(
      line,
      formatTradingAuditLine({ action: 'auto_tick', network: 'testnet', ok: true }, fixedDate),
    );
    assert.equal(readFileSync(logPath, 'utf8'), `${line}\n`);
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('writeTradingAuditEvent catches unrecoverable filesystem errors without throwing', () => {
  const tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'hq-audit-err-'));
  try {
    // Passing a directory path as the file path triggers EISDIR on appendFileSync.
    const errors: string[] = [];
    writeTradingAuditEvent(
      { action: 'flatten', ok: true },
      {
        auditLogPath: tmpRoot,
        logger: {
          log: () => {},
          error: (msg) => errors.push(msg),
        },
      },
    );
    assert.equal(errors.length, 1);
    assert.equal(errors[0], '[trading-audit] append failed:');
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true });
  }
});
