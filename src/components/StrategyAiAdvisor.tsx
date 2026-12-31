import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Check, Loader2, Sparkles, SlidersHorizontal } from 'lucide-react';
import {
  analyzeStrategyTuning,
  type TuningSuggestion,
} from '../quant/aiAdvisor';
import type { BacktestKpis, BacktestParams } from '../quant/types';

interface StrategyAiAdvisorProps {
  params: BacktestParams;
  kpis: BacktestKpis;
  onApplyParams: (next: BacktestParams) => void;
}

interface GeminiAdvicePayload {
  summary: string;
  keyDiagnosis: string;
  recommendations: Array<{
    title: string;
    rationale: string;
    expectedImpact: string;
  }>;
}

export function StrategyAiAdvisor({
  params,
  kpis,
  onApplyParams,
}: StrategyAiAdvisorProps) {
  const report = useMemo(() => analyzeStrategyTuning(params, kpis), [params, kpis]);
  const [appliedId, setAppliedId] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiResponse, setAiResponse] = useState<GeminiAdvicePayload | null>(null);

  // Clear stale AI deep diagnosis when strategy or coin changes
  useEffect(() => {
    setAiResponse(null);
    setAiError(null);
    setAppliedId(null);
  }, [params.strategy, params.coin]);

  const handleApplySuggestion = (item: TuningSuggestion) => {
    onApplyParams({
      ...params,
      ...item.patch,
    });
    setAppliedId(item.id);
    window.setTimeout(() => {
      setAppliedId((curr) => (curr === item.id ? null : curr));
    }, 1500);
  };

  const handleRequestDeepAi = async () => {
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await fetch('/api/ai/strategy-advice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          params,
          kpis,
          peerBenchmark: report.peer,
          quantitativeSummary: report.summary,
          suggestions: report.suggestions.map((s) => ({
            title: s.title,
            paramKey: s.paramKey,
            currentDisplay: s.currentDisplay,
            suggestedDisplay: s.suggestedDisplay,
          })),
        }),
      });
      const data = (await res.json()) as GeminiAdvicePayload & { error?: string };
      if (!res.ok) {
        throw new Error(data.error || `AI 诊断请求失败 (${res.status})`);
      }
      setAiResponse(data);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'AI 深度诊断服务暂时不可用');
    } finally {
      setAiLoading(false);
    }
  };

  const regimeTextTone =
    report.regime === 'outperforming'
      ? 'text-teal-700'
      : report.regime === 'friction_drag' || report.regime === 'drawdown_elevated'
        ? 'text-red-600'
        : 'text-amber-700';

  return (
    <section
      aria-label="AI 策略调优建议"
      className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4 min-w-0"
    >
      <div className="space-y-3.5 min-w-0">
        {/* Header */}
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <SlidersHorizontal className="w-4 h-4 text-teal-600 shrink-0" />
              <h3 className="text-sm font-semibold text-slate-900">AI 策略调优建议</h3>
            </div>
            <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
              内置参考基准（示例值，非实测样本） ·{' '}
              <span className={`font-medium ${regimeTextTone}`}>{report.regimeLabel}</span>
            </p>
          </div>

          <button
            type="button"
            onClick={handleRequestDeepAi}
            disabled={aiLoading}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-teal-800 bg-teal-50 border border-teal-200 hover:bg-teal-100 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {aiLoading ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <Sparkles className="w-3 h-3" />
            )}
            <span>{aiLoading ? '诊断中...' : 'AI 深度诊断'}</span>
          </button>
        </div>

        {/* Drawdown & Win Rate vs Historical Peer Cohort */}
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div className="p-2.5 bg-slate-50 border border-slate-200/80 rounded-lg">
            <div className="text-[11px] text-slate-500">最大回撤 vs 同类均值</div>
            <div className="mt-0.5 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span
                className={`text-sm font-semibold ${
                  report.drawdownGapPct > 0.1 ? 'text-red-600' : 'text-teal-700'
                }`}
              >
                -{kpis.maxDrawdownPct.toFixed(2)}%
              </span>
              <span className="text-[11px] text-slate-400">
                / -{report.peer.medianMaxDrawdownPct.toFixed(2)}%
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
              {report.drawdownGapPct > 0
                ? `偏高 +${report.drawdownGapPct.toFixed(2)}%`
                : `优于同类 ${Math.abs(report.drawdownGapPct).toFixed(2)}%`}
            </div>
          </div>

          <div className="p-2.5 bg-slate-50 border border-slate-200/80 rounded-lg">
            <div className="text-[11px] text-slate-500">盈利小时占比 vs 参考值</div>
            <div className="mt-0.5 flex items-baseline gap-1.5 font-mono tabular-nums">
              <span
                className={`text-sm font-semibold ${
                  report.winRateGapPct < 0 ? 'text-amber-700' : 'text-teal-700'
                }`}
              >
                {kpis.winRatePct.toFixed(1)}%
              </span>
              <span className="text-[11px] text-slate-400">
                / {report.peer.medianWinRatePct.toFixed(1)}%
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
              {report.winRateGapPct < 0
                ? `落后 ${report.winRateGapPct.toFixed(1)}%`
                : `领先 +${report.winRateGapPct.toFixed(1)}%`}
            </div>
          </div>
        </div>

        {/* Actionable One-Click Parameter Recommendations */}
        <div className="space-y-2.5">
          {report.suggestions.map((item) => {
            const isApplied = appliedId === item.id;
            return (
              <div
                key={item.id}
                className="p-3 border border-slate-200 rounded-lg space-y-1.5 bg-white"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h4 className="text-xs font-semibold text-slate-900 leading-snug">
                      {item.title}
                    </h4>
                    <div className="mt-0.5 text-[11px] font-mono tabular-nums text-slate-500">
                      {item.currentDisplay} <span aria-hidden="true">→</span>{' '}
                      <span className="font-semibold text-teal-700">{item.suggestedDisplay}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleApplySuggestion(item)}
                    className={`inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      isApplied
                        ? 'bg-teal-600 text-white'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                    }`}
                  >
                    {isApplied ? (
                      <>
                        <Check className="w-3 h-3" />
                        <span>已应用</span>
                      </>
                    ) : (
                      <>
                        <span>应用参数</span>
                        <ArrowRight className="w-3 h-3" />
                      </>
                    )}
                  </button>
                </div>
                <p className="text-[11px] text-slate-600 leading-relaxed">{item.rationale}</p>
                <p className="text-[11px] text-teal-700 font-medium">{item.expectedImpact}</p>
              </div>
            );
          })}
        </div>

        {/* Gemini Deep Diagnosis Output or Explicit Error */}
        {aiError && (
          <div
            role="alert"
            className="p-2.5 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg leading-relaxed"
          >
            {aiError}
          </div>
        )}

        {aiResponse && (
          <div className="p-3 bg-slate-50 border border-teal-200 rounded-lg space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-teal-800">AI 深度归因结论</span>
              <span className="text-[11px] text-slate-400">基于当前回测上下文</span>
            </div>
            <p className="text-[11px] text-slate-700 leading-relaxed">{aiResponse.summary}</p>
            {aiResponse.keyDiagnosis && (
              <p className="text-[11px] text-slate-600 leading-relaxed">
                {aiResponse.keyDiagnosis}
              </p>
            )}
            {aiResponse.recommendations.length > 0 && (
              <ul className="pt-1.5 border-t border-slate-200/80 space-y-1.5 text-[11px] text-slate-700">
                {aiResponse.recommendations.slice(0, 2).map((rec, idx) => (
                  <li key={`${rec.title}-${idx}`} className="leading-relaxed">
                    <span className="font-semibold text-slate-900">{rec.title}：</span>
                    <span>{rec.rationale}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <p className="text-[11px] text-slate-400 leading-relaxed">
        参考样本：{report.peer.cohortName}（夏普中位数 {report.peer.medianSharpe.toFixed(1)} · 典型年化{' '}
        {report.peer.typicalApyLabel}）
      </p>
    </section>
  );
}
