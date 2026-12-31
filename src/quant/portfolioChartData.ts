import type {
  CumulativeRealizedPoint,
  PortfolioPeriodSummary,
} from './accountHistory';

export type PortfolioChartMode = 'combined' | 'equity' | 'pnl' | 'realized';

export interface PortfolioChartDatum {
  timestamp: number;
  timeLabel: string;
  fullTimeLabel: string;
  netValueUsd: number | null;
  pnlUsd: number | null;
  cumTradePnlUsd?: number;
  cumFundingUsd?: number;
  cumFeesUsd?: number;
  eventLabel?: string;
}

export interface LiveAccountSnapshotPoint {
  timestamp: number;
  netValueUsd: number;
  pnlUsd?: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatChartAxisTimestamp(ts: number, showDate: boolean): string {
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const d = new Date(ts);
  const mm = pad2(d.getMonth() + 1);
  const dd = pad2(d.getDate());
  const hh = pad2(d.getHours());
  const min = pad2(d.getMinutes());
  return showDate ? `${mm}/${dd} ${hh}:${min}` : `${hh}:${min}`;
}

export function formatChartTooltipTimestamp(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  const d = new Date(ts);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function computeAxisDomain(
  values: number[],
  padRatio = 0.14,
): [number, number] {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return [0, 1];
  let min = finite[0];
  let max = finite[0];
  for (const v of finite) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = max - min;
  const pad = span > 1e-6 ? span * padRatio : Math.max(Math.abs(max) * 0.05, 1);
  return [min - pad, max + pad];
}

export function formatCompactUsdAxis(
  value: number,
  options: { signed?: boolean; domainSpan?: number } = {},
): string {
  if (!Number.isFinite(value)) return '$0';
  const { signed = false, domainSpan = 100 } = options;
  const abs = Math.abs(value);
  const sign = signed
    ? value > 0
      ? '+'
      : value < 0
        ? '-'
        : ''
    : value < 0
      ? '-'
      : '';
  if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(2)}M`;
  if (abs >= 10_000) return `${sign}$${(abs / 1_000).toFixed(1)}k`;
  const decimals = domainSpan < 1 ? 3 : domainSpan < 40 ? 2 : domainSpan < 250 ? 1 : 0;
  return `${sign}$${abs.toFixed(decimals)}`;
}

/**
 * Normalizes on-chain portfolio period snapshots (plus an optional latest live account snapshot)
 * or cumulative realized PnL events into a Recharts-ready series.
 */
export function buildPortfolioChartSeries(input: {
  mode: PortfolioChartMode;
  period: PortfolioPeriodSummary | null;
  realizedCurve: CumulativeRealizedPoint[];
  liveSnapshot?: LiveAccountSnapshotPoint | null;
}): {
  data: PortfolioChartDatum[];
  showDate: boolean;
  netValueDomain: [number, number];
  pnlDomain: [number, number];
  netValueSpan: number;
  pnlSpan: number;
  hasZeroCrossPnl: boolean;
  isLatestPnlNegative: boolean;
  isNetValueDown: boolean;
} {
  const { mode, period, realizedCurve, liveSnapshot } = input;

  if (mode === 'realized') {
    const pts = realizedCurve;
    const spanMs =
      pts.length >= 2 ? pts[pts.length - 1].timestamp - pts[0].timestamp : 0;
    const showDate = spanMs > 30 * 3_600_000;
    const data: PortfolioChartDatum[] = pts.map((pt) => ({
      timestamp: pt.timestamp,
      timeLabel: formatChartAxisTimestamp(pt.timestamp, showDate),
      fullTimeLabel: formatChartTooltipTimestamp(pt.timestamp),
      netValueUsd: null,
      pnlUsd: pt.cumNetProfitUsd,
      cumTradePnlUsd: pt.cumTradePnlUsd,
      cumFundingUsd: pt.cumFundingUsd,
      cumFeesUsd: pt.cumFeesUsd,
      eventLabel: `${pt.coin} · ${pt.eventKind === 'funding' ? '资金费' : '成交'}`,
    }));

    const pnlValues = data
      .map((d) => d.pnlUsd)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    const pnlDomain = computeAxisDomain(pnlValues);
    const latestPnl = pnlValues.length > 0 ? pnlValues[pnlValues.length - 1] : 0;

    return {
      data,
      showDate,
      netValueDomain: [0, 1],
      pnlDomain,
      netValueSpan: 1,
      pnlSpan: pnlDomain[1] - pnlDomain[0],
      hasZeroCrossPnl: pnlDomain[0] < 0 && pnlDomain[1] > 0,
      isLatestPnlNegative: latestPnl < 0,
      isNetValueDown: false,
    };
  }

  const basePoints = (period?.points ?? []).map((pt) => ({
    timestamp: pt.timestamp,
    netValueUsd: pt.accountValueUsd,
    pnlUsd: pt.pnlUsd,
  }));

  // If a newer live account snapshot is available (at least 60s newer than the last portfolio point),
  // append it so the chart reflects the freshest live equity/PnL state.
  if (
    liveSnapshot &&
    Number.isFinite(liveSnapshot.timestamp) &&
    Number.isFinite(liveSnapshot.netValueUsd) &&
    liveSnapshot.netValueUsd >= 0
  ) {
    const last = basePoints[basePoints.length - 1];
    if (!last || liveSnapshot.timestamp > last.timestamp + 60_000) {
      const inferredPnl =
        typeof liveSnapshot.pnlUsd === 'number' && Number.isFinite(liveSnapshot.pnlUsd)
          ? liveSnapshot.pnlUsd
          : last
            ? Number((last.pnlUsd + (liveSnapshot.netValueUsd - last.netValueUsd)).toFixed(4))
            : 0;
      basePoints.push({
        timestamp: liveSnapshot.timestamp,
        netValueUsd: Number(liveSnapshot.netValueUsd.toFixed(4)),
        pnlUsd: inferredPnl,
      });
    }
  }

  const spanMs =
    basePoints.length >= 2
      ? basePoints[basePoints.length - 1].timestamp - basePoints[0].timestamp
      : 0;
  const showDate = spanMs > 30 * 3_600_000;

  const data: PortfolioChartDatum[] = basePoints.map((pt) => ({
    timestamp: pt.timestamp,
    timeLabel: formatChartAxisTimestamp(pt.timestamp, showDate),
    fullTimeLabel: formatChartTooltipTimestamp(pt.timestamp),
    netValueUsd: pt.netValueUsd,
    pnlUsd: pt.pnlUsd,
  }));

  const netValues = data
    .map((d) => d.netValueUsd)
    .filter((v): v is number => v !== null && Number.isFinite(v));
  const pnlValues = data
    .map((d) => d.pnlUsd)
    .filter((v): v is number => v !== null && Number.isFinite(v));

  const netValueDomain = computeAxisDomain(netValues);
  const pnlDomain = computeAxisDomain(pnlValues);

  const firstNet = netValues.length > 0 ? netValues[0] : 0;
  const latestNet = netValues.length > 0 ? netValues[netValues.length - 1] : 0;
  const latestPnl = pnlValues.length > 0 ? pnlValues[pnlValues.length - 1] : 0;

  return {
    data,
    showDate,
    netValueDomain,
    pnlDomain,
    netValueSpan: netValueDomain[1] - netValueDomain[0],
    pnlSpan: pnlDomain[1] - pnlDomain[0],
    hasZeroCrossPnl: pnlDomain[0] < 0 && pnlDomain[1] > 0,
    isLatestPnlNegative: latestPnl < 0,
    isNetValueDown: latestNet < firstNet,
  };
}
