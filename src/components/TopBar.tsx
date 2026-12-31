import { RefreshCw } from 'lucide-react';
import type { HyperliquidNetwork } from '../quant/types';

export type ActiveView = 'scanner' | 'backtest' | 'trading';

interface TopBarProps {
  activeView: ActiveView;
  network: HyperliquidNetwork;
  onChangeNetwork: (network: HyperliquidNetwork) => void;
  onNavigate: (view: ActiveView) => void;
  onRefreshData: () => void;
  isRefreshing: boolean;
}

const NAV_ITEMS: Array<{ id: ActiveView; label: string; shortLabel: string }> = [
  { id: 'scanner', label: '市场扫描', shortLabel: '扫描' },
  { id: 'backtest', label: '策略回测', shortLabel: '回测' },
  { id: 'trading', label: '链上作战', shortLabel: '作战' },
];

export function TopBar({
  activeView,
  network,
  onChangeNetwork,
  onNavigate,
  onRefreshData,
  isRefreshing,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
      <div className="max-w-[1400px] mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-6">
        <a
          href="#top"
          onClick={(e) => {
            e.preventDefault();
            onNavigate('scanner');
          }}
          className="text-sm sm:text-lg font-semibold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
        >
          <span className="hidden sm:inline">HyperQuant Lab</span>
          <span className="sm:hidden">HyperQuant</span>
        </a>

        <nav aria-label="主导航" className="flex items-center gap-0.5 sm:gap-6">
          {NAV_ITEMS.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`relative py-4 px-1 sm:px-2 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isActive ? 'text-slate-900' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <span className="hidden sm:inline">{item.label}</span>
                <span className="sm:hidden">{item.shortLabel}</span>
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-1 right-1 sm:left-2 sm:right-2 h-0.5 bg-teal-600"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="flex items-center gap-2 shrink-0">
          <div
            role="group"
            aria-label="全局网络切换"
            data-testid="global-network-switch"
            className="inline-flex items-center p-0.5 bg-slate-100 border border-slate-200 rounded-lg text-[11px] font-medium"
          >
            <button
              type="button"
              data-testid="switch-network-testnet"
              aria-pressed={network === 'testnet'}
              onClick={() => onChangeNetwork('testnet')}
              className={`px-2 sm:px-2.5 py-1 rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                network === 'testnet'
                  ? 'bg-white text-teal-800 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Testnet
            </button>
            <button
              type="button"
              data-testid="switch-network-mainnet"
              aria-pressed={network === 'mainnet'}
              onClick={() => onChangeNetwork('mainnet')}
              className={`inline-flex items-center gap-1 px-2 sm:px-2.5 py-1 rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                network === 'mainnet'
                  ? 'bg-amber-600 text-white shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {network === 'mainnet' && (
                <span aria-hidden="true" className="w-1.5 h-1.5 rounded-full bg-white" />
              )}
              <span>Mainnet</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onRefreshData}
            disabled={isRefreshing}
            aria-label="刷新链上数据"
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
            <span className="hidden md:inline">{isRefreshing ? '同步中' : '刷新数据'}</span>
          </button>
        </div>
      </div>
    </header>
  );
}
