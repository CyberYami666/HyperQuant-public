import { useEffect, useMemo, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import {
  computeBasisCorrelationMatrix,
  describeCellRisk,
  type VolFactorId,
} from '../quant/basisCorrelation';
import { buildDeterministicAssetHistory } from '../quant/fallbackData';
import type { AssetHistoryResponse, HyperliquidNetwork, OverviewResponse } from '../quant/types';

interface BasisCorrelationMatrixProps {
  network: HyperliquidNetwork;
  overview: OverviewResponse;
  selectedCoin: string;
  assetHistory: AssetHistoryResponse;
  onSelectCoin: (coin: string) => void;
  onLaunchBacktest: (coin: string) => void;
}

type MatrixMode = 'market_vol' | 'cross_basis';

interface SelectedCellState {
  rowCoin: string;
  colKey: string;
  colLabel: string;
  correlation: number;
  isCrossBasis: boolean;
}

const PREFERRED_MATRIX_COINS = ['BTC', 'ETH', 'SOL', 'HYPE', 'SUI', 'ARB', 'DOGE'];

function getHeatmapCellStyle(r: number, isDiagonal = false): {
  backgroundColor: string;
  color: string;
} {
  if (isDiagonal) {
    return {
      backgroundColor: '#F1F5F9',
      color: '#64748B',
    };
  }
  const clamped = Math.max(-1, Math.min(1, r));
  const absR = Math.abs(clamped);

  if (absR < 0.08) {
    return {
      backgroundColor: '#F8FAFC',
      color: '#475569',
    };
  }

  // Diverging institutional scale: Coral/Red for negative r (basis collapse under vol), Teal for positive r
  const alpha =
    absR >= 0.72
      ? Number((0.76 + ((absR - 0.72) / 0.28) * 0.2).toFixed(3))
      : Number((0.1 + absR * 0.58).toFixed(3));
  const backgroundColor =
    clamped < 0
      ? `rgba(185, 28, 28, ${alpha})`
      : `rgba(15, 118, 110, ${alpha})`;

  // Maintain >= 4.5:1 WCAG AA contrast across both soft tints and deep saturation cells
  const color = absR >= 0.72 ? '#FFFFFF' : clamped < 0 ? '#7F1D1D' : '#115E59';
  return { backgroundColor, color };
}

function formatCorr(r: number): string {
  const formatted = r.toFixed(2);
  if (r > 0) return `+${formatted}`;
  return formatted;
}

function systemicRiskTone(level: string): string {
  if (level === '高系统共振风险') return 'text-red-600';
  if (level === '中等系统联动') return 'text-amber-700';
  return 'text-teal-700';
}

export function BasisCorrelationMatrix({
  network,
  overview,
  selectedCoin,
  assetHistory,
  onSelectCoin,
  onLaunchBacktest,
}: BasisCorrelationMatrixProps) {
  const [matrixMode, setMatrixMode] = useState<MatrixMode>('market_vol');
  const [activeCell, setActiveCell] = useState<SelectedCellState | null>(null);
  const [liveHistories, setLiveHistories] = useState<
    Record<string, AssetHistoryResponse>
  >({});
  const [isSyncingLive, setIsSyncingLive] = useState<boolean>(false);

  // Choose 7 liquid representative coins, always including BTC, ETH, and selectedCoin
  const matrixCoins = useMemo(() => {
    const available = new Set(overview.perpMarkets.map((m) => m.coin));
    const list: string[] = [];

    const pushUnique = (coin: string) => {
      if (!coin || list.includes(coin)) return;
      list.push(coin);
    };

    pushUnique('BTC');
    pushUnique('ETH');
    if (selectedCoin) pushUnique(selectedCoin);

    for (const c of PREFERRED_MATRIX_COINS) {
      if (list.length >= 7) break;
      if (available.has(c)) pushUnique(c);
    }

    for (const m of overview.perpMarkets) {
      if (list.length >= 7) break;
      pushUnique(m.coin);
    }

    return list.slice(0, 7);
  }, [overview.perpMarkets, selectedCoin]);

  const coinsKey = matrixCoins.join(',');
  const [fetchWarning, setFetchWarning] = useState<string | null>(null);

  // Fetch live 168h histories in parallel for matrix coins (deterministic fallback renders immediately)
  useEffect(() => {
    let cancelled = false;
    const coinsToFetch = coinsKey.split(',').filter(Boolean);
    if (coinsToFetch.length === 0) return;

    setLiveHistories({});
    setIsSyncingLive(true);
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15_000);

    Promise.allSettled(
      coinsToFetch.map(async (coin) => {
        const res = await fetch(
          `/api/hyperliquid/asset/${encodeURIComponent(coin)}?network=${network}`,
          {
            signal: controller.signal,
          },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as AssetHistoryResponse;
        return { coin, data };
      }),
    )
      .then((results) => {
        if (cancelled) return;
        const nextMap: Record<string, AssetHistoryResponse> = {};
        for (const item of results) {
          if (item.status === 'fulfilled' && item.value.data?.candles?.length) {
            nextMap[item.value.coin] = item.value.data;
          }
        }
        if (Object.keys(nextMap).length > 0) {
          setLiveHistories((prev) => ({ ...prev, ...nextMap }));
        }
        // Do not let failed fetches masquerade as live data.
        const missing = coinsToFetch.length - Object.keys(nextMap).length;
        setFetchWarning(
          missing > 0
            ? `${missing}/${coinsToFetch.length} 个标的历史获取失败或超时，相关行列使用离线合成样本，结论仅作参考。`
            : null,
        );
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (!cancelled) setIsSyncingLive(false);
      });

    return () => {
      cancelled = true;
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [coinsKey, network]);

  // Merge deterministic baseline + fetched live histories + currently active selectedCoin assetHistory
  const mergedHistories = useMemo(() => {
    const map: Record<string, AssetHistoryResponse> = {};
    for (const coin of matrixCoins) {
      if (assetHistory && assetHistory.coin === coin) {
        map[coin] = assetHistory;
      } else if (liveHistories[coin]) {
        map[coin] = liveHistories[coin];
      } else {
        map[coin] = buildDeterministicAssetHistory(coin);
      }
    }
    return map;
  }, [matrixCoins, assetHistory, liveHistories]);

  const report = useMemo(
    () => computeBasisCorrelationMatrix(mergedHistories, matrixCoins),
    [mergedHistories, matrixCoins],
  );

  // Default focused cell if user hasn't clicked one yet or switched mode
  const effectiveCell = useMemo<SelectedCellState | null>(() => {
    if (
      activeCell &&
      activeCell.isCrossBasis === (matrixMode === 'cross_basis') &&
      report.coins.includes(activeCell.rowCoin)
    ) {
      return activeCell;
    }
    if (matrixMode === 'market_vol' && report.rows.length > 0) {
      const targetRow =
        report.rows.find((r) => r.coin === selectedCoin) ?? report.rows[0];
      const cell = targetRow.cells.btc_eth_combo_vol;
      return {
        rowCoin: targetRow.coin,
        colKey: 'btc_eth_combo_vol',
        colLabel: 'BTC/ETH 联合波动',
        correlation: cell.correlation,
        isCrossBasis: false,
      };
    }
    if (matrixMode === 'cross_basis' && report.coins.length >= 2) {
      const rowIdx = Math.max(0, report.coins.indexOf(selectedCoin));
      const colIdx = rowIdx === 0 ? 1 : 0;
      const cell = report.crossBasisMatrix[rowIdx]?.[colIdx];
      if (cell) {
        return {
          rowCoin: cell.rowCoin,
          colKey: cell.colCoin,
          colLabel: cell.colCoin,
          correlation: cell.correlation,
          isCrossBasis: true,
        };
      }
    }
    return null;
  }, [activeCell, matrixMode, report, selectedCoin]);

  const cellInterpretation = useMemo(() => {
    if (!effectiveCell) return '';
    return describeCellRisk(
      effectiveCell.rowCoin,
      effectiveCell.colLabel,
      effectiveCell.correlation,
      effectiveCell.isCrossBasis,
    );
  }, [effectiveCell]);

  return (
    <section
      aria-label="期现价差相关性矩阵"
      data-testid="basis-correlation-matrix"
      className="bg-white border border-slate-200 rounded-xl p-6 space-y-6"
    >
      {/* Header + Mode Switcher */}
      <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
        <div className="space-y-1 max-w-3xl">
          <p className="text-xs text-slate-500">
            系统性套利风控热力图 · 近 {report.sampleHours} 小时小时级样本 ·{' '}
            {report.liveCoinCount}/{report.coins.length}{' '}
            {network === 'mainnet' ? 'Mainnet 实时标的' : 'Testnet 实时标的'}
            {isSyncingLive ? ' · 同步中' : ''}
          </p>
          {fetchWarning && (
            <p className="text-[11px] font-medium text-amber-700">{fetchWarning}</p>
          )}
          <h2 className="text-lg font-semibold text-slate-900">
            期现价差相关性矩阵（BTC / ETH 市场波动联动）
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            量化各主流币种永续-现货基差 (Basis Spread) 与 BTC/ETH 实现波动率的皮尔逊相关系数{' '}
            <span className="font-mono text-slate-800">r ∈ [-1, +1]</span>
            ：负相关代表大盘放量波动时基差快速收窄或倒挂，正相关代表多头杠杆追涨推升正向溢价。
          </p>
        </div>

        {/* Interactive Mode Switcher (Segmented Control) */}
        <div
          role="tablist"
          aria-label="相关性矩阵视图切换"
          className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start shrink-0"
        >
          <button
            type="button"
            role="tab"
            aria-selected={matrixMode === 'market_vol'}
            onClick={() => {
              setMatrixMode('market_vol');
              setActiveCell(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              matrixMode === 'market_vol'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            价差 × BTC/ETH 波动率
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={matrixMode === 'cross_basis'}
            onClick={() => {
              setMatrixMode('cross_basis');
              setActiveCell(null);
            }}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              matrixMode === 'cross_basis'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            跨币种价差共振 ({report.coins.length}×{report.coins.length})
          </button>
        </div>
      </div>

      {/* 3-Column Systemic Risk Summary Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 pt-5 border-t border-slate-200">
        <div>
          <p className="text-xs text-slate-500">系统性波动联动水平</p>
          <p
            className={`mt-1 text-xl font-semibold ${systemicRiskTone(report.systemicRiskLevel)}`}
          >
            {report.systemicRiskLevel}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 font-mono tabular-nums">
            平均 |r| = {report.avgAbsMarketVolCorr.toFixed(2)}（对比 BTC/ETH 联合波动）
          </p>
        </div>

        <div>
          <p className="text-xs text-slate-500">大盘波动最敏感标的</p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {report.mostSensitive ? (
              <>
                {report.mostSensitive.coin}{' '}
                <span
                  className={
                    report.mostSensitive.correlation < 0
                      ? 'text-red-600'
                      : 'text-teal-700'
                  }
                >
                  {formatCorr(report.mostSensitive.correlation)}
                </span>
              </>
            ) : (
              '—'
            )}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            大盘剧烈行情下需优先严控该标的杠杆
          </p>
        </div>

        <div>
          <p className="text-xs text-slate-500">低相关分散配置首选</p>
          <p className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900">
            {report.mostIndependent ? (
              <>
                {report.mostIndependent.coin}{' '}
                <span className="text-teal-700">
                  {formatCorr(report.mostIndependent.correlation)}
                </span>
              </>
            ) : (
              '—'
            )}
          </p>
          <p className="mt-0.5 text-xs text-slate-500">
            基差独立性最高，适合平滑组合波动
          </p>
        </div>
      </div>

      {/* Heatmap Matrix Table */}
      <div className="space-y-3">
        <div className="overflow-x-auto -mx-2 px-2">
          {matrixMode === 'market_vol' ? (
            <table
              className="w-full min-w-[640px] border-separate border-spacing-1.5 text-xs"
              aria-label="币种期现价差与大盘波动率相关性热力图"
            >
              <thead>
                <tr>
                  <th className="text-left font-medium text-slate-500 px-2 py-1.5 whitespace-nowrap">
                    标的 · 均值基差
                  </th>
                  {report.factors.map((f) => (
                    <th
                      key={f.id}
                      title={f.description}
                      className="text-center font-medium text-slate-600 px-2 py-1.5 whitespace-nowrap"
                    >
                      {f.shortLabel}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row) => {
                  const isCurrentSelected = row.coin === selectedCoin;
                  return (
                    <tr key={row.coin}>
                      <td className="px-2 py-1 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectCoin(row.coin)}
                          className={`inline-flex items-baseline gap-2 text-left cursor-pointer hover:text-teal-700 transition-colors ${
                            isCurrentSelected
                              ? 'text-teal-700 font-semibold'
                              : 'text-slate-900 font-medium'
                          }`}
                        >
                          <span className="font-mono">{row.coin}</span>
                          <span className="text-[11px] font-mono tabular-nums text-slate-400">
                            {row.avgBasisBps >= 0 ? '+' : ''}
                            {row.avgBasisBps.toFixed(1)} bps
                          </span>
                        </button>
                      </td>
                      {report.factors.map((f) => {
                        const cell = row.cells[f.id as VolFactorId];
                        const r = cell.correlation;
                        const style = getHeatmapCellStyle(r);
                        const isSelectedCell =
                          effectiveCell &&
                          !effectiveCell.isCrossBasis &&
                          effectiveCell.rowCoin === row.coin &&
                          effectiveCell.colKey === f.id;

                        return (
                          <td key={f.id} className="p-0">
                            <button
                              type="button"
                              data-testid={`corr-cell-${row.coin}-${f.id}`}
                              aria-label={`${row.coin} 期现价差与 ${f.label} 相关系数 ${formatCorr(r)}`}
                              onClick={() =>
                                setActiveCell({
                                  rowCoin: row.coin,
                                  colKey: f.id,
                                  colLabel: f.label,
                                  correlation: r,
                                  isCrossBasis: false,
                                })
                              }
                              style={style}
                              className={`w-full h-10 rounded-md font-mono tabular-nums text-xs font-semibold transition-transform duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                                isSelectedCell
                                  ? 'ring-2 ring-slate-900 ring-offset-1'
                                  : 'hover:scale-[1.02]'
                              }`}
                            >
                              {formatCorr(r)}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          ) : (
            <table
              className="w-full min-w-[600px] border-separate border-spacing-1.5 text-xs"
              aria-label="跨币种期现价差互相关热力图"
            >
              <thead>
                <tr>
                  <th className="text-left font-medium text-slate-500 px-2 py-1.5 whitespace-nowrap">
                    标的价差互相关
                  </th>
                  {report.coins.map((colCoin) => (
                    <th
                      key={colCoin}
                      className="text-center font-mono font-medium text-slate-600 px-2 py-1.5 whitespace-nowrap"
                    >
                      {colCoin}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.crossBasisMatrix.map((rowCells, rowIdx) => {
                  const rowCoin = report.coins[rowIdx];
                  const isCurrentSelected = rowCoin === selectedCoin;
                  return (
                    <tr key={rowCoin}>
                      <td className="px-2 py-1 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectCoin(rowCoin)}
                          className={`font-mono cursor-pointer hover:text-teal-700 transition-colors ${
                            isCurrentSelected
                              ? 'text-teal-700 font-semibold'
                              : 'text-slate-900 font-medium'
                          }`}
                        >
                          {rowCoin}
                        </button>
                      </td>
                      {rowCells.map((cell) => {
                        const isDiag = cell.rowCoin === cell.colCoin;
                        const style = getHeatmapCellStyle(
                          cell.correlation,
                          isDiag,
                        );
                        const isSelectedCell =
                          effectiveCell &&
                          effectiveCell.isCrossBasis &&
                          effectiveCell.rowCoin === cell.rowCoin &&
                          effectiveCell.colKey === cell.colCoin;

                        return (
                          <td key={cell.colCoin} className="p-0">
                            <button
                              type="button"
                              disabled={isDiag}
                              data-testid={`cross-cell-${cell.rowCoin}-${cell.colCoin}`}
                              aria-label={`${cell.rowCoin} 与 ${cell.colCoin} 期现价差相关系数 ${formatCorr(cell.correlation)}`}
                              onClick={() =>
                                setActiveCell({
                                  rowCoin: cell.rowCoin,
                                  colKey: cell.colCoin,
                                  colLabel: cell.colCoin,
                                  correlation: cell.correlation,
                                  isCrossBasis: true,
                                })
                              }
                              style={style}
                              className={`w-full h-10 rounded-md font-mono tabular-nums text-xs font-semibold transition-transform duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 ${
                                isDiag
                                  ? 'cursor-default'
                                  : isSelectedCell
                                    ? 'ring-2 ring-slate-900 ring-offset-1 cursor-pointer'
                                    : 'hover:scale-[1.02] cursor-pointer'
                              }`}
                            >
                              {isDiag ? '1.00' : formatCorr(cell.correlation)}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Diverging Color Legend */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-slate-500">
          <div className="flex items-center gap-2">
            <span className="font-mono tabular-nums text-red-700">-1.00 强负相关（基差倒挂风险）</span>
            <div
              className="h-2 w-28 sm:w-40 rounded-full"
              style={{
                background:
                  'linear-gradient(90deg, rgba(220,38,38,0.88) 0%, #F8FAFC 50%, rgba(13,148,136,0.88) 100%)',
              }}
              aria-hidden="true"
            />
            <span className="font-mono tabular-nums text-teal-700">+1.00 强正相关（溢价同向扩张）</span>
          </div>
          <span className="text-slate-400">
            点击任意矩阵单元查看系统性风险解读
          </span>
        </div>
      </div>

      {/* Interactive Cell Systemic Risk Interpretation Footer */}
      <div className="pt-5 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1 max-w-3xl">
          <p
            data-testid="correlation-active-cell-header"
            className="text-xs font-semibold text-slate-900"
          >
            {effectiveCell ? (
              <>
                聚焦诊断：{effectiveCell.rowCoin} 期现价差 ×{' '}
                {effectiveCell.colLabel} ·{' '}
                <span
                  className={`font-mono tabular-nums ${
                    effectiveCell.correlation <= -0.35
                      ? 'text-red-600'
                      : effectiveCell.correlation >= 0.35
                        ? 'text-teal-700'
                        : 'text-slate-700'
                  }`}
                >
                  r = {formatCorr(effectiveCell.correlation)}
                </span>
              </>
            ) : (
              '组合相关性总览'
            )}
          </p>
          <p
            data-testid="correlation-active-cell-detail"
            className="text-xs text-slate-600 leading-relaxed"
          >
            {cellInterpretation || report.riskNarrative}
          </p>
        </div>

        {effectiveCell && (
          <button
            type="button"
            onClick={() => onLaunchBacktest(effectiveCell.rowCoin)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
          >
            <span>回测 {effectiveCell.rowCoin} 套利</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </section>
  );
}
