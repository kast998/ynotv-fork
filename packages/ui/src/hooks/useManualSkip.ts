import { useEffect, useRef, useState } from 'react';
import type { VodPlayInfo } from '../types/media';
import { Bridge } from '../services/tauri-bridge';
import { getManualSkip, manualSkipKey, MANUAL_SKIP_EVENT, type ManualSkipConfig } from '../services/manualSkip';

interface Opts {
  vodInfo: VodPlayInfo | null;
  playing: boolean;
  position: number;
  duration: number;
  onOutro: () => void;
}

/** Per-series manual 跳过片头/片尾. */
export function useManualSkip({ vodInfo, playing, position, duration, onOutro }: Opts) {
  const key = manualSkipKey(vodInfo);
  const [cfg, setCfg] = useState<ManualSkipConfig>(() => getManualSkip(key));
  const [toast, setToast] = useState<string | null>(null);
  const introDoneRef = useRef(false);
  const outroDoneRef = useRef(false);
  const urlRef = useRef<string | null>(null);
  const onOutroRef = useRef(onOutro);
  onOutroRef.current = onOutro;

  useEffect(() => {
    setCfg(getManualSkip(key));
    const h = () => setCfg(getManualSkip(key));
    window.addEventListener(MANUAL_SKIP_EVENT, h);
    return () => window.removeEventListener(MANUAL_SKIP_EVENT, h);
  }, [key]);

  const url = vodInfo?.url || null;
  useEffect(() => {
    if (url !== urlRef.current) {
      urlRef.current = url;
      introDoneRef.current = false;
      outroDoneRef.current = false;
    }
  }, [url]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!vodInfo || !playing || !(duration > 0)) return;
    // 片头: only when the episode starts near the beginning (not when resuming mid-way)
    if (cfg.intro > 0 && !introDoneRef.current) {
      if (position >= 0 && position < 20 && position < cfg.intro - 1 && cfg.intro < duration - 30) {
        introDoneRef.current = true;
        Bridge.seek(cfg.intro).catch(() => {});
        setToast('已跳过片头');
        return;
      }
      if (position >= 20) introDoneRef.current = true;
    }
    // 片尾
    if (cfg.outro > 0 && !outroDoneRef.current && duration > cfg.outro + 60) {
      if (position >= duration - cfg.outro && position < duration - 1) {
        outroDoneRef.current = true;
        setToast('已跳过片尾');
        try { onOutroRef.current(); } catch {}
      }
    }
  }, [vodInfo, playing, position, duration, cfg]);

  return { key, cfg, toast };
}
