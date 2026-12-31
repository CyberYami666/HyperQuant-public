import type { BacktestPoint, HourlyCandle } from './types';

export type BenchmarkPresetId = 'BTC' | 'ETH' | 'SOL' | 'CURRENT_SPOT' | 'CUSTOM_UPLOAD' | 'NONE';

export interface BenchmarkPricePoint {
  timestamp?: number;
  price: number;
}

export interface CustomBenchmarkSeries {
  label: string;
  fileName: string;
  points: BenchmarkPricePoint[];
}

export interface AlignedBenchmarkPoint {
  timestamp: number;
  benchmarkPrice: number;
  benchmarkEquityUsd: number;
  benchmarkReturnPct: number;
  strategyNetReturnPct: number;
  alphaExcessReturnPct: number; // strategyNetReturnPct - benchmarkReturnPct (after fees & slippage)
  alphaExcessUsd: number;
}

export interface BenchmarkComparisonResult {
  label: string;
  initialCapitalUsd: number;
  strategyNetReturnPct: number;
  benchmarkReturnPct: number;
  totalAlphaPct: number;
  annualizedAlphaPct: number;
  totalAlphaUsd: number;
  informationRatio: number;
  alphaWinRatePct: number;
  benchmarkMaxDrawdownPct: number;
  points: AlignedBenchmarkPoint[];
}

export const BENCHMARK_PRESET_OPTIONS: Array<{ id: BenchmarkPresetId; label: string }> = [
  { id: 'BTC', label: 'BTC 现货持有 (HODL)' },
  { id: 'ETH', label: 'ETH 现货持有 (HODL)' },
  { id: 'SOL', label: 'SOL 现货持有 (HODL)' },
  { id: 'CURRENT_SPOT', label: '当前标的现货持有' },
  { id: 'NONE', label: '关闭对比基准' },
];

export function candlesToBenchmarkPoints(candles: HourlyCandle[]): BenchmarkPricePoint[] {
  return candles
    .filter((c) => Number.isFinite(c.close) && c.close > 0)
    .map((c) => ({ timestamp: c.timestamp, price: c.close }));
}

export function parseUploadedBenchmarkSeries(
  rawText: string,
  fileName: string,
): CustomBenchmarkSeries {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('上传文件为空，请提供包含价格序列的 CSV 或 JSON 文件。');
  }

  const baseName = fileName.replace(/\.(csv|json|txt)$/i, '').trim() || '自定义基准';
  const points: BenchmarkPricePoint[] = [];

  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      throw new Error('JSON 格式解析失败，请检查括号与逗号语法。');
    }

    const list = Array.isArray(parsed)
      ? parsed
      : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as Record<string, unknown>).prices)
        ? ((parsed as Record<string, unknown>).prices as unknown[])
        : typeof parsed === 'object' && parsed !== null && Array.isArray((parsed as Record<string, unknown>).data)
          ? ((parsed as Record<string, unknown>).data as unknown[])
          : null;

    if (!list) {
      throw new Error('JSON 需为价格数组（如 [65000, 65400]）或对象数组（含 close/price 字段）。');
    }

    for (const item of list) {
      if (typeof item === 'number' && Number.isFinite(item) && item > 0) {
        points.push({ price: item });
      } else if (typeof item === 'object' && item !== null) {
        const rec = item as Record<string, unknown>;
        const rawPrice = Number(rec.close ?? rec.price ?? rec.c ?? rec.value ?? rec.nav);
        const rawTs = rec.timestamp ?? rec.time ?? rec.t ?? rec.date;
        let ts: number | undefined;
        if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
          ts = rawTs < 1e12 ? rawTs * 1000 : rawTs;
        } else if (typeof rawTs === 'string' && rawTs.trim()) {
          const parsedDate = Date.parse(rawTs);
          if (Number.isFinite(parsedDate)) ts = parsedDate;
        }
        if (Number.isFinite(rawPrice) && rawPrice > 0) {
          points.push({ timestamp: ts, price: rawPrice });
        }
      }
    }
  } else {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (lines.length < 2) {
      throw new Error('CSV 至少需要包含 2 条有效价格记录。');
    }

    const firstCols = lines[0].split(/[,\t;]+/).map((s) => s.trim().toLowerCase());
    const hasHeader = firstCols.some((c) => Number.isNaN(Number(c)));
    let priceCol = firstCols.length > 1 ? 1 : 0;
    let timeCol = firstCols.length > 1 ? 0 : -1;

    if (hasHeader) {
      const pIdx = firstCols.findIndex((c) =>
        ['close', 'price', 'nav', 'value', 'px', 'c'].includes(c),
      );
      if (pIdx >= 0) priceCol = pIdx;
      const tIdx = firstCols.findIndex((c) =>
        ['timestamp', 'time', 'date', 'datetime', 't'].includes(c),
      );
      if (tIdx >= 0) timeCol = tIdx;
    }

    const startRow = hasHeader ? 1 : 0;
    for (let i = startRow; i < lines.length; i++) {
      const cols = lines[i].split(/[,\t;]+/).map((s) => s.trim());
      const rawPrice = Number(cols[priceCol] ?? cols[cols.length - 1]);
      if (!Number.isFinite(rawPrice) || rawPrice <= 0) continue;

      let ts: number | undefined;
      if (timeCol >= 0 && cols[timeCol]) {
        const numTs = Number(cols[timeCol]);
        if (Number.isFinite(numTs) && numTs > 1e8) {
          ts = numTs < 1e12 ? numTs * 1000 : numTs;
        } else {
          const parsedDate = Date.parse(cols[timeCol]);
          if (Number.isFinite(parsedDate)) ts = parsedDate;
        }
      }
      points.push({ timestamp: ts, price: rawPrice });
    }
  }

  if (points.length < 2) {
    throw new Error('未能解析出足够的有效基准价格（至少需要 2 个正数价格点）。');
  }

  return {
    label: `${baseName} (自定义基准)`,
    fileName,
    points,
  };
}

function resolveAlignedPrice(
  benchmarkPoints: BenchmarkPricePoint[],
  targetTs: number,
  idx: number,
  totalStrategyPoints: number,
  useTimestamps: boolean,
): number {
  if (useTimestamps) {
    // Binary search nearest timestamp
    let lo = 0;
    let hi = benchmarkPoints.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((benchmarkPoints[mid].timestamp ?? 0) < targetTs) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    if (lo === 0) return benchmarkPoints[0].price;
    const prev = benchmarkPoints[lo - 1];
    const curr = benchmarkPoints[lo];
    const prevTs = prev.timestamp ?? targetTs;
    const currTs = curr.timestamp ?? targetTs;
    if (currTs === prevTs) return curr.price;
    const w = Math.max(0, Math.min(1, (targetTs - prevTs) / (currTs - prevTs)));
    return prev.price + (curr.price - prev.price) * w;
  }

  // Linear index resampling across 0..totalStrategyPoints-1
  const pos =
    totalStrategyPoints <= 1
      ? 0
      : (idx / (totalStrategyPoints - 1)) * (benchmarkPoints.length - 1);
  const loIdx = Math.floor(pos);
  const hiIdx = Math.min(benchmarkPoints.length - 1, Math.ceil(pos));
  const frac = pos - loIdx;
  return benchmarkPoints[loIdx].price + (benchmarkPoints[hiIdx].price - benchmarkPoints[loIdx].price) * frac;
}

export function alignBenchmarkToStrategy(
  strategyPoints: BacktestPoint[],
  initialCapitalUsd: number,
  benchmarkPoints: BenchmarkPricePoint[],
  label: string,
): BenchmarkComparisonResult | null {
  if (strategyPoints.length < 2 || benchmarkPoints.length < 2) return null;
  const safeCap = Math.max(1, initialCapitalUsd);

  const validBenchmark = benchmarkPoints.filter((p) => Number.isFinite(p.price) && p.price > 0);
  if (validBenchmark.length < 2) return null;

  const stratStartTs = strategyPoints[0].timestamp;
  const stratEndTs = strategyPoints[strategyPoints.length - 1].timestamp;
  const hasTimestamps = validBenchmark.every((p) => typeof p.timestamp === 'number');
  const sortedBenchmark = hasTimestamps
    ? [...validBenchmark].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0))
    : validBenchmark;

  // Use timestamp matching only when the benchmark timestamps overlap with the strategy timeline
  const useTimestamps =
    hasTimestamps &&
    (sortedBenchmark[0].timestamp ?? 0) <= stratEndTs &&
    (sortedBenchmark[sortedBenchmark.length - 1].timestamp ?? 0) >= stratStartTs;

  const firstBenchPrice = resolveAlignedPrice(
    sortedBenchmark,
    stratStartTs,
    0,
    strategyPoints.length,
    useTimestamps,
  );
  if (firstBenchPrice <= 0) return null;

  const aligned: AlignedBenchmarkPoint[] = [];
  let peakBenchEq = safeCap;
  let benchmarkMaxDrawdownPct = 0;

  for (let i = 0; i < strategyPoints.length; i++) {
    const sp = strategyPoints[i];
    const bPrice = resolveAlignedPrice(
      sortedBenchmark,
      sp.timestamp,
      i,
      strategyPoints.length,
      useTimestamps,
    );
    const benchmarkEquityUsd = safeCap * (bPrice / firstBenchPrice);
    if (benchmarkEquityUsd > peakBenchEq) peakBenchEq = benchmarkEquityUsd;
    const ddPct = peakBenchEq > 0 ? ((peakBenchEq - benchmarkEquityUsd) / peakBenchEq) * 100 : 0;
    if (ddPct > benchmarkMaxDrawdownPct) benchmarkMaxDrawdownPct = ddPct;

    const benchmarkReturnPct = ((benchmarkEquityUsd - safeCap) / safeCap) * 100;
    const strategyNetReturnPct = ((sp.equityUsd - safeCap) / safeCap) * 100;
    const alphaExcessReturnPct = strategyNetReturnPct - benchmarkReturnPct;
    const alphaExcessUsd = sp.equityUsd - benchmarkEquityUsd;

    aligned.push({
      timestamp: sp.timestamp,
      benchmarkPrice: bPrice,
      benchmarkEquityUsd: Number(benchmarkEquityUsd.toFixed(2)),
      benchmarkReturnPct: Number(benchmarkReturnPct.toFixed(3)),
      strategyNetReturnPct: Number(strategyNetReturnPct.toFixed(3)),
      alphaExcessReturnPct: Number(alphaExcessReturnPct.toFixed(3)),
      alphaExcessUsd: Number(alphaExcessUsd.toFixed(2)),
    });
  }

  // Hourly excess returns for Information Ratio & alpha win rate
  const hourlyExcess: number[] = [];
  let alphaWinHours = 0;
  for (let i = 1; i < aligned.length; i++) {
    const prevS = strategyPoints[i - 1].equityUsd;
    const currS = strategyPoints[i].equityUsd;
    const prevB = aligned[i - 1].benchmarkEquityUsd;
    const currB = aligned[i].benchmarkEquityUsd;
    const rS = prevS > 0 ? (currS - prevS) / prevS : 0;
    const rB = prevB > 0 ? (currB - prevB) / prevB : 0;
    const ex = rS - rB;
    hourlyExcess.push(ex);
    if (ex > 0) alphaWinHours += 1;
  }

  const meanEx =
    hourlyExcess.length > 0
      ? hourlyExcess.reduce((acc, v) => acc + v, 0) / hourlyExcess.length
      : 0;
  const variance =
    hourlyExcess.length > 1
      ? hourlyExcess.reduce((acc, v) => acc + (v - meanEx) ** 2, 0) / (hourlyExcess.length - 1)
      : 0;
  const stdEx = Math.sqrt(variance);
  const informationRatio = stdEx > 1e-9 ? (meanEx / stdEx) * Math.sqrt(8760) : 0;

  const last = aligned[aligned.length - 1];
  const hours = Math.max(1, strategyPoints.length - 1);
  const annualizedAlphaPct = last.alphaExcessReturnPct * (8760 / hours);
  const alphaWinRatePct =
    hourlyExcess.length > 0 ? (alphaWinHours / hourlyExcess.length) * 100 : 0;

  return {
    label,
    initialCapitalUsd: safeCap,
    strategyNetReturnPct: Number(last.strategyNetReturnPct.toFixed(2)),
    benchmarkReturnPct: Number(last.benchmarkReturnPct.toFixed(2)),
    totalAlphaPct: Number(last.alphaExcessReturnPct.toFixed(2)),
    annualizedAlphaPct: Number(annualizedAlphaPct.toFixed(2)),
    totalAlphaUsd: Number(last.alphaExcessUsd.toFixed(2)),
    informationRatio: Number(informationRatio.toFixed(2)),
    alphaWinRatePct: Number(alphaWinRatePct.toFixed(1)),
    benchmarkMaxDrawdownPct: Number(benchmarkMaxDrawdownPct.toFixed(2)),
    points: aligned,
  };
}
