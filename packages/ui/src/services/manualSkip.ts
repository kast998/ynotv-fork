import type { VodPlayInfo } from '../types/media';

export interface ManualSkipConfig {
  intro: number; // seconds from start to skip to (0 = off)
  outro: number; // seconds before end to jump to next (0 = off)
}

const STORE_KEY = 'ynotv.manualSkip.v1';
export const MANUAL_SKIP_EVENT = 'ynotv:manual-skip-changed';

function stripEpisode(s: string): string {
  return s
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/第\s*[0-9一二三四五六七八九十百零]+\s*[集话話期回]/g, '')
    .replace(/\bS\d{1,2}\s*E\d{1,4}\b/gi, '')
    .replace(/\bE[Pp]?\s*\d{1,4}\b/g, '')
    .replace(/[\s._\-–—·:：|()（）\[\]【】]+\d{1,4}\s*$/g, '')
    .replace(/\s+\d{1,4}\s*$/g, '')
    .replace(/[\s._\-–—·:：|]+$/g, '')
    .trim()
    .toLowerCase();
}

export function manualSkipKey(info: VodPlayInfo | null | undefined): string | null {
  if (!info) return null;
  const src = info.source_id || 'x';
  if (info.type === 'series' && info.seriesId) return `s:${src}:${info.seriesId}`;
  const base = stripEpisode(info.title || '');
  if (base) return `t:${src}:${base}`;
  return null;
}

function readAll(): Record<string, ManualSkipConfig> {
  try {
    return JSON.parse(localStorage.getItem(STORE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

export function getManualSkip(key: string | null): ManualSkipConfig {
  if (!key) return { intro: 0, outro: 0 };
  const c = readAll()[key];
  return { intro: Math.max(0, Number(c?.intro) || 0), outro: Math.max(0, Number(c?.outro) || 0) };
}

export function setManualSkip(key: string | null, cfg: ManualSkipConfig) {
  if (!key) return;
  const all = readAll();
  if (cfg.intro <= 0 && cfg.outro <= 0) delete all[key];
  else all[key] = { intro: Math.round(cfg.intro), outro: Math.round(cfg.outro) };
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(all));
  } catch {}
  window.dispatchEvent(new CustomEvent(MANUAL_SKIP_EVENT, { detail: { key } }));
}

export function fmtSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

/** Accepts "90", "1:30", "1分30", "01:30" */
export function parseSec(v: string): number {
  const t = v.trim();
  if (!t) return 0;
  const m = t.match(/^(\d+)\s*[:：分]\s*(\d{1,2})\s*秒?$/);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  const n = parseInt(t.replace(/[^0-9]/g, ''), 10);
  return isNaN(n) ? 0 : n;
}
