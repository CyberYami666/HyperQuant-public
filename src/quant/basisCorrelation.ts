import type { AssetHistoryResponse, DataSource, HourlyCandle, HourlyFundingPoint } from './types';

export type VolFactorId =
  | 'btc_1h_vol'
  | 'btc_12h_vol'
  | 'eth_1h_vol'
  | 'eth_12h_vol'
  | 'btc_eth_combo_vol'
  | 'peer_avg_basis';

export interface CorrelationFactorSpec {
  id: VolFactorId;
  label: string;
  shortLabel: string;
  description: string;
}

export const CORRELATION_FACTOR_SPECS: CorrelationFactorSpec[] = [
  {
    id: 'btc_1h_vol',
    label: 'BTC 1h 波动率',
    shortLabel: 'BTC 1h 波动',
    description: 'BTC 每小时振幅 (High−Low)/Close，衡量大盘瞬时价格冲击',
  },
  {
    id: 'btc_12h_vol',
    label: 'BTC 12h 滚动波动',
    shortLabel: 'BTC 12h 滚动',
    description: 'BTC 12 小时滚动收益率标准差，反映大盘持续波动趋势',
  },
  {
    id: 'eth_1h_vol',
    label: 'ETH 1h 波动率',
    shortLabel: 'ETH 1h 波动',
    description: 'ETH 每小时振幅，刻画主流山寨/DeFi 市场流动性情绪',
  },
  {
    id: 'eth_12h_vol',
    label: 'ETH 12h 滚动波动',
    shortLabel: 'ETH 12h 滚动',
    description: 'ETH 12 小时滚动收益率波动率，反映二级市场杠杆情绪',
  },
  {
    id: 'btc_eth_combo_vol',
    label: 'BTC/ETH 联合波动',
    shortLabel: '大盘联合波动',
    description: 'BTC 与 ETH 标准化波动率等权合成的系统性波动指数',
  },
  {
    id: 'peer_avg_basis',
    label: '同业平均期现价差',
    shortLabel: '全市场价差均值',
    description: '其余币种平均期现价差（剔除自身），识别全市场基差共振风险',
  },
];

export interface BasisCorrelationCell {
  coin: string;
  factorId: VolFactorId;
  correlation: number; // Pearson r in [-1, 1]
  sampleCount: number;
}

export interface CoinBasisCorrelationRow {
  coin: string;
  avgBasisBps: number;
  basisStdBps: number;
  source: DataSource;
  cells: Record<VolFactorId, BasisCorrelationCell>;
}

export interface CrossBasisCell {
  rowCoin: string;
  colCoin: string;
  correlation: number;
}

export interface BasisCorrelationReport {
  coins: string[];
  factors: CorrelationFactorSpec[];
  rows: CoinBasisCorrelationRow[];
  crossBasisMatrix: CrossBasisCell[][];
  sampleHours: number;
  liveCoinCount: number;
  mostSensitive: { coin: string; correlation: number } | null;
  mostIndependent: { coin: string; correlation: number } | null;
  avgAbsMarketVolCorr: number;
  systemicRiskLevel: '低系统联动' | '中等系统联动' | '高系统共振风险';
  riskNarrative: string;
}

/**
 * Computes exact Pearson correlation coefficient r in [-1, 1] for two equal-length series.
 */
export function computePearsonCorrelation(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return 0;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i++) {
    sumX += xs[i];
    sumY += ys[i];
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let cov = 0;
  let varX = 0;
  let varY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    varY += dy * dy;
  }

  const denom = Math.sqrt(varX * varY);
  if (denom <= 1e-12 || !Number.isFinite(denom)) return 0;
  const r = cov / denom;
  return Number(Math.max(-1, Math.min(1, r)).toFixed(3));
}

function hourBucket(ts: number): number {
  return Math.floor(ts / 3_600_000);
}

/**
 * Extracts hourly basis spread (in bps) indexed by UTC hour bucket.
 * Uses Hyperliquid's `premium` (exact perp-vs-spot index basis) when available,
 * falling back to 8h-scaled funding rate if premium is absent.
 */
function extractHourlyBasisMap(fundingHistory: HourlyFundingPoint[]): Map<number, number> {
  const map = new Map<number, number>();
  const hasNonZeroPremium = fundingHistory.some((pt) => Math.abs(pt.premium) > 1e-9);
  for (const pt of fundingHistory) {
    const valBps = hasNonZeroPremium
      ? pt.premium * 10_000
      : pt.fundingRate * 8 * 10_000;
    if (Number.isFinite(valBps)) {
      map.set(hourBucket(pt.timestamp), valBps);
    }
  }
  return map;
}

/**
 * Extracts hourly 1h realized range volatility (%) and 12h rolling return volatility (%)
 * from hourly candles, indexed by UTC hour bucket.
 */
function extractVolatilityMaps(candles: HourlyCandle[]): {
  vol1h: Map<number, number>;
  vol12h: Map<number, number>;
} {
  const sorted = [...candles].sort((a, b) => a.timestamp - b.timestamp);
  const vol1h = new Map<number, number>();
  const vol12h = new Map<number, number>();

  const returns: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const c = sorted[i];
    const bucket = hourBucket(c.timestamp);
    const rangePct = c.close > 0 ? ((c.high - c.low) / c.close) * 100 : 0;
    vol1h.set(bucket, Number.isFinite(rangePct) ? rangePct : 0);

    const prevClose = i > 0 ? sorted[i - 1].close : c.open;
    const ret = prevClose > 0 ? (c.close - prevClose) / prevClose : 0;
    returns.push(Number.isFinite(ret) ? ret : 0);

    const windowStart = Math.max(0, i - 11);
    const slice = returns.slice(windowStart, i + 1);
    if (slice.length >= 2) {
      const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
      const variance =
        slice.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / slice.length;
      // Annualized rolling 12h realized vol (%)
      const annVolPct = Math.sqrt(Math.max(0, variance)) * Math.sqrt(24 * 365) * 100;
      vol12h.set(bucket, annVolPct);
    } else {
      vol12h.set(bucket, rangePct * Math.sqrt(24 * 365) * 0.5);
    }
  }

  return { vol1h, vol12h };
}

function zNormalize(arr: number[]): number[] {
  if (arr.length === 0) return [];
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  const variance = arr.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / arr.length;
  const std = Math.sqrt(Math.max(0, variance));
  if (std <= 1e-12) return arr.map(() => 0);
  return arr.map((v) => (v - mean) / std);
}

/**
 * Computes the Perp-Spot Basis Spread vs BTC/ETH Market Volatility correlation matrix
 * and N x N cross-coin basis correlation matrix to expose systemic arbitrage risk.
 */
export function computeBasisCorrelationMatrix(
  assetHistories: Record<string, AssetHistoryResponse>,
  targetCoins: string[],
): BasisCorrelationReport {
  const uniqueCoins = Array.from(
    new Set(targetCoins.filter((c) => Boolean(assetHistories[c]))),
  );

  const btcHistory = assetHistories['BTC'];
  const ethHistory = assetHistories['ETH'];

  const btcVols = btcHistory
    ? extractVolatilityMaps(btcHistory.candles)
    : { vol1h: new Map<number, number>(), vol12h: new Map<number, number>() };
  const ethVols = ethHistory
    ? extractVolatilityMaps(ethHistory.candles)
    : { vol1h: new Map<number, number>(), vol12h: new Map<number, number>() };

  const basisMaps = new Map<string, Map<number, number>>();
  for (const coin of uniqueCoins) {
    basisMaps.set(coin, extractHourlyBasisMap(assetHistories[coin].fundingHistory));
  }

  // Build union of hour buckets where both BTC and ETH volatility exist (or fallback to index alignment)
  const commonVolBuckets = Array.from(btcVols.vol1h.keys())
    .filter((b) => ethVols.vol1h.has(b))
    .sort((a, b) => a - b);

  // Pre-build BTC/ETH combo volatility per common bucket
  const btc1hAll = commonVolBuckets.map((b) => btcVols.vol1h.get(b) ?? 0);
  const eth1hAll = commonVolBuckets.map((b) => ethVols.vol1h.get(b) ?? 0);
  const btc12hAll = commonVolBuckets.map((b) => btcVols.vol12h.get(b) ?? 0);
  const eth12hAll = commonVolBuckets.map((b) => ethVols.vol12h.get(b) ?? 0);
  const zBtc = zNormalize(btc1hAll);
  const zEth = zNormalize(eth1hAll);
  const zBtc12 = zNormalize(btc12hAll);
  const zEth12 = zNormalize(eth12hAll);
  const comboVolByBucket = new Map<number, number>();
  commonVolBuckets.forEach((b, i) => {
    comboVolByBucket.set(b, (zBtc[i] + zEth[i] + zBtc12[i] + zEth12[i]) / 4);
  });

  // Helper to align a coin's basis series with any factor map by hour bucket
  const alignSeries = (
    coinMap: Map<number, number>,
    factorMap: Map<number, number>,
  ): { xs: number[]; ys: number[] } => {
    const xs: number[] = [];
    const ys: number[] = [];
    const sortedBuckets = Array.from(coinMap.keys()).sort((a, b) => a - b);
    for (const b of sortedBuckets) {
      const fy = factorMap.get(b);
      if (fy !== undefined) {
        xs.push(coinMap.get(b)!);
        ys.push(fy);
      }
    }
    return { xs, ys };
  };

  let maxSampleHours = 0;

  const rows: CoinBasisCorrelationRow[] = uniqueCoins.map((coin) => {
    const coinMap = basisMaps.get(coin) ?? new Map<number, number>();
    const basisVals = Array.from(coinMap.values());
    const avgBasisBps =
      basisVals.length > 0
        ? basisVals.reduce((a, b) => a + b, 0) / basisVals.length
        : 0;
    const basisVar =
      basisVals.length > 1
        ? basisVals.reduce((a, b) => a + Math.pow(b - avgBasisBps, 2), 0) /
          basisVals.length
        : 0;
    const basisStdBps = Math.sqrt(Math.max(0, basisVar));

    // Leave-one-out peer average basis map so each coin isn't correlated with itself
    const peerAvgMap = new Map<number, number>();
    for (const b of coinMap.keys()) {
      let sum = 0;
      let count = 0;
      for (const other of uniqueCoins) {
        if (other === coin) continue;
        const ov = basisMaps.get(other)?.get(b);
        if (ov !== undefined) {
          sum += ov;
          count += 1;
        }
      }
      if (count > 0) {
        peerAvgMap.set(b, sum / count);
      }
    }

    const factorMaps: Record<VolFactorId, Map<number, number>> = {
      btc_1h_vol: btcVols.vol1h,
      btc_12h_vol: btcVols.vol12h,
      eth_1h_vol: ethVols.vol1h,
      eth_12h_vol: ethVols.vol12h,
      btc_eth_combo_vol: comboVolByBucket,
      peer_avg_basis: peerAvgMap,
    };

    const cells = {} as Record<VolFactorId, BasisCorrelationCell>;
    for (const factor of CORRELATION_FACTOR_SPECS) {
      const { xs, ys } = alignSeries(coinMap, factorMaps[factor.id]);
      if (xs.length > maxSampleHours) maxSampleHours = xs.length;
      cells[factor.id] = {
        coin,
        factorId: factor.id,
        correlation: computePearsonCorrelation(xs, ys),
        sampleCount: xs.length,
      };
    }

    return {
      coin,
      avgBasisBps: Number(avgBasisBps.toFixed(2)),
      basisStdBps: Number(basisStdBps.toFixed(2)),
      source: assetHistories[coin].source,
      cells,
    };
  });

  // Cross-coin N x N basis correlation matrix
  const crossBasisMatrix: CrossBasisCell[][] = uniqueCoins.map((rowCoin) => {
    const rowMap = basisMaps.get(rowCoin) ?? new Map<number, number>();
    return uniqueCoins.map((colCoin) => {
      if (rowCoin === colCoin) {
        return { rowCoin, colCoin, correlation: 1 };
      }
      const colMap = basisMaps.get(colCoin) ?? new Map<number, number>();
      const { xs, ys } = alignSeries(rowMap, colMap);
      return {
        rowCoin,
        colCoin,
        correlation: computePearsonCorrelation(xs, ys),
      };
    });
  });

  // Summary diagnostics using BTC/ETH combined volatility sensitivity
  let mostSensitive: { coin: string; correlation: number } | null = null;
  let mostIndependent: { coin: string; correlation: number } | null = null;
  let absSum = 0;

  for (const row of rows) {
    const r = row.cells.btc_eth_combo_vol.correlation;
    const absR = Math.abs(r);
    absSum += absR;
    if (!mostSensitive || absR > Math.abs(mostSensitive.correlation)) {
      mostSensitive = { coin: row.coin, correlation: r };
    }
    if (!mostIndependent || absR < Math.abs(mostIndependent.correlation)) {
      mostIndependent = { coin: row.coin, correlation: r };
    }
  }

  const avgAbsMarketVolCorr =
    rows.length > 0 ? Number((absSum / rows.length).toFixed(2)) : 0;

  const systemicRiskLevel: BasisCorrelationReport['systemicRiskLevel'] =
    avgAbsMarketVolCorr >= 0.45
      ? '高系统共振风险'
      : avgAbsMarketVolCorr >= 0.25
        ? '中等系统联动'
        : '低系统联动';

  const liveCoinCount = rows.filter((r) => r.source !== 'snapshot_fallback').length;

  const riskNarrative =
    mostSensitive && mostIndependent
      ? `各币种期现价差与 BTC/ETH 联合波动的平均绝对相关系数为 ${avgAbsMarketVolCorr.toFixed(2)}（${systemicRiskLevel}）。${mostSensitive.coin} 对大盘波动最敏感（r = ${mostSensitive.correlation >= 0 ? '+' : ''}${mostSensitive.correlation.toFixed(2)}），${mostIndependent.coin} 相对独立（r = ${mostIndependent.correlation >= 0 ? '+' : ''}${mostIndependent.correlation.toFixed(2)}），适合作为多币种套利组合的分散底仓。`
      : '暂无足够的历史价差样本计算系统性相关系数。';

  return {
    coins: uniqueCoins,
    factors: CORRELATION_FACTOR_SPECS,
    rows,
    crossBasisMatrix,
    sampleHours: maxSampleHours,
    liveCoinCount,
    mostSensitive,
    mostIndependent,
    avgAbsMarketVolCorr,
    systemicRiskLevel,
    riskNarrative,
  };
}

export function describeCellRisk(
  coin: string,
  factorLabel: string,
  r: number,
  isCrossBasis = false,
): string {
  const absR = Math.abs(r);
  const signStr = r >= 0 ? `+${r.toFixed(2)}` : r.toFixed(2);
  if (isCrossBasis) {
    if (absR >= 0.65) {
      return `${coin} 与 ${factorLabel} 期现价差呈高度同向/反向共振（r = ${signStr}），同时配置二者套利对冲分散效果有限。`;
    }
    if (absR >= 0.3) {
      return `${coin} 与 ${factorLabel} 期现价差存在中等联动（r = ${signStr}），组合配置时需控制总杠杆上限。`;
    }
    return `${coin} 与 ${factorLabel} 价差相关性较低（r = ${signStr}），适合搭配构建低相关性套利底仓。`;
  }

  if (r <= -0.35) {
    return `${coin} 期现价差与「${factorLabel}」呈明显负相关（r = ${signStr}）：大盘剧烈波动时价差倾向快速收敛甚至倒挂，需防范基差回撤与费率转负。`;
  }
  if (r >= 0.35) {
    return `${coin} 期现价差与「${factorLabel}」呈明显正相关（r = ${signStr}）：市场波动放大时多头杠杆情绪推升正向基差，但需注意极端插针强平风险。`;
  }
  return `${coin} 期现价差与「${factorLabel}」相关性较弱（r = ${signStr}），大盘短期波动对该标的基差稳定性冲击相对有限。`;
}
