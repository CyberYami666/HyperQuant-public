export function formatUsd(value: number, decimals = 2): string {
  if (!Number.isFinite(value)) return '—';
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

export function formatCompactUsd(value: number): string {
  if (!Number.isFinite(value)) return '—';
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e9) return `${sign}$${(abs / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) {
    // Promote to millions before the K label can collapse into "$1000.0K".
    if (abs / 1e3 >= 999.95) return `${sign}$${(abs / 1e6).toFixed(2)}M`;
    return `${sign}$${(abs / 1e3).toFixed(1)}K`;
  }
  return `${sign}$${abs.toFixed(2)}`;
}

export function formatPrice(px: number): string {
  if (!Number.isFinite(px) || px <= 0) return '—';
  if (px >= 1000) return px.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (px >= 10) return px.toFixed(3);
  if (px >= 1) return px.toFixed(4);
  // Sub-dollar assets: keep 4 significant digits instead of a fixed 5 decimals, so
  // $0.00001234 renders as 0.00001234 instead of collapsing to 0.00001.
  const digits = Math.min(10, Math.max(0, 3 - Math.floor(Math.log10(px))));
  return px.toFixed(digits);
}

export function formatSignedPct(val: number, decimals = 2): string {
  if (!Number.isFinite(val)) return '—';
  const prefix = val > 0 ? '+' : '';
  return `${prefix}${val.toFixed(decimals)}%`;
}

export function formatTimeShort(ts: number): string {
  const d = new Date(ts);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const h = String(d.getHours()).padStart(2, '0');
  return `${m}-${day} ${h}:00`;
}
