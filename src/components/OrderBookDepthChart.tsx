import { useMemo, useState } from 'react';
import { ArrowRight, Layers } from 'lucide-react';
import {
  analyzeOrderBookDepthAndSlippage,
  type DepthDistributionPoint,
  type OrderBookTradeSide,
} from '../quant/orderBookDepth';
import type { AssetHistoryResponse } from '../quant/types';
import { formatCompactUsd, formatPrice, formatUsd } from './format';

interface OrderBookDepthChartProps {
  coin: string;
  assetHistory: AssetHistoryResponse | null;
  isLoadingAsset?: boolean;
  dayNtlVlm?: number;
  onLaunchBacktest: (coin: string) => void;
}

const SIDE_OPTIONS: Array<{ id: OrderBookTradeSide; label: string }> = [
  { id: 'both', label: '双边均值' },
  { id: 'buy', label: '买入 (吃卖盘)' },
  { id: 'sell', label: '卖出 (吃买盘)' },
];

export function OrderBookDepthChart({
  coin,
  assetHistory,
  isLoadingAsset = false,
  dayNtlVlm,
  onLaunchBacktest,
}: OrderBookDepthChartProps) {
  const [side, setSide] = useState<OrderBookTradeSide>('both');
  const [hoverDepth, setHoverDepth] = useState<{
    bookSide: 'bid' | 'ask';
    point: DepthDistributionPoint;
  } | null>(null);
  const [activeTierIdx, setActiveTierIdx] = useState<number>(2); // default highlight $100k tier

  const analysis = useMemo(() => {
    if (!assetHistory) return null;
    return analyzeOrderBookDepthAndSlippage(
      assetHistory.orderBook,
      assetHistory.candles,
      side,
      dayNtlVlm,
    );
  }, [assetHistory, side, dayNtlVlm]);

  // Cumulative Order Book Depth SVG geometry (symmetric bps distance around midPx)
  const depthSvg = useMemo(() => {
    if (!analysis || (analysis.bidDepth.length === 0 && analysis.askDepth.length === 0)) {
      return null;
    }

    const w = 520;
    const h = 210;
    const padL = 56;
    const padR = 16;
    const padT = 18;
    const padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const midX = padL + plotW / 2;
    const baseY = padT + plotH;

    const maxDist = Math.max(2, analysis.maxDistanceBps * 1.05);
    const maxY = Math.max(1000, analysis.maxCumDepthUsd * 1.12);

    const xOfDist = (distBps: number) => midX + (distBps / maxDist) * (plotW / 2);
    const yOfDepth = (usd: number) => padT + (1 - usd / maxY) * plotH;

    // Build stepped bid curve (from best bid outward to left)
    const bidCoords = analysis.bidDepth.map((pt) => ({
      x: xOfDist(pt.distanceBps),
      y: yOfDepth(pt.cumulativeUsd),
      pt,
    }));

    let bidLinePath = '';
    let bidAreaPath = '';
    if (bidCoords.length > 0) {
      const steps: string[] = [`M ${bidCoords[0].x.toFixed(1)} ${baseY.toFixed(1)}`];
      for (let i = 0; i < bidCoords.length; i++) {
        const curr = bidCoords[i];
        steps.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
        if (i + 1 < bidCoords.length) {
          steps.push(`L ${bidCoords[i + 1].x.toFixed(1)} ${curr.y.toFixed(1)}`);
        }
      }
      bidLinePath = steps.join(' ');
      const lastBid = bidCoords[bidCoords.length - 1];
      bidAreaPath = `${bidLinePath} L ${lastBid.x.toFixed(1)} ${baseY.toFixed(1)} Z`;
    }

    // Build stepped ask curve (from best ask outward to right)
    const askCoords = analysis.askDepth.map((pt) => ({
      x: xOfDist(pt.distanceBps),
      y: yOfDepth(pt.cumulativeUsd),
      pt,
    }));

    let askLinePath = '';
    let askAreaPath = '';
    if (askCoords.length > 0) {
      const steps: string[] = [`M ${askCoords[0].x.toFixed(1)} ${baseY.toFixed(1)}`];
      for (let i = 0; i < askCoords.length; i++) {
        const curr = askCoords[i];
        steps.push(`L ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}`);
        if (i + 1 < askCoords.length) {
          steps.push(`L ${askCoords[i + 1].x.toFixed(1)} ${curr.y.toFixed(1)}`);
        }
      }
      askLinePath = steps.join(' ');
      const lastAsk = askCoords[askCoords.length - 1];
      askAreaPath = `${askLinePath} L ${lastAsk.x.toFixed(1)} ${baseY.toFixed(1)} Z`;
    }

    const yTicks = [0, 0.33, 0.66, 1].map((frac) => {
      const val = maxY * frac;
      return { val, y: yOfDepth(val) };
    });

    const xTicks = [-maxDist, -maxDist / 2, 0, maxDist / 2, maxDist].map((d) => ({
      distBps: d,
      x: xOfDist(d),
    }));

    return {
      w,
      h,
      padL,
      padR,
      padT,
      padB,
      midX,
      baseY,
      bidCoords,
      askCoords,
      bidLinePath,
      bidAreaPath,
      askLinePath,
      askAreaPath,
      yTicks,
      xTicks,
    };
  }, [analysis]);

  // Slippage Range Band SVG geometry across 6 volume tiers
  const slippageSvg = useMemo(() => {
    if (!analysis || analysis.slippageTiers.length === 0) return null;

    const tiers = analysis.slippageTiers;
    const w = 520;
    const h = 210;
    const padL = 48;
    const padR = 18;
    const padT = 18;
    const padB = 26;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const baseY = padT + plotH;

    const rawMax = Math.max(1.2, ...tiers.map((t) => t.maxSlippageBps));
    const maxBps = rawMax * 1.18;

    const xOfIdx = (idx: number) =>
      tiers.length === 1
        ? padL + plotW / 2
        : padL + (idx / (tiers.length - 1)) * plotW;
    const yOfBps = (bps: number) => padT + (1 - bps / maxBps) * plotH;

    const coords = tiers.map((tier, idx) => ({
      idx,
      x: xOfIdx(idx),
      yMin: yOfBps(tier.minSlippageBps),
      yExp: yOfBps(tier.expectedSlippageBps),
      yMax: yOfBps(tier.maxSlippageBps),
      tier,
    }));

    const upperLine = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.yMax.toFixed(1)}`)
      .join(' ');
    const lowerLine = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.yMin.toFixed(1)}`)
      .join(' ');
    const expectedLine = coords
      .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.yExp.toFixed(1)}`)
      .join(' ');

    const reverseLower = [...coords]
      .reverse()
      .map((c) => `L ${c.x.toFixed(1)} ${c.yMin.toFixed(1)}`)
      .join(' ');
    const bandAreaPath = `${upperLine} ${reverseLower} Z`;

    const yTicks = [0, 0.33, 0.66, 1].map((frac) => {
      const val = maxBps * frac;
      return { val, y: yOfBps(val) };
    });

    return {
      w,
      h,
      padL,
      padR,
      padT,
      baseY,
      coords,
      upperLine,
      lowerLine,
      expectedLine,
      bandAreaPath,
      yTicks,
    };
  }, [analysis]);

  const tier100k = analysis?.slippageTiers[2] ?? analysis?.slippageTiers[0] ?? null;
  const activeTier = analysis?.slippageTiers[activeTierIdx] ?? tier100k;

  const formatBpsSmart = (bps: number) =>
    bps < 2 ? bps.toFixed(2) : bps.toFixed(1);

  return (
    <section
      id="orderbook-depth-section"
      aria-label="订单簿深度分布与量级滑点预期波动范围"
      className="scroll-mt-20 bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-5"
    >
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Layers className="w-4 h-4 text-teal-600 shrink-0" />
            <h2 className="text-base font-semibold text-slate-900">
              {coin}-USD 订单簿深度分布与量级滑点预期波动范围
            </h2>
            {assetHistory && assetHistory.source === 'snapshot_fallback' && (
              <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-medium bg-amber-100 text-amber-700">
                离线合成样本
              </span>
            )}
            {assetHistory && (
              <span className="text-xs font-mono tabular-nums text-slate-500">
                L2 盘口 {assetHistory.orderBook.bids.length} 买 / {assetHistory.orderBook.asks.length} 卖 · 近{' '}
                {assetHistory.candles.length}h 成交量校准
              </span>
            )}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            左图展示距盘口中间价的累计挂单深度分布，右图结合历史小时成交量分布（P20 淡季至 P80 活跃期）测算各交易量级下的滑点波动区间
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="滑点测算方向"
            className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg text-[11px]"
          >
            {SIDE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                aria-pressed={side === opt.id}
                onClick={() => setSide(opt.id)}
                className={`px-2.5 py-1 rounded-md font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  side === opt.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => onLaunchBacktest(coin)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>带入深度冲击回测</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {isLoadingAsset || !analysis ? (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6 animate-pulse">
          <div className="h-56 bg-slate-100 rounded-lg" />
          <div className="h-56 bg-slate-100 rounded-lg" />
        </div>
      ) : (
        <>
          {/* 4-Column Summary Strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 p-4 bg-slate-50/70 border border-slate-200/80 rounded-lg">
            <div>
              <div className="text-[11px] text-slate-500">可见盘口双边总深度</div>
              <div className="mt-0.5 text-base font-semibold font-mono tabular-nums text-slate-900">
                {formatCompactUsd(analysis.totalVisibleDepthUsd)}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                买 {formatCompactUsd(analysis.totalBidDepthUsd)} · 卖{' '}
                {formatCompactUsd(analysis.totalAskDepthUsd)}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500">历史小时成交量 (均值)</div>
              {analysis.volumeProfile.hoursSampled > 0 ? (
                <>
                  <div className="mt-0.5 text-base font-semibold font-mono tabular-nums text-slate-900">
                    {formatCompactUsd(analysis.volumeProfile.avgHourlyVolumeUsd)}/h
                  </div>
                  <div className="text-[11px] font-mono tabular-nums text-slate-500">
                    P20 {formatCompactUsd(analysis.volumeProfile.p20HourlyVolumeUsd)} ~ P80{' '}
                    {formatCompactUsd(analysis.volumeProfile.p80HourlyVolumeUsd)}
                  </div>
                </>
              ) : (
                // Without usable candles the model falls back to hard-coded volume constants;
                // showing them as measured volume would be fabricated precision.
                <div className="mt-0.5 text-xs font-medium text-amber-600">
                  样本不足（无可用小时 K 线，滑点区间按保守常数估算）
                </div>
              )}
            </div>

            <div>
              <div className="text-[11px] text-slate-500">$100k 单笔滑点波动区间</div>
              <div className="mt-0.5 text-base font-semibold font-mono tabular-nums text-teal-700">
                {tier100k
                  ? `${formatBpsSmart(tier100k.minSlippageBps)} ~ ${formatBpsSmart(tier100k.maxSlippageBps)} bps`
                  : '—'}
              </div>
              <div className="text-[11px] font-mono tabular-nums text-slate-500">
                {tier100k
                  ? `当前基准 ${formatBpsSmart(tier100k.expectedSlippageBps)} bps · 约 ${formatUsd(tier100k.expectedCostUsd)}`
                  : '—'}
              </div>
            </div>

            <div>
              <div className="text-[11px] text-slate-500">盘口点差 / 深度失衡</div>
              <div className="mt-0.5 text-base font-semibold font-mono tabular-nums text-slate-900">
                {analysis.spreadBps.toFixed(2)} bps
              </div>
              <div
                className={`text-[11px] font-mono tabular-nums ${
                  Math.abs(analysis.depthImbalancePct) >= 25 ? 'text-amber-700' : 'text-slate-500'
                }`}
              >
                全档深度失衡 {analysis.depthImbalancePct >= 0 ? '+' : ''}
                {analysis.depthImbalancePct.toFixed(1)}% ({analysis.depthImbalancePct >= 0 ? '买盘偏厚' : '卖盘偏厚'})
              </div>
            </div>
          </div>

          {/* 2-Column Interactive SVG Charts */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Left Chart: Cumulative Order Book Depth Distribution */}
            <div className="xl:col-span-6 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900">累计订单簿深度分布 (Bid vs Ask)</span>
                <span className="font-mono tabular-nums text-[11px] text-slate-500">
                  {hoverDepth ? (
                    <>
                      <span
                        className={
                          hoverDepth.bookSide === 'bid'
                            ? 'text-teal-700 font-semibold'
                            : 'text-red-600 font-semibold'
                        }
                      >
                        {hoverDepth.bookSide === 'bid' ? '买盘' : '卖盘'} ${formatPrice(hoverDepth.point.px)}
                      </span>{' '}
                      ({hoverDepth.point.distanceBps >= 0 ? '+' : ''}
                      {hoverDepth.point.distanceBps.toFixed(1)} bps) · 累计{' '}
                      <span className="text-slate-900 font-semibold">
                        {formatCompactUsd(hoverDepth.point.cumulativeUsd)}
                      </span>
                    </>
                  ) : (
                    <>Mid ${formatPrice(analysis.midPx)} · 悬停查看各档累计深度</>
                  )}
                </span>
              </div>

              {depthSvg && (
                <svg
                  viewBox={`0 0 ${depthSvg.w} ${depthSvg.h}`}
                  className="w-full h-auto overflow-visible"
                  role="img"
                  aria-label={`${coin} 订单簿累计深度分布图`}
                  onMouseLeave={() => setHoverDepth(null)}
                >
                  {/* Horizontal Grid & Y-Axis Labels */}
                  {depthSvg.yTicks.map((tick, idx) => (
                    <g key={`depth-y-${idx}`}>
                      <line
                        x1={depthSvg.padL}
                        y1={tick.y}
                        x2={depthSvg.w - depthSvg.padR}
                        y2={tick.y}
                        stroke="#E2E8F0"
                        strokeWidth="1"
                      />
                      <text
                        x={depthSvg.padL - 6}
                        y={tick.y + 3}
                        textAnchor="end"
                        fill="#64748B"
                        fontSize="10"
                        fontFamily="ui-monospace, monospace"
                      >
                        {formatCompactUsd(tick.val)}
                      </text>
                    </g>
                  ))}

                  {/* Center Mid-Price Reference Line */}
                  <line
                    x1={depthSvg.midX}
                    y1={depthSvg.padT}
                    x2={depthSvg.midX}
                    y2={depthSvg.baseY}
                    stroke="#94A3B8"
                    strokeDasharray="3 3"
                    strokeWidth="1"
                  />
                  <text
                    x={depthSvg.midX}
                    y={depthSvg.padT - 5}
                    textAnchor="middle"
                    fill="#475569"
                    fontSize="10"
                    fontFamily="ui-monospace, monospace"
                  >
                    Mid ${formatPrice(analysis.midPx)}
                  </text>

                  {/* Bid & Ask Cumulative Stepped Areas */}
                  {depthSvg.bidAreaPath && (
                    <path d={depthSvg.bidAreaPath} fill="#0D9488" fillOpacity="0.16" />
                  )}
                  {depthSvg.bidLinePath && (
                    <path d={depthSvg.bidLinePath} fill="none" stroke="#0D9488" strokeWidth="2" />
                  )}
                  {depthSvg.askAreaPath && (
                    <path d={depthSvg.askAreaPath} fill="#DC2626" fillOpacity="0.14" />
                  )}
                  {depthSvg.askLinePath && (
                    <path d={depthSvg.askLinePath} fill="none" stroke="#DC2626" strokeWidth="2" />
                  )}

                  {/* X-axis distance bps labels */}
                  {depthSvg.xTicks.map((xt, idx) => (
                    <text
                      key={`depth-x-${idx}`}
                      x={xt.x}
                      y={depthSvg.h - 6}
                      textAnchor="middle"
                      fill="#64748B"
                      fontSize="10"
                      fontFamily="ui-monospace, monospace"
                    >
                      {Math.abs(xt.distBps) < 0.05
                        ? '0 bps'
                        : `${xt.distBps > 0 ? '+' : ''}${xt.distBps.toFixed(0)}bp`}
                    </text>
                  ))}

                  {/* Interactive Hover Targets (Bids) */}
                  {depthSvg.bidCoords.map((c, idx) => {
                    const isHovered =
                      hoverDepth?.bookSide === 'bid' && hoverDepth.point.px === c.pt.px;
                    return (
                      <g key={`bid-pt-${idx}`}>
                        <rect
                          x={c.x - 8}
                          y={depthSvg.padT}
                          width={16}
                          height={depthSvg.baseY - depthSvg.padT}
                          fill="transparent"
                          onMouseEnter={() => setHoverDepth({ bookSide: 'bid', point: c.pt })}
                        />
                        {isHovered && (
                          <>
                            <line
                              x1={c.x}
                              y1={depthSvg.padT}
                              x2={c.x}
                              y2={depthSvg.baseY}
                              stroke="#0D9488"
                              strokeDasharray="2 2"
                              strokeWidth="1"
                            />
                            <circle
                              cx={c.x}
                              cy={c.y}
                              r="4"
                              fill="#0D9488"
                              stroke="#FFFFFF"
                              strokeWidth="1.5"
                            />
                          </>
                        )}
                      </g>
                    );
                  })}

                  {/* Interactive Hover Targets (Asks) */}
                  {depthSvg.askCoords.map((c, idx) => {
                    const isHovered =
                      hoverDepth?.bookSide === 'ask' && hoverDepth.point.px === c.pt.px;
                    return (
                      <g key={`ask-pt-${idx}`}>
                        <rect
                          x={c.x - 8}
                          y={depthSvg.padT}
                          width={16}
                          height={depthSvg.baseY - depthSvg.padT}
                          fill="transparent"
                          onMouseEnter={() => setHoverDepth({ bookSide: 'ask', point: c.pt })}
                        />
                        {isHovered && (
                          <>
                            <line
                              x1={c.x}
                              y1={depthSvg.padT}
                              x2={c.x}
                              y2={depthSvg.baseY}
                              stroke="#DC2626"
                              strokeDasharray="2 2"
                              strokeWidth="1"
                            />
                            <circle
                              cx={c.x}
                              cy={c.y}
                              r="4"
                              fill="#DC2626"
                              stroke="#FFFFFF"
                              strokeWidth="1.5"
                            />
                          </>
                        )}
                      </g>
                    );
                  })}
                </svg>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block w-2.5 h-2.5 rounded-xs bg-teal-600/80" />
                    累计买盘深度 (Bid)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block w-2.5 h-2.5 rounded-xs bg-red-600/80" />
                    累计卖盘深度 (Ask)
                  </span>
                </div>
                <span className="font-mono tabular-nums text-slate-400">
                  覆盖半径 ±{analysis.maxDistanceBps.toFixed(1)} bps
                </span>
              </div>
            </div>

            {/* Right Chart: Slippage Expected Fluctuation Range across Volume Tiers */}
            <div className="xl:col-span-6 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-900">
                  不同交易量级滑点预期波动范围 (bps)
                </span>
                {activeTier && (
                  <span className="font-mono tabular-nums text-[11px] text-slate-600">
                    量级 <span className="font-semibold text-slate-900">{activeTier.label}</span>:{' '}
                    <span className="text-teal-700 font-semibold">
                      {formatBpsSmart(activeTier.minSlippageBps)}–{formatBpsSmart(activeTier.maxSlippageBps)} bps
                    </span>{' '}
                    (基准 {formatBpsSmart(activeTier.expectedSlippageBps)} bps)
                  </span>
                )}
              </div>

              {slippageSvg && (
                <svg
                  viewBox={`0 0 ${slippageSvg.w} ${slippageSvg.h}`}
                  className="w-full h-auto overflow-visible"
                  role="img"
                  aria-label={`${coin} 不同交易量级滑点预期波动范围图`}
                >
                  {/* Horizontal Grid & Y-Axis Labels */}
                  {slippageSvg.yTicks.map((tick, idx) => (
                    <g key={`slip-y-${idx}`}>
                      <line
                        x1={slippageSvg.padL}
                        y1={tick.y}
                        x2={slippageSvg.w - slippageSvg.padR}
                        y2={tick.y}
                        stroke="#E2E8F0"
                        strokeWidth="1"
                      />
                      <text
                        x={slippageSvg.padL - 6}
                        y={tick.y + 3}
                        textAnchor="end"
                        fill="#64748B"
                        fontSize="10"
                        fontFamily="ui-monospace, monospace"
                      >
                        {tick.val >= 20
                          ? `${tick.val.toFixed(0)}bp`
                          : tick.val < 2
                            ? `${tick.val.toFixed(2)}bp`
                            : `${tick.val.toFixed(1)}bp`}
                      </text>
                    </g>
                  ))}

                  {/* Expected Slippage Fluctuation Envelope (P80 Deep -> P20 Thin) */}
                  <path d={slippageSvg.bandAreaPath} fill="#0D9488" fillOpacity="0.14" />
                  <path
                    d={slippageSvg.upperLine}
                    fill="none"
                    stroke="#D97706"
                    strokeWidth="1.4"
                    strokeDasharray="4 3"
                  />
                  <path
                    d={slippageSvg.lowerLine}
                    fill="none"
                    stroke="#0D9488"
                    strokeWidth="1.2"
                    strokeDasharray="3 3"
                  />
                  <path
                    d={slippageSvg.expectedLine}
                    fill="none"
                    stroke="#0F766E"
                    strokeWidth="2.2"
                  />

                  {/* Per-Tier Range Whiskers + Interactive Points + X-Axis Labels */}
                  {slippageSvg.coords.map((c) => {
                    const isSelected = c.idx === activeTierIdx;
                    return (
                      <g
                        key={c.tier.label}
                        className="cursor-pointer"
                        onMouseEnter={() => setActiveTierIdx(c.idx)}
                        onClick={() => setActiveTierIdx(c.idx)}
                      >
                        <rect
                          x={c.x - 28}
                          y={slippageSvg.padT}
                          width={56}
                          height={slippageSvg.baseY - slippageSvg.padT + 22}
                          fill="transparent"
                        />
                        {/* Vertical range whisker from min to max */}
                        <line
                          x1={c.x}
                          y1={c.yMax}
                          x2={c.x}
                          y2={c.yMin}
                          stroke={isSelected ? '#0F766E' : '#64748B'}
                          strokeWidth={isSelected ? '2.5' : '1.5'}
                          strokeOpacity={isSelected ? '0.9' : '0.45'}
                        />
                        <circle cx={c.x} cy={c.yMax} r={isSelected ? '3.5' : '2.5'} fill="#D97706" />
                        <circle cx={c.x} cy={c.yMin} r={isSelected ? '3.5' : '2.5'} fill="#0D9488" />
                        <circle
                          cx={c.x}
                          cy={c.yExp}
                          r={isSelected ? '5' : '3.5'}
                          fill="#0F766E"
                          stroke="#FFFFFF"
                          strokeWidth="1.5"
                        />
                        <text
                          x={c.x}
                          y={slippageSvg.h - 6}
                          textAnchor="middle"
                          fill={isSelected ? '#0F172A' : '#64748B'}
                          fontSize="10"
                          fontWeight={isSelected ? '600' : '400'}
                          fontFamily="ui-monospace, monospace"
                        >
                          {c.tier.label}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block w-3 h-0.5 bg-teal-700" />
                    当前盘口预期
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block w-3 h-0.5 border-t-2 border-dashed border-amber-600" />
                    低流动性上限 (P20)
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="inline-block w-3 h-0.5 border-t-2 border-dashed border-teal-600" />
                    充裕流动性下限 (P80)
                  </span>
                </div>
                <span className="font-mono tabular-nums text-slate-400">
                  小时量波动 CV {analysis.volumeProfile.volumeCv.toFixed(2)}
                </span>
              </div>
            </div>
          </div>

          {/* 6-Tier Quantitative Slippage Range Breakdown Table */}
          <div className="pt-3 border-t border-slate-200 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-[11px] text-slate-500">
                  <th className="py-2 pr-3 font-medium">交易量级</th>
                  <th className="py-2 px-2 text-right font-medium">占小时均量</th>
                  <th className="py-2 px-2 text-right font-medium">充裕流动性下限</th>
                  <th className="py-2 px-2 text-right font-medium">当前预期滑点</th>
                  <th className="py-2 px-2 text-right font-medium">低流动性上限</th>
                  <th className="py-2 px-2 text-right font-medium">单边预期冲击</th>
                  <th className="py-2 pl-2 text-right font-medium">流动性评估</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {analysis.slippageTiers.map((tier, idx) => {
                  const isSelected = idx === activeTierIdx;
                  const gradeColor =
                    tier.liquidityGrade === '充裕'
                      ? 'text-teal-700'
                      : tier.liquidityGrade === '适中'
                        ? 'text-slate-700'
                        : tier.liquidityGrade === '偏紧'
                          ? 'text-amber-700'
                          : 'text-red-600';
                  return (
                    <tr
                      key={tier.label}
                      onMouseEnter={() => setActiveTierIdx(idx)}
                      onClick={() => setActiveTierIdx(idx)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-teal-50/50' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="py-2 pr-3 font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {tier.label}
                        {tier.exhaustsVisibleBook && (
                          <span className="ml-1.5 text-[10px] font-sans font-normal text-amber-700">
                            · 击穿可见档位
                          </span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {tier.pctOfAvgHourlyVolume.toFixed(2)}%
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-teal-700 whitespace-nowrap">
                        {tier.minSlippageBps.toFixed(2)} bps
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">
                        {tier.expectedSlippageBps.toFixed(2)} bps
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-amber-700 whitespace-nowrap">
                        {tier.maxSlippageBps.toFixed(2)} bps
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {formatUsd(tier.expectedCostUsd)}
                      </td>
                      <td className={`py-2 pl-2 text-right font-medium whitespace-nowrap ${gradeColor}`}>
                        {tier.liquidityGrade}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
