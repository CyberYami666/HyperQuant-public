export type HyperliquidNetwork = 'mainnet' | 'testnet';

export type DataSource = 'hyperliquid_mainnet' | 'hyperliquid_testnet' | 'snapshot_fallback';

export type StrategyType = 'funding_arb' | 'market_making' | 'neutral_grid';

export type FeeTierId = 'tier0' | 'tier2' | 'mm_rebate';

export interface FeeTierSpec {
  id: FeeTierId;
  label: string;
  volumeRequirement: string;
  makerBps: number; // negative = rebate
  takerBps: number;
  spotMakerBps: number;
  spotTakerBps: number;
}

export interface PerpMarket {
  coin: string;
  szDecimals: number;
  maxLeverage: number;
  markPx: number;
  oraclePx: number;
  midPx: number;
  prevDayPx: number;
  change24hPct: number;
  funding1h: number; // decimal e.g. 0.0000125 = 0.00125%/h
  fundingApr: number; // percentage e.g. 10.95
  premiumBps: number;
  basisBps: number; // (mark - oracle) / oracle * 10000
  openInterestUsd: number;
  dayNtlVlm: number;
  impactSpreadBps: number;
}

export interface SpotCarryPair {
  perpCoin: string;
  spotCoin: string;
  spotPairName: string;
  spotPx: number;
  perpPx: number;
  basisBps: number; // (perp - spot) / spot * 10000
  funding1h: number;
  grossFundingApr: number; // %
  roundTripCostBps: number;
  breakevenDays: number | null;
  netApr30d: number; // % after amortizing entry/exit cost over 30 days
  spotDayNtlVlm: number;
  perpOpenInterestUsd: number;
}

export interface HlpVaultSummary {
  name: string;
  vaultAddress: string;
  apr: number; // percentage e.g. 18.7
  tvlUsd: number;
  isClosed: boolean;
  allowDeposits: boolean;
  lockupDays: number;
  leaderCommissionPct: number;
  /** True when any part of this summary is hard-coded fallback data rather than live vaultDetails. */
  isFallback: boolean;
  portfolioSeries: Array<{
    timestamp: number;
    accountValue: number;
    pnl: number;
  }>;
}

export interface OverviewResponse {
  source: DataSource;
  fetchedAt: number;
  perpMarkets: PerpMarket[];
  spotCarryPairs: SpotCarryPair[];
  hlpVault: HlpVaultSummary;
}

export interface OrderBookLevel {
  px: number;
  sz: number;
  ntl: number;
}

export interface OrderBookSnapshot {
  coin: string;
  timestamp: number;
  midPx: number;
  spreadBps: number;
  top5BidUsd: number;
  top5AskUsd: number;
  imbalance: number; // -1 to +1
  bids: OrderBookLevel[];
  asks: OrderBookLevel[];
}

export interface HourlyCandle {
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface HourlyFundingPoint {
  timestamp: number;
  fundingRate: number;
  premium: number;
}

export interface AssetHistoryResponse {
  source: DataSource;
  coin: string;
  fetchedAt: number;
  orderBook: OrderBookSnapshot;
  candles: HourlyCandle[];
  fundingHistory: HourlyFundingPoint[];
}

export type FundingRateMode = 'historical_hourly' | 'theoretical_estimate';

export type HistoricalWindowPreset = '3d' | '7d' | '14d' | '30d' | 'custom';

export interface HistoricalFundingRangeResponse {
  source: DataSource;
  coin: string;
  startTime: number;
  endTime: number;
  fetchedAt: number;
  candles: HourlyCandle[];
  fundingHistory: HourlyFundingPoint[];
}

export type StrategyViabilityStatus = 'viable' | 'eliminated_by_friction' | 'unprofitable';

export type ExtremeStressPreset =
  | 'combined_black_swan'
  | 'liquidity_slippage_crisis'
  | 'funding_whipsaw_shock';

export interface BacktestParams {
  strategy: StrategyType;
  coin: string;
  capitalUsd: number;
  feeTier: FeeTierId;
  leverage: number;
  usePostOnly: boolean;
  slippageBps: number;
  enableExtremeStressTest?: boolean;
  extremeStressPreset?: ExtremeStressPreset;
  // Market Depth Impact Model (Spread Expansion under large capital execution)
  enableDepthImpactModel?: boolean;
  depthImpactRefVolumeUsd?: number; // Reference order notional (USD) for spread expansion anchor
  depthImpactSpreadExpansionBps?: number; // Expected bid-ask spread expansion (bps) at reference volume
  depthImpactExponent?: number; // Impact curve exponent: 0.5 (sqrt), 1.0 (linear), 1.35 (thin book convex)
  // Funding Arb params
  minFundingAprThreshold: number; // enter/hold when annualized funding >= this %
  exitFundingAprThreshold: number; // exit if funding drops below this %
  hedgeRatio?: number; // dynamic perp-to-spot hedge ratio (0.50 - 1.50, default 1.00)
  fundingRateMode?: FundingRateMode; // 'historical_hourly' (exact 1h settlement match) vs 'theoretical_estimate'
  theoreticalFundingAprOverride?: number; // optional constant APR % for theoretical comparison baseline
  // Market Making params
  quoteSpreadBps: number; // half-spread bps around reservation price
  inventorySkewGamma: number; // risk aversion gamma (0.1 - 2.0)
  maxInventoryPct: number; // max inventory as % of capital
  // Neutral Grid params
  gridRangePct: number; // +/- % around initial price
  gridCount: number; // number of grid levels
}

export interface BacktestPoint {
  timestamp: number;
  price: number;
  fundingRate: number;
  equityUsd: number;
  drawdownPct: number;
  hourlyPnlUsd: number;
  cumFundingUsd: number;
  cumSpreadUsd: number;
  cumFeesUsd: number;
  cumSlippageUsd: number;
  marginUtilizationPct?: number;
  stressTag?: 'slippage_pulse' | 'low_liquidity' | 'funding_jump';
  fundingMatchedExact?: boolean;
}

export interface BacktestKpis {
  initialCapitalUsd: number;
  finalEquityUsd: number;
  netReturnPct: number;
  annualizedApy: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  winRatePct: number;
  totalFundingUsd: number;
  totalSpreadUsd: number;
  totalFeesUsd: number;
  totalSlippageUsd: number;
  grossPnlUsd: number;
  netPnlUsd: number;
  frictionDragPct: number | null;
  viabilityStatus: StrategyViabilityStatus;
  tradeCount: number;
  breakevenDays: number | null;
  hoursSimulated: number;
  avgMarginUtilizationPct: number;
  peakMarginUtilizationPct: number;
  fundingRateMode?: FundingRateMode;
  matchedFundingHours?: number;
  fundingMatchCoveragePct?: number;
  positiveFundingSettlements?: number;
  negativeFundingSettlements?: number;
}

export interface BacktestResult {
  params: BacktestParams;
  kpis: BacktestKpis;
  points: BacktestPoint[];
}

export interface AvellanedaQuoteOutput {
  reservationPx: number;
  bidPx: number;
  askPx: number;
  skewBps: number;
  effectiveSpreadBps: number;
}
