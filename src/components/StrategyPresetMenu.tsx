import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Check, ChevronDown, Plus, Trash2 } from 'lucide-react';
import {
  BUILTIN_STRATEGY_PRESETS,
  deleteCustomPreset,
  findMatchingPresetId,
  formatPresetMeta,
  parseStoredCustomPresets,
  STRATEGY_PRESETS_STORAGE_KEY,
  suggestPresetName,
  upsertCustomPreset,
  type StrategyPreset,
} from '../quant/strategyPresets';
import type { BacktestParams } from '../quant/types';

interface StrategyPresetMenuProps {
  currentParams: BacktestParams;
  onApplyPreset: (params: BacktestParams) => void;
}

export function StrategyPresetMenu({
  currentParams,
  onApplyPreset,
}: StrategyPresetMenuProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [customPresets, setCustomPresets] = useState<StrategyPreset[]>(() => {
    if (typeof window === 'undefined') return [];
    try {
      return parseStoredCustomPresets(
        window.localStorage.getItem(STRATEGY_PRESETS_STORAGE_KEY),
      );
    } catch {
      return [];
    }
  });
  const [draftName, setDraftName] = useState<string>(() =>
    suggestPresetName(currentParams),
  );
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(
        STRATEGY_PRESETS_STORAGE_KEY,
        JSON.stringify(customPresets),
      );
    } catch {
      // Ignore storage quota errors in restricted sandboxes
    }
  }, [customPresets]);

  // Refresh smart default name whenever menu opens
  useEffect(() => {
    if (isOpen) {
      setDraftName(suggestPresetName(currentParams));
      setFeedbackMsg(null);
    }
  }, [isOpen, currentParams]);

  // Close dropdown on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const allPresets = useMemo(
    () => [...customPresets, ...BUILTIN_STRATEGY_PRESETS],
    [customPresets],
  );

  const matchedPresetId = useMemo(
    () => findMatchingPresetId(allPresets, currentParams),
    [allPresets, currentParams],
  );

  const activePreset = useMemo(
    () => allPresets.find((p) => p.id === matchedPresetId) ?? null,
    [allPresets, matchedPresetId],
  );

  const handleSavePreset = () => {
    const { presets, saved } = upsertCustomPreset(
      customPresets,
      draftName,
      currentParams,
    );
    setCustomPresets(presets);
    setFeedbackMsg(`已保存预设「${saved.name}」`);
    setDraftName('');
  };

  const handleSelectPreset = (preset: StrategyPreset) => {
    onApplyPreset({ ...preset.params });
    setIsOpen(false);
  };

  const handleDeleteCustom = (id: string) => {
    setCustomPresets((prev) => deleteCustomPreset(prev, id));
  };

  return (
    <div ref={containerRef} className="relative" data-testid="strategy-preset-menu">
      <div className="flex items-center justify-between gap-2 mb-1">
        <span className="text-xs font-medium text-slate-700">参数预设方案</span>
        {activePreset && (
          <span className="text-[11px] font-medium text-teal-700 truncate max-w-[140px]">
            当前：{activePreset.name}
          </span>
        )}
      </div>

      <button
        type="button"
        data-testid="preset-dropdown-trigger"
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={() => setIsOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-200 hover:border-slate-300 hover:bg-slate-50 rounded-lg transition-colors cursor-pointer"
      >
        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
          <Bookmark className="w-3.5 h-3.5 text-teal-600 shrink-0" />
          <span className="truncate">
            {activePreset ? `保存为预设 · ${activePreset.name}` : '保存为预设 / 切换方案'}
          </span>
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 shrink-0 transition-transform ${
            isOpen ? 'rotate-180' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div
          role="menu"
          aria-label="参数预设菜单"
          data-testid="preset-dropdown-panel"
          className="mt-1.5 w-full bg-white border border-slate-200 rounded-xl shadow-lg p-3 space-y-3 z-30 relative"
        >
          {/* Save Current Params as Named Preset */}
          <div className="space-y-2 pb-3 border-b border-slate-100">
            <label
              htmlFor="preset-name-input"
              className="block text-[11px] font-medium text-slate-700"
            >
              将当前配置保存为命名预设
            </label>
            <div className="flex items-center gap-1.5">
              <input
                id="preset-name-input"
                data-testid="preset-name-input"
                type="text"
                maxLength={28}
                placeholder="如：保守型-HYPE、激进型-BTC"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleSavePreset();
                  }
                }}
                className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:bg-white focus:outline-none focus:border-teal-600"
              />
              <button
                type="button"
                data-testid="preset-save-confirm-btn"
                onClick={handleSavePreset}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-white bg-teal-600 hover:bg-teal-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>保存</span>
              </button>
            </div>
            {feedbackMsg && (
              <p
                data-testid="preset-save-feedback"
                className="text-[11px] text-teal-700 font-medium"
              >
                {feedbackMsg}
              </p>
            )}
          </div>

          {/* Custom Saved Presets */}
          {customPresets.length > 0 && (
            <div className="space-y-1.5">
              <p className="text-[11px] font-medium text-slate-500">
                我的命名预设 ({customPresets.length})
              </p>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {customPresets.map((preset) => {
                  const isActive = preset.id === matchedPresetId;
                  return (
                    <div
                      key={preset.id}
                      className={`flex items-center justify-between gap-1.5 rounded-lg px-2 py-1.5 transition-colors ${
                        isActive ? 'bg-teal-50/80' : 'hover:bg-slate-50'
                      }`}
                    >
                      <button
                        type="button"
                        role="menuitem"
                        data-testid={`preset-option-${preset.name}`}
                        onClick={() => handleSelectPreset(preset)}
                        className="flex-1 min-w-0 text-left cursor-pointer"
                      >
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-semibold text-slate-900 truncate">
                            {preset.name}
                          </span>
                          {isActive && (
                            <Check className="w-3 h-3 text-teal-600 shrink-0" />
                          )}
                        </div>
                        <p className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
                          {formatPresetMeta(preset.params)}
                        </p>
                      </button>
                      <button
                        type="button"
                        aria-label={`删除预设 ${preset.name}`}
                        onClick={() => handleDeleteCustom(preset.id)}
                        className="p-1 text-slate-400 hover:text-red-600 rounded transition-colors shrink-0 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Built-in Reference Presets */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-medium text-slate-500">
              内置策略预设
            </p>
            <div className="space-y-1">
              {BUILTIN_STRATEGY_PRESETS.map((preset) => {
                const isActive = preset.id === matchedPresetId;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    role="menuitem"
                    data-testid={`preset-option-${preset.name}`}
                    onClick={() => handleSelectPreset(preset)}
                    className={`w-full text-left rounded-lg px-2 py-1.5 transition-colors cursor-pointer ${
                      isActive ? 'bg-teal-50/80' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">
                        {preset.name}
                      </span>
                      <span className="text-[11px] font-mono tabular-nums text-slate-500 shrink-0">
                        {isActive ? '当前启用' : `${preset.params.leverage}x`}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 leading-snug truncate">
                      {preset.description}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
