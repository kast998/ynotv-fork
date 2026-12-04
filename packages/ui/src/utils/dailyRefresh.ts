/**
 * Channel/EPG source refresh: once a day by default (user request 2026-12-04).
 * One-time migration: an older shorter interval (e.g. the old 6h default) is raised to 24h once;
 * after that, whatever the user picks in Settings → Data Refresh is respected.
 */
const FLAG = 'ynotv.epgDaily.v1';
export function dailyEpgHours(v: number | undefined | null): number {
  if (v === undefined || v === null) return 24;
  try {
    if (!localStorage.getItem(FLAG)) {
      localStorage.setItem(FLAG, '1');
      if (v > 0 && v < 24) {
        (window as any).storage?.updateSettings?.({ epgRefreshHours: 24 })?.catch?.(() => {});
        return 24;
      }
    }
  } catch { /* ignore */ }
  return v;
}
