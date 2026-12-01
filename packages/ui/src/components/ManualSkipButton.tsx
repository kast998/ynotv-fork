import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { VodPlayInfo } from '../types/media';
import { fmtSec, getManualSkip, manualSkipKey, parseSec, setManualSkip, MANUAL_SKIP_EVENT } from '../services/manualSkip';

interface Props {
  vodInfo?: VodPlayInfo | null;
  position: number;
  duration: number;
  btnClassName: string;
  disabled?: boolean;
}

export function ManualSkipButton({ vodInfo, position, duration, btnClassName, disabled }: Props) {
  const key = manualSkipKey(vodInfo);
  const [open, setOpen] = useState(false);
  const [intro, setIntro] = useState('');
  const [outro, setOutro] = useState('');
  const [active, setActive] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  const load = () => {
    const c = getManualSkip(key);
    setIntro(c.intro > 0 ? fmtSec(c.intro) : '');
    setOutro(c.outro > 0 ? fmtSec(c.outro) : '');
    setActive(c.intro > 0 || c.outro > 0);
  };

  useEffect(() => {
    load();
    const h = () => load();
    window.addEventListener(MANUAL_SKIP_EVENT, h);
    return () => window.removeEventListener(MANUAL_SKIP_EVENT, h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  if (!key) return null;

  const save = (i: string, o: string) => {
    setManualSkip(key, { intro: parseSec(i), outro: parseSec(o) });
  };

  const inputStyle: CSSProperties = {
    width: 64, padding: '4px 6px', borderRadius: 4, border: '1px solid rgba(255,255,255,0.25)',
    background: 'rgba(255,255,255,0.08)', color: '#fff', fontSize: 13, textAlign: 'center',
  };
  const smallBtn: CSSProperties = {
    padding: '4px 8px', borderRadius: 4, border: '1px solid rgba(255,255,255,0.25)',
    background: 'rgba(255,255,255,0.1)', color: '#fff', fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
  };
  const row: CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8 };

  return (
    <div style={{ position: 'relative' }} ref={ref}>
      <button
        className={`${btnClassName}${open || active ? ' active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        disabled={disabled}
        title="跳过片头/片尾"
        style={{ fontWeight: 700, fontSize: '0.75rem', minWidth: 32, color: active ? '#4fc3f7' : undefined }}
      >
        片头
      </button>
      {open && (
        <div
          className="npb-aspect-menu"
          style={{ width: 250, padding: 12, left: 'auto', right: 0, cursor: 'default' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ fontSize: 13, fontWeight: 700, color: '#fff' }}>跳过片头 / 片尾</div>
          <div style={{ fontSize: 11, opacity: 0.7, color: '#fff', marginTop: 2 }}>
            同一部剧每集都会自动跳过（格式 1:30 或 90）
          </div>
          <div style={row}>
            <span style={{ color: '#fff', fontSize: 13, width: 36 }}>片头</span>
            <input
              style={inputStyle}
              value={intro}
              placeholder="0:00"
              onChange={(e) => setIntro(e.target.value)}
              onBlur={() => save(intro, outro)}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') save(intro, outro); }}
            />
            <button
              style={smallBtn}
              onClick={() => { const v = fmtSec(position); setIntro(v); save(v, outro); }}
            >
              设为当前 {fmtSec(position)}
            </button>
          </div>
          <div style={row}>
            <span style={{ color: '#fff', fontSize: 13, width: 36 }}>片尾</span>
            <input
              style={inputStyle}
              value={outro}
              placeholder="0:00"
              onChange={(e) => setOutro(e.target.value)}
              onBlur={() => save(intro, outro)}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') save(intro, outro); }}
            />
            <button
              style={smallBtn}
              disabled={!(duration > 0)}
              onClick={() => { const v = fmtSec(Math.max(0, duration - position)); setOutro(v); save(intro, v); }}
            >
              从这里起算片尾
            </button>
          </div>
          <div style={{ fontSize: 11, opacity: 0.7, color: '#fff', marginTop: 6 }}>
            片尾 = 结尾前多少时间直接播下一集
          </div>
          <div style={{ ...row, justifyContent: 'flex-end' }}>
            <button style={smallBtn} onClick={() => { setIntro(''); setOutro(''); save('', ''); }}>清除</button>
            <button style={smallBtn} onClick={() => { save(intro, outro); setOpen(false); }}>完成</button>
          </div>
        </div>
      )}
    </div>
  );
}
