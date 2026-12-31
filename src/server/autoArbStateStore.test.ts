import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_AUTO_ARB_CONFIG } from './testnetAutoArb';
import { loadTestnetAutoArbState, saveTestnetAutoArbState } from './autoArbStateStore';

test('autoArbStateStore persists and restores Testnet running state across restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-arb-state-'));
  const filePath = path.join(tmpDir, 'nested', 'state.json');
  try {
    const saved = saveTestnetAutoArbState(
      {
        running: true,
        network: 'testnet',
        config: {
          ...DEFAULT_AUTO_ARB_CONFIG,
          mode: 'auto_alo_harvest',
          intervalSec: 20,
          notionalUsd: 30,
          maxTotalExposureUsd: 200,
        },
      },
      filePath,
    );
    assert.equal(saved, true);

    const loaded = loadTestnetAutoArbState(filePath);
    assert.ok(loaded);
    assert.equal(loaded.running, true);
    assert.equal(loaded.network, 'testnet');
    assert.equal(loaded.config.intervalSec, 20);
    assert.equal(loaded.config.notionalUsd, 30);
    assert.equal(loaded.config.maxTotalExposureUsd, 200);

    // Stopping clears resume state
    saveTestnetAutoArbState(
      {
        running: false,
        network: 'testnet',
        config: DEFAULT_AUTO_ARB_CONFIG,
      },
      filePath,
    );
    assert.equal(loadTestnetAutoArbState(filePath), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('autoArbStateStore refuses to persist Mainnet as auto-resumable (fail-closed)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-arb-mainnet-'));
  const filePath = path.join(tmpDir, 'state.json');
  try {
    saveTestnetAutoArbState(
      {
        running: true,
        network: 'mainnet',
        config: DEFAULT_AUTO_ARB_CONFIG,
      },
      filePath,
    );
    assert.equal(loadTestnetAutoArbState(filePath), null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
