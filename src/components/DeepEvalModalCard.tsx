import { AlertTriangle, ArrowRight, CheckCircle2, Rocket, ShieldAlert, X } from 'lucide-react';
import type { DeepEvaluationReport } from '../quant/deepEvaluation';
import type { BacktestParams, HyperliquidNetwork } from '../quant/types';
import { formatCompactUsd, formatSignedPct, formatUsd } from './format';

interface DeepEvalModalCardProps {
  network: HyperliquidNetwork;
  report: DeepEvaluationReport;
  mainnetWritesBlocked: boolean;
  isDeploying: boolean;
  aloNotionalUsd?: number;
  pairLegNotionalUsd?: number;
  fundingPairLabel?: string | null;
  onAdoptToBacktest: (params: BacktestParams) => void;
  onDeployFromEval: (report: DeepEvaluationReport) => void;
  onClose: () => void;
}

export function DeepEvalModalCard({
  network,
  report,
  mainnetWritesBlocked,
  isDeploying,
  aloNotionalUsd = 25,
  pairLegNotionalUsd = 100,
  fundingPairLabel = null,
  onAdoptToBacktest,
  onDeployFromEval,
  onClose,
}: DeepEvalModalCardProps) {
  const verdictStyles =
    report.verdict === 'recommended'
      ? {
          border: 'border-teal-300 bg-teal-50/35',
          badge: 'bg-teal-100 text-teal-800 border-teal-300',
          icon: <CheckCircle2 className="w-4 h-4 text-teal-700 shrink-0" />,
        }
      : report.verdict === 'caution'
        ? {
            border: 'border-amber-300 bg-amber-50/35',
            badge: 'bg-amber-100 text-amber-900 border-amber-300',
            icon: <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />,
          }
        : {
            border: 'border-red-200 bg-red-50/35',
            badge: 'bg-red-100 text-red-800 border-red-300',
            icon: <ShieldAlert className="w-4 h-4 text-red-700 shrink-0" />,
          };

  const isWatchOnly = report.recommendedAction === 'watch_only';
  const pairUnavailable =
    report.recommendedAction === 'deploy_funding_pair' && !fundingPairLabel;
  const deployLabel = isWatchOnly
    ? '评测未通过（暂不建议布局）'
    : report.recommendedAction === 'deploy_funding_pair'
      ? fundingPairLabel
        ? `一键部署双腿吃息 ${fundingPairLabel} ($${pairLegNotionalUsd}×2)`
        : '请先扫描确认双腿吃息组合'
      : `一键布局 ${report.coin} ALO ($${aloNotionalUsd})`;

  return (
    <section
      aria-label="一键深度评测报告"
      data-testid="deep-eval-report-card"
      className={`rounded-xl border p-5 space-y-4 ${verdictStyles.border}`}
    >
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {verdictStyles.icon}
            <h3 className="text-sm font-semibold text-slate-900">
              {report.coin}-USD 一键深度评测报告（{report.hoursAnalyzed}h 历史样本）
            </h3>
            <span
              data-testid="deep-eval-verdict-badge"
              className={`px-2 py-0.5 text-[11px] font-semibold rounded-full border ${verdictStyles.badge}`}
            >
              {report.verdictLabel}
            </span>
            <span className="text-[11px] font-mono text-slate-500">
              {report.dataSource === 'hyperliquid_mainnet'
                ? 'Mainnet 实时'
                : report.dataSource === 'hyperliquid_testnet'
                  ? 'Testnet 实时'
                  : '离线合成快照'}
            </span>
          </div>
          <p className="text-xs text-slate-700 leading-relaxed">{report.verdictSummary}</p>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="关闭评测报告"
          className="p-1 text-slate-400 hover:text-slate-700 rounded-md cursor-pointer self-end sm:self-start"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* 4 Core KPI Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 bg-white border border-slate-200 rounded-lg p-3.5 text-xs">
        <div>
          <span className="text-[11px] text-slate-500 block">稳健性综合评分</span>
          <span className="mt-0.5 block text-lg font-semibold font-mono tabular-nums text-slate-900">
            {report.robustnessScore}
            <span className="text-xs font-normal text-slate-500"> / 100 ({report.robustnessGrade})</span>
          </span>
        </div>
        <div>
          <span className="text-[11px] text-slate-500 block">最优推荐策略</span>
          <span className="mt-0.5 block text-sm font-semibold text-teal-800">
            {report.recommendedStrategyLabel}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-slate-500">
            均费率 {formatSignedPct(report.fundingMeanAprPct, 1)} · 正占比 {report.fundingPositiveSharePct}%
          </span>
        </div>
        <div>
          <span className="text-[11px] text-slate-500 block">强平安全缓冲 ({report.leverage}x)</span>
          <span
            className={`mt-0.5 block text-sm font-semibold font-mono tabular-nums ${
              report.breachedHistoricalWindow ? 'text-red-600' : 'text-slate-900'
            }`}
          >
            {report.shortLiquidationBufferPct !== null
              ? `空头 +${report.shortLiquidationBufferPct}%`
              : '低杠杆安全'}
            {report.longLiquidationBufferPct !== null
              ? ` / 多头 -${report.longLiquidationBufferPct}%`
              : ''}
          </span>
          <span className="text-[11px] text-slate-500">
            {report.breachedHistoricalWindow ? '历史窗口曾击穿强平线' : '历史窗口零穿仓'}
          </span>
        </div>
        <div>
          <span className="text-[11px] text-slate-500 block">盘口前 5 档深度 / 点差</span>
          <span className="mt-0.5 block text-sm font-semibold font-mono tabular-nums text-slate-900">
            {formatCompactUsd(report.top5DepthUsd)}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-slate-500">
            盘口点差 {report.orderBookSpreadBps.toFixed(2)} bps
          </span>
        </div>
      </div>

      {/* 3-Strategy Screening Table */}
      <div className="overflow-x-auto bg-white border border-slate-200 rounded-lg">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] text-slate-500">
              <th className="py-2 px-3 font-medium">策略模型</th>
              <th className="py-2 px-3 text-right font-medium">折算 APY</th>
              <th className="py-2 px-3 text-right font-medium">区间净收益</th>
              <th className="py-2 px-3 text-right font-medium">最大回撤</th>
              <th className="py-2 px-3 text-right font-medium">夏普比率</th>
              <th className="py-2 px-3 text-right font-medium">费后净利</th>
              <th className="py-2 px-3 text-right font-medium">可行性</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            {report.strategyRows.map((row) => {
              const isBest = row.strategy === report.recommendedStrategy;
              return (
                <tr key={row.strategy} className={isBest ? 'bg-teal-50/40' : ''}>
                  <td className="py-2 px-3 font-sans font-medium text-slate-900">
                    {row.label}
                    {isBest && (
                      <span className="ml-1.5 text-[10px] font-semibold text-teal-700 bg-teal-100 px-1.5 py-0.5 rounded">
                        最优
                      </span>
                    )}
                  </td>
                  <td
                    className={`py-2 px-3 text-right font-semibold ${
                      row.annualizedApy >= 0 ? 'text-teal-700' : 'text-red-600'
                    }`}
                  >
                    {formatSignedPct(row.annualizedApy, 1)}
                  </td>
                  <td className="py-2 px-3 text-right text-slate-800">
                    {formatSignedPct(row.netReturnPct, 2)}
                  </td>
                  <td className="py-2 px-3 text-right text-red-600">
                    -{row.maxDrawdownPct.toFixed(2)}%
                  </td>
                  <td className="py-2 px-3 text-right text-slate-900">
                    {row.sharpeRatio.toFixed(2)}
                  </td>
                  <td
                    className={`py-2 px-3 text-right font-medium ${
                      row.netPnlUsd >= 0 ? 'text-teal-700' : 'text-red-600'
                    }`}
                  >
                    {row.netPnlUsd >= 0 ? '+' : ''}
                    {formatUsd(row.netPnlUsd)}
                  </td>
                  <td className="py-2 px-3 text-right font-sans">
                    <span
                      className={
                        row.viabilityStatus === 'viable'
                          ? 'text-teal-700 font-medium'
                          : row.viabilityStatus === 'eliminated_by_friction'
                            ? 'text-red-600 font-medium'
                            : 'text-amber-700 font-medium'
                      }
                    >
                      {row.viabilityStatus === 'viable'
                        ? '通过'
                        : row.viabilityStatus === 'eliminated_by_friction'
                          ? '扣费倒挂'
                          : '信号亏损'}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Risk Flags */}
      {report.riskFlags.length > 0 && (
        <ul className="p-3 bg-white/80 border border-amber-200 rounded-lg space-y-1 text-[11px] text-amber-900">
          {report.riskFlags.map((flag, idx) => (
            <li key={idx}>• {flag}</li>
          ))}
        </ul>
      )}

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        <button
          type="button"
          data-testid="deep-eval-to-backtest-btn"
          onClick={() => onAdoptToBacktest(report.recommendedParams)}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg cursor-pointer"
        >
          <span>采纳参数进入回测</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-testid="deep-eval-deploy-btn"
          disabled={isDeploying || mainnetWritesBlocked || isWatchOnly || pairUnavailable}
          onClick={() => onDeployFromEval(report)}
          className={`inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white disabled:opacity-50 rounded-lg cursor-pointer ${
            network === 'mainnet'
              ? 'bg-amber-600 hover:bg-amber-700'
              : 'bg-teal-700 hover:bg-teal-800'
          }`}
        >
          <Rocket className="w-3.5 h-3.5" />
          <span>{isDeploying ? '布局提交中...' : deployLabel}</span>
        </button>
      </div>
    </section>
  );
}
