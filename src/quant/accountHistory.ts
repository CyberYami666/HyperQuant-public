export type AccountHistoryNetwork = 'mainnet' | 'testnet';
export type AccountPortfolioScope = 'total' | 'perp';
export type AccountPortfolioTimeframe = 'day' | 'week' | 'month' | 'allTime';

export interface PortfolioSeriesPoint {
  timestamp: number;
  accountValueUsd: number;
  pnlUsd: number;
}

export interface PortfolioPeriodSummary {
  timeframe: AccountPortfolioTimeframe;
  scope: AccountPortfolioScope;
  volumeUsd: number;
  startAccountValueUsd: number;
  endAccountValueUsd: number;
  accountChangeUsd: number;
  latestPnlUsd: number;
  minAccountValueUsd: number;
  maxAccountValueUsd: number;
  maxDrawdownUsd: number;
  points: PortfolioSeriesPoint[];
}

export interface NormalizedFillRecord {
  id: string;
  time: number;
  coin: string;
  side: 'buy' | 'sell';
  dir: string;
  px: number;
  sz: number;
  notionalUsd: number;
  closedPnlUsd: number;
  feeUsd: number;
  netPnlUsd: number;
  isMaker: boolean;
  isClosing: boolean;
  oid: number;
}

export interface NormalizedFundingRecord {
  id: string;
  time: number;
  coin: string;
  usdc: number;
  szi: number;
  fundingRate: number;
}

export interface NormalizedLedgerRecord {
  id: string;
  time: number;
  type: string;
  typeLabel: string;
  token: string;
  amount: number;
  usdcValue: number;
  feeUsd: number;
  summary: string;
}

export interface CumulativeRealizedPoint {
  timestamp: number;
  cumTradePnlUsd: number;
  cumFundingUsd: number;
  cumFeesUsd: number;
  cumNetProfitUsd: number;
  eventKind: 'fill' | 'funding';
  coin: string;
}

export interface CoinPnlBreakdownRow {
  coin: string;
  fillsCount: number;
  closingFillsCount: number;
  winningClosesCount: number;
  winRatePct: number;
  volumeUsd: number;
  closedPnlUsd: number;
  fundingUsd: number;
  feesUsd: number;
  netProfitUsd: number;
}

export interface AccountHistoryOverviewStats {
  totalFillsCount: number;
  closingFillsCount: number;
  winningClosesCount: number;
  winRatePct: number;
  makerFillsCount: number;
  makerSharePct: number;
  totalVolumeUsd: number;
  totalClosedPnlUsd: number;
  totalFundingUsd: number;
  totalFeesUsd: number;
  totalNetRealizedUsd: number;
  fundingEventsCount: number;
  ledgerEventsCount: number;
}

export interface AccountHistoryResponse {
  ok: boolean;
  configured: boolean;
  network: AccountHistoryNetwork;
  addressSource: 'env' | 'watch' | 'none';
  addressMasked: string | null;
  checkedAt: number;
  latencyMs: number;
  portfolio: {
    total: Record<AccountPortfolioTimeframe, PortfolioPeriodSummary>;
    perp: Record<AccountPortfolioTimeframe, PortfolioPeriodSummary>;
  };
  stats: AccountHistoryOverviewStats;
  realizedCurve: CumulativeRealizedPoint[];
  coinBreakdown: CoinPnlBreakdownRow[];
  fills: NormalizedFillRecord[];
  funding: NormalizedFundingRecord[];
  ledger: NormalizedLedgerRecord[];
  error?: string;
}

function toFiniteNumber(value: unknown, fallback = 0): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function round(value: number, digits = 4): number {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function emptyPeriodSummary(
  scope: AccountPortfolioScope,
  timeframe: AccountPortfolioTimeframe,
): PortfolioPeriodSummary {
  return {
    timeframe,
    scope,
    volumeUsd: 0,
    startAccountValueUsd: 0,
    endAccountValueUsd: 0,
    accountChangeUsd: 0,
    latestPnlUsd: 0,
    minAccountValueUsd: 0,
    maxAccountValueUsd: 0,
    maxDrawdownUsd: 0,
    points: [],
  };
}

export function normalizePortfolioHistory(
  rawPortfolio: unknown,
): AccountHistoryResponse['portfolio'] {
  const result: AccountHistoryResponse['portfolio'] = {
    total: {
      day: emptyPeriodSummary('total', 'day'),
      week: emptyPeriodSummary('total', 'week'),
      month: emptyPeriodSummary('total', 'month'),
      allTime: emptyPeriodSummary('total', 'allTime'),
    },
    perp: {
      day: emptyPeriodSummary('perp', 'day'),
      week: emptyPeriodSummary('perp', 'week'),
      month: emptyPeriodSummary('perp', 'month'),
      allTime: emptyPeriodSummary('perp', 'allTime'),
    },
  };

  if (!Array.isArray(rawPortfolio)) return result;

  const keyMap: Record<
    string,
    { scope: AccountPortfolioScope; timeframe: AccountPortfolioTimeframe }
  > = {
    day: { scope: 'total', timeframe: 'day' },
    week: { scope: 'total', timeframe: 'week' },
    month: { scope: 'total', timeframe: 'month' },
    allTime: { scope: 'total', timeframe: 'allTime' },
    perpDay: { scope: 'perp', timeframe: 'day' },
    perpWeek: { scope: 'perp', timeframe: 'week' },
    perpMonth: { scope: 'perp', timeframe: 'month' },
    perpAllTime: { scope: 'perp', timeframe: 'allTime' },
  };

  for (const entry of rawPortfolio) {
    if (!Array.isArray(entry) || entry.length < 2) continue;
    const rawKey = String(entry[0] ?? '');
    const mapping = keyMap[rawKey];
    if (!mapping) continue;

    const payload = entry[1] as {
      accountValueHistory?: Array<[number, string | number]>;
      pnlHistory?: Array<[number, string | number]>;
      vlm?: string | number;
    } | null;
    if (!payload || typeof payload !== 'object') continue;

    const acctRaw = Array.isArray(payload.accountValueHistory) ? payload.accountValueHistory : [];
    const pnlRaw = Array.isArray(payload.pnlHistory) ? payload.pnlHistory : [];

    const pnlByTs = new Map<number, number>();
    for (const row of pnlRaw) {
      if (!Array.isArray(row) || row.length < 2) continue;
      const ts = toFiniteNumber(row[0], -1);
      if (ts > 0) pnlByTs.set(ts, toFiniteNumber(row[1], 0));
    }

    const points: PortfolioSeriesPoint[] = [];
    for (let i = 0; i < acctRaw.length; i += 1) {
      const row = acctRaw[i];
      if (!Array.isArray(row) || row.length < 2) continue;
      const ts = toFiniteNumber(row[0], -1);
      if (ts <= 0) continue;
      const accountValueUsd = round(toFiniteNumber(row[1], 0), 4);
      const fallbackPnl = pnlRaw[i] ? toFiniteNumber(pnlRaw[i][1], 0) : 0;
      const pnlUsd = round(pnlByTs.get(ts) ?? fallbackPnl, 4);
      points.push({ timestamp: ts, accountValueUsd, pnlUsd });
    }
    points.sort((a, b) => a.timestamp - b.timestamp);

    let minAccountValueUsd = points.length > 0 ? points[0].accountValueUsd : 0;
    let maxAccountValueUsd = points.length > 0 ? points[0].accountValueUsd : 0;
    let peakPnl = points.length > 0 ? points[0].pnlUsd : 0;
    let maxDrawdownUsd = 0;

    for (const pt of points) {
      if (pt.accountValueUsd < minAccountValueUsd) minAccountValueUsd = pt.accountValueUsd;
      if (pt.accountValueUsd > maxAccountValueUsd) maxAccountValueUsd = pt.accountValueUsd;
      if (pt.pnlUsd > peakPnl) peakPnl = pt.pnlUsd;
      const dd = peakPnl - pt.pnlUsd;
      if (dd > maxDrawdownUsd) maxDrawdownUsd = dd;
    }

    const first = points[0];
    const last = points[points.length - 1];
    result[mapping.scope][mapping.timeframe] = {
      timeframe: mapping.timeframe,
      scope: mapping.scope,
      volumeUsd: round(toFiniteNumber(payload.vlm, 0), 2),
      startAccountValueUsd: first ? round(first.accountValueUsd, 2) : 0,
      endAccountValueUsd: last ? round(last.accountValueUsd, 2) : 0,
      accountChangeUsd: first && last ? round(last.accountValueUsd - first.accountValueUsd, 4) : 0,
      latestPnlUsd: last ? round(last.pnlUsd, 4) : 0,
      minAccountValueUsd: round(minAccountValueUsd, 2),
      maxAccountValueUsd: round(maxAccountValueUsd, 2),
      maxDrawdownUsd: round(maxDrawdownUsd, 4),
      points,
    };
  }

  return result;
}

export function normalizeAccountFills(rawFills: unknown): NormalizedFillRecord[] {
  if (!Array.isArray(rawFills)) return [];
  const records: NormalizedFillRecord[] = [];
  for (let i = 0; i < rawFills.length; i += 1) {
    const f = rawFills[i] as Record<string, unknown> | null;
    if (!f || typeof f !== 'object') continue;
    const coin = String(f.coin ?? '').trim();
    const time = toFiniteNumber(f.time, 0);
    if (!coin || time <= 0) continue;

    const px = toFiniteNumber(f.px, 0);
    const sz = Math.abs(toFiniteNumber(f.sz, 0));
    const closedPnlUsd = toFiniteNumber(f.closedPnl, 0);
    const feeToken = String(f.feeToken ?? 'USDC').toUpperCase();
    const feeUsd = !feeToken || feeToken === 'USDC' ? toFiniteNumber(f.fee, 0) : 0;
    const dir = String(f.dir ?? '').trim() || (String(f.side ?? '') === 'B' ? 'Buy' : 'Sell');
    const isClosing = Math.abs(closedPnlUsd) > 1e-9 || /^close/i.test(dir);
    const oid = toFiniteNumber(f.oid, 0);
    const tid = f.tid !== undefined && f.tid !== null ? String(f.tid) : `${time}-${oid}-${i}`;

    records.push({
      id: `fill-${tid}`,
      time,
      coin,
      side: String(f.side ?? '') === 'B' ? 'buy' : 'sell',
      dir,
      px,
      sz,
      notionalUsd: round(px * sz, 2),
      closedPnlUsd: round(closedPnlUsd, 4),
      feeUsd: round(feeUsd, 4),
      netPnlUsd: round(closedPnlUsd - feeUsd, 4),
      isMaker: f.crossed === false,
      isClosing,
      oid,
    });
  }
  return records.sort((a, b) => b.time - a.time);
}

export function normalizeAccountFunding(rawFunding: unknown): NormalizedFundingRecord[] {
  if (!Array.isArray(rawFunding)) return [];
  const records: NormalizedFundingRecord[] = [];
  for (let i = 0; i < rawFunding.length; i += 1) {
    const row = rawFunding[i] as {
      time?: number;
      delta?: { type?: string; coin?: string; usdc?: string | number; szi?: string | number; fundingRate?: string | number };
    } | null;
    if (!row || !row.delta || row.delta.type !== 'funding') continue;
    const time = toFiniteNumber(row.time, 0);
    const coin = String(row.delta.coin ?? '').trim();
    if (!coin || time <= 0) continue;

    records.push({
      id: `funding-${time}-${coin}-${i}`,
      time,
      coin,
      usdc: round(toFiniteNumber(row.delta.usdc, 0), 6),
      szi: toFiniteNumber(row.delta.szi, 0),
      fundingRate: toFiniteNumber(row.delta.fundingRate, 0),
    });
  }
  return records.sort((a, b) => b.time - a.time);
}

const LEDGER_TYPE_LABELS: Record<string, string> = {
  deposit: '链上充值',
  withdraw: '链上提现',
  internalTransfer: '站内转账',
  subAccountTransfer: '子账户划转',
  accountClassTransfer: '现货/永续划转',
  spotTransfer: '现货转账',
  send: '资产划转',
  vaultDeposit: '金库存入',
  vaultWithdraw: '金库赎回',
  liquidation: '强平清算',
};

export function normalizeAccountLedger(rawLedger: unknown): NormalizedLedgerRecord[] {
  if (!Array.isArray(rawLedger)) return [];
  const records: NormalizedLedgerRecord[] = [];
  for (let i = 0; i < rawLedger.length; i += 1) {
    const row = rawLedger[i] as {
      time?: number;
      hash?: string;
      delta?: Record<string, unknown>;
    } | null;
    if (!row || !row.delta || typeof row.delta !== 'object') continue;
    const time = toFiniteNumber(row.time, 0);
    if (time <= 0) continue;
    const d = row.delta;
    const type = String(d.type ?? 'unknown');
    const typeLabel = LEDGER_TYPE_LABELS[type] ?? type;
    const token = String(d.token ?? 'USDC').toUpperCase();
    const amount = toFiniteNumber(d.amount ?? d.usdc ?? d.usdcValue, 0);
    const usdcValue = toFiniteNumber(d.usdcValue ?? d.usdc ?? d.amount, 0);
    const feeUsd = toFiniteNumber(d.fee, 0);

    let summary = `${typeLabel} ${round(amount, 4)} ${token}`;
    if (type === 'accountClassTransfer') {
      summary = d.toPerp ? `Spot → Perp 划转 $${round(usdcValue, 2)}` : `Perp → Spot 划转 $${round(usdcValue, 2)}`;
    } else if (type === 'send') {
      const src = String(d.sourceDex ?? 'perp') || 'perp';
      const dst = String(d.destinationDex ?? 'spot') || 'spot';
      summary = `${src.toUpperCase()} → ${dst.toUpperCase()} ${round(amount, 4)} ${token}`;
    } else if (type === 'internalTransfer') {
      summary = `站内转账 $${round(usdcValue, 2)} USDC`;
    } else if (type === 'deposit') {
      summary = `充值 +$${round(usdcValue, 2)} USDC`;
    } else if (type === 'withdraw') {
      summary = `提现 -$${round(usdcValue, 2)} USDC`;
    }

    records.push({
      id: `ledger-${time}-${type}-${i}`,
      time,
      type,
      typeLabel,
      token,
      amount: round(amount, 6),
      usdcValue: round(usdcValue, 4),
      feeUsd: round(feeUsd, 4),
      summary,
    });
  }
  return records.sort((a, b) => b.time - a.time);
}

export function buildCumulativeRealizedCurve(
  fills: NormalizedFillRecord[],
  funding: NormalizedFundingRecord[],
  maxPoints = 220,
): CumulativeRealizedPoint[] {
  type RawEvent = {
    timestamp: number;
    kind: 'fill' | 'funding';
    coin: string;
    tradePnl: number;
    fundingUsd: number;
    feeUsd: number;
  };

  const events: RawEvent[] = [];
  for (const f of fills) {
    // Only include perp fills (exclude @index spot pairs when computing perp/trading realized PnL curve)
    if (f.coin.startsWith('@') || f.coin.includes('/')) continue;
    events.push({
      timestamp: f.time,
      kind: 'fill',
      coin: f.coin,
      tradePnl: f.closedPnlUsd,
      fundingUsd: 0,
      feeUsd: f.feeUsd,
    });
  }
  for (const fn of funding) {
    events.push({
      timestamp: fn.time,
      kind: 'funding',
      coin: fn.coin,
      tradePnl: 0,
      fundingUsd: fn.usdc,
      feeUsd: 0,
    });
  }

  events.sort((a, b) => a.timestamp - b.timestamp);
  if (events.length === 0) return [];

  let cumTrade = 0;
  let cumFunding = 0;
  let cumFees = 0;
  const full: CumulativeRealizedPoint[] = [];

  for (const ev of events) {
    cumTrade += ev.tradePnl;
    cumFunding += ev.fundingUsd;
    cumFees += ev.feeUsd;
    const cumNet = cumTrade + cumFunding - cumFees;
    full.push({
      timestamp: ev.timestamp,
      cumTradePnlUsd: round(cumTrade, 4),
      cumFundingUsd: round(cumFunding, 4),
      cumFeesUsd: round(cumFees, 4),
      cumNetProfitUsd: round(cumNet, 4),
      eventKind: ev.kind,
      coin: ev.coin,
    });
  }

  if (full.length <= maxPoints) return full;

  // Deterministic bucket downsampling that always retains first & last points
  const sampled: CumulativeRealizedPoint[] = [full[0]];
  const innerCount = maxPoints - 2;
  const step = (full.length - 2) / innerCount;
  for (let i = 0; i < innerCount; i += 1) {
    const idx = Math.min(full.length - 2, Math.max(1, Math.round(1 + i * step)));
    sampled.push(full[idx]);
  }
  sampled.push(full[full.length - 1]);
  return sampled;
}

export function buildCoinPnlBreakdown(
  fills: NormalizedFillRecord[],
  funding: NormalizedFundingRecord[],
): CoinPnlBreakdownRow[] {
  const map = new Map<
    string,
    {
      fillsCount: number;
      closingFillsCount: number;
      winningClosesCount: number;
      volumeUsd: number;
      closedPnlUsd: number;
      fundingUsd: number;
      feesUsd: number;
    }
  >();

  const ensure = (coin: string) => {
    let row = map.get(coin);
    if (!row) {
      row = {
        fillsCount: 0,
        closingFillsCount: 0,
        winningClosesCount: 0,
        volumeUsd: 0,
        closedPnlUsd: 0,
        fundingUsd: 0,
        feesUsd: 0,
      };
      map.set(coin, row);
    }
    return row;
  };

  for (const f of fills) {
    if (f.coin.startsWith('@') || f.coin.includes('/')) continue;
    const row = ensure(f.coin);
    row.fillsCount += 1;
    row.volumeUsd += f.notionalUsd;
    row.closedPnlUsd += f.closedPnlUsd;
    row.feesUsd += f.feeUsd;
    if (f.isClosing) {
      row.closingFillsCount += 1;
      if (f.closedPnlUsd - f.feeUsd > 0) row.winningClosesCount += 1;
    }
  }

  for (const fn of funding) {
    const row = ensure(fn.coin);
    row.fundingUsd += fn.usdc;
  }

  return Array.from(map.entries())
    .map(([coin, r]) => {
      const netProfitUsd = r.closedPnlUsd + r.fundingUsd - r.feesUsd;
      return {
        coin,
        fillsCount: r.fillsCount,
        closingFillsCount: r.closingFillsCount,
        winningClosesCount: r.winningClosesCount,
        winRatePct:
          r.closingFillsCount > 0
            ? round((r.winningClosesCount / r.closingFillsCount) * 100, 1)
            : 0,
        volumeUsd: round(r.volumeUsd, 2),
        closedPnlUsd: round(r.closedPnlUsd, 4),
        fundingUsd: round(r.fundingUsd, 4),
        feesUsd: round(r.feesUsd, 4),
        netProfitUsd: round(netProfitUsd, 4),
      };
    })
    .sort((a, b) => Math.abs(b.netProfitUsd) - Math.abs(a.netProfitUsd));
}

export function normalizeAccountHistorySnapshot(input: {
  configured: boolean;
  network: AccountHistoryNetwork;
  addressSource: 'env' | 'watch' | 'none';
  addressMasked: string | null;
  rawPortfolio: unknown;
  rawFills: unknown;
  rawFunding: unknown;
  rawLedger: unknown;
  latencyMs?: number;
  error?: string;
}): AccountHistoryResponse {
  const portfolio = normalizePortfolioHistory(input.rawPortfolio);
  const fills = normalizeAccountFills(input.rawFills);
  const funding = normalizeAccountFunding(input.rawFunding);
  const ledger = normalizeAccountLedger(input.rawLedger);

  const perpFills = fills.filter((f) => !f.coin.startsWith('@') && !f.coin.includes('/'));
  const closingFills = perpFills.filter((f) => f.isClosing);
  const winningCloses = closingFills.filter((f) => f.netPnlUsd > 0);
  const makerFills = perpFills.filter((f) => f.isMaker);

  const totalVolumeUsd = perpFills.reduce((sum, f) => sum + f.notionalUsd, 0);
  const totalClosedPnlUsd = perpFills.reduce((sum, f) => sum + f.closedPnlUsd, 0);
  const totalFeesUsd = perpFills.reduce((sum, f) => sum + f.feeUsd, 0);
  const totalFundingUsd = funding.reduce((sum, fn) => sum + fn.usdc, 0);
  const totalNetRealizedUsd = totalClosedPnlUsd + totalFundingUsd - totalFeesUsd;

  const realizedCurve = buildCumulativeRealizedCurve(fills, funding);
  const coinBreakdown = buildCoinPnlBreakdown(fills, funding);

  return {
    ok: !input.error,
    configured: input.configured,
    network: input.network,
    addressSource: input.addressSource,
    addressMasked: input.addressMasked,
    checkedAt: Date.now(),
    latencyMs: input.latencyMs ?? 0,
    portfolio,
    stats: {
      totalFillsCount: perpFills.length,
      closingFillsCount: closingFills.length,
      winningClosesCount: winningCloses.length,
      winRatePct:
        closingFills.length > 0 ? round((winningCloses.length / closingFills.length) * 100, 1) : 0,
      makerFillsCount: makerFills.length,
      makerSharePct:
        perpFills.length > 0 ? round((makerFills.length / perpFills.length) * 100, 1) : 0,
      totalVolumeUsd: round(totalVolumeUsd, 2),
      totalClosedPnlUsd: round(totalClosedPnlUsd, 4),
      totalFundingUsd: round(totalFundingUsd, 4),
      totalFeesUsd: round(totalFeesUsd, 4),
      totalNetRealizedUsd: round(totalNetRealizedUsd, 4),
      fundingEventsCount: funding.length,
      ledgerEventsCount: ledger.length,
    },
    realizedCurve,
    coinBreakdown,
    fills: fills.slice(0, 400),
    funding: funding.slice(0, 300),
    ledger: ledger.slice(0, 100),
    ...(input.error ? { error: input.error } : {}),
  };
}
