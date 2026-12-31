import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_AUTO_ARB_CONFIG,
  sanitizeAutoArbConfig,
  type AutoArbConfig,
} from './testnetAutoArb';

export interface PersistedTestnetAutoArbState {
  running: boolean;
  network: 'testnet';
  config: AutoArbConfig;
  manuallyStopped?: boolean;
  updatedAt: number;
}

export interface TestnetAutoArbBootPolicy {
  shouldStart: boolean;
  reason: 'resume' | 'autonomous_default' | 'manual_stop';
  config: AutoArbConfig;
}

const DEFAULT_STATE_PATH = path.resolve(process.cwd(), 'logs', 'auto_arb_state.json');

export function resolveAutoArbStatePath(customPath?: string): string {
  return customPath?.trim() ? path.resolve(customPath.trim()) : DEFAULT_STATE_PATH;
}

/**
 * Persists Testnet auto-arb running state so server restarts resume smoothly.
 * Mainnet is intentionally never persisted as running (fail-closed safety invariant).
 */
export function saveTestnetAutoArbState(
  input: {
    running: boolean;
    network: 'mainnet' | 'testnet';
    config: AutoArbConfig;
    manuallyStopped?: boolean;
  },
  customPath?: string,
): boolean {
  const filePath = resolveAutoArbStatePath(customPath);
  const shouldResume = input.running && input.network === 'testnet';
  const payload: PersistedTestnetAutoArbState = {
    running: shouldResume,
    network: 'testnet',
    config: sanitizeAutoArbConfig(input.config),
    ...(input.manuallyStopped !== undefined ? { manuallyStopped: input.manuallyStopped } : {}),
    updatedAt: Date.now(),
  };

  try {
    const dir = path.dirname(filePath);
    if (dir && dir !== '.') {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(filePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return true;
  } catch (err) {
    console.warn('[auto-arb-state] save failed:', err);
    return false;
  }
}

export function loadTestnetAutoArbState(customPath?: string): PersistedTestnetAutoArbState | null {
  const filePath = resolveAutoArbStatePath(customPath);
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedTestnetAutoArbState> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.running !== true || parsed.network !== 'testnet') return null;
    return {
      running: true,
      network: 'testnet',
      config: sanitizeAutoArbConfig(parsed.config),
      updatedAt: Number.isFinite(Number(parsed.updatedAt)) ? Number(parsed.updatedAt) : Date.now(),
    };
  } catch {
    return null;
  }
}

/**
 * Determines whether the server should auto-start Testnet arbitrage on boot.
 * - Starts automatically when no state file exists yet (zero-manual-trigger default).
 * - Resumes with saved config when persisted as running on Testnet.
 * - Stays stopped only when the operator explicitly stopped it (manuallyStopped: true).
 */
export function loadTestnetAutoArbBootPolicy(customPath?: string): TestnetAutoArbBootPolicy {
  const filePath = resolveAutoArbStatePath(customPath);
  try {
    if (!fs.existsSync(filePath)) {
      return {
        shouldStart: true,
        reason: 'autonomous_default',
        config: { ...DEFAULT_AUTO_ARB_CONFIG },
      };
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<PersistedTestnetAutoArbState> | null;
    if (!parsed || typeof parsed !== 'object') {
      return {
        shouldStart: true,
        reason: 'autonomous_default',
        config: { ...DEFAULT_AUTO_ARB_CONFIG },
      };
    }
    const config = sanitizeAutoArbConfig(parsed.config);
    if (parsed.manuallyStopped === true || (parsed.running === false && parsed.network === 'testnet')) {
      return {
        shouldStart: false,
        reason: 'manual_stop',
        config,
      };
    }
    if (parsed.running === true && parsed.network === 'testnet') {
      return {
        shouldStart: true,
        reason: 'resume',
        config,
      };
    }
    return {
      shouldStart: true,
      reason: 'autonomous_default',
      config,
    };
  } catch {
    return {
      shouldStart: true,
      reason: 'autonomous_default',
      config: { ...DEFAULT_AUTO_ARB_CONFIG },
    };
  }
}
